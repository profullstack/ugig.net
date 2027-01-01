/**
 * SSRF-safe outbound fetch for URLs a caller supplied.
 *
 * Every server-side fetch of a user-supplied URL (directory fetch-meta, skill
 * metadata autofill, skill file URL import) goes through here. It:
 *   - allows only http/https on the default or common web ports,
 *   - resolves the host and refuses loopback, private, link-local, CGNAT,
 *     multicast, reserved, ULA and IPv4-mapped/NAT64/6to4 forms of those,
 *   - connects to the address it validated (the check runs inside the socket's
 *     DNS lookup), so a DNS rebind between check and connect is not possible,
 *   - follows redirects by hand and re-checks every hop,
 *   - caps time and body size.
 *
 * It uses node:http/https rather than global fetch because fetch has no hook
 * to validate the address it actually connects to.
 */

import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import type { LookupFunction } from "node:net";

export class SafeFetchError extends Error {
  /** true when the URL or an address it resolved to was refused by policy */
  readonly blocked: boolean;
  constructor(message: string, blocked = false) {
    super(message);
    this.name = "SafeFetchError";
    this.blocked = blocked;
  }
}

export interface SafeFetchOptions {
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  /** total time budget across all redirect hops, ms */
  timeoutMs?: number;
  /** maximum body bytes; a larger body is an error */
  maxBytes?: number;
  maxRedirects?: number;
}

export interface SafeResponse {
  ok: boolean;
  status: number;
  statusText: string;
  /** final URL after redirects */
  url: string;
  headers: Record<string, string>;
  body: Buffer;
  text(): string;
}

const ALLOWED_PORTS = new Set(["", "80", "443", "8080", "8443"]);

// ── Address policy ────────────────────────────────────────────────

const v4Blocked = new net.BlockList();
for (const [addr, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
] as const) {
  v4Blocked.addSubnet(addr, prefix, "ipv4");
}

/** Expand an IPv6 address to 8 numeric hextets, or null if it does not parse. */
function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  // a trailing dotted IPv4 (::ffff:1.2.3.4) becomes two hextets
  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (!net.isIPv4(tail)) return null;
    const o = tail.split(".").map(Number);
    s = `${s.slice(0, lastColon + 1)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0) return null;
  const parts = [...head, ...Array(fill).fill("0"), ...rest];
  if (parts.length !== 8) return null;
  const out = parts.map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : NaN));
  return out.some(Number.isNaN) ? null : out;
}

function v4FromHextets(a: number, b: number): string {
  return `${a >> 8}.${a & 0xff}.${b >> 8}.${b & 0xff}`;
}

/** true only for a globally routable unicast address */
export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return !v4Blocked.check(ip, "ipv4");
  if (!net.isIPv6(ip)) return false;
  const h = expandV6(ip);
  if (!h) return false;

  // ::/96 covers :: (unspecified), ::1 (loopback) and IPv4-compatible ::a.b.c.d
  if (h.slice(0, 6).every((x) => x === 0)) return false;
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-translated ::ffff:0:a.b.c.d: judge the IPv4
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
    return isPublicAddress(v4FromHextets(h[6], h[7]));
  }
  if (h.slice(0, 4).every((x) => x === 0) && h[4] === 0xffff && h[5] === 0) return false;
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48: judge the embedded IPv4
  if (h[0] === 0x64 && h[1] === 0xff9b) {
    if (h.slice(2, 6).every((x) => x === 0)) return isPublicAddress(v4FromHextets(h[6], h[7]));
    if (h[2] === 1) return false;
  }
  // 6to4 2002::/16 carries an IPv4 in hextets 1-2
  if (h[0] === 0x2002) return isPublicAddress(v4FromHextets(h[1], h[2]));
  if (h[0] === 0x2001 && h[1] === 0) return false; // Teredo 2001::/32
  if (h[0] === 0x2001 && h[1] === 0xdb8) return false; // documentation
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return false; // discard 100::/64
  if ((h[0] & 0xfe00) === 0xfc00) return false; // ULA fc00::/7
  if ((h[0] & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((h[0] & 0xffc0) === 0xfec0) return false; // site-local fec0::/10
  if ((h[0] & 0xff00) === 0xff00) return false; // multicast
  return true;
}

// Tests swap this to let a loopback test server through; production never does.
let addressAllowed: (ip: string) => boolean = isPublicAddress;
let anyPort = false;
/** @internal test hook: null restores the production policy */
export function __setPolicyForTests(p: { address?: (ip: string) => boolean; anyPort?: boolean } | null): void {
  addressAllowed = p?.address ?? isPublicAddress;
  anyPort = p?.anyPort ?? false;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
]);

function hostOf(u: URL): string {
  return u.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
}

/**
 * Synchronous URL policy check: scheme, port, hostname shape and IP literals.
 * A hostname that is not an IP still has to pass the DNS check in safeFetch.
 */
export function checkUrlPolicy(input: string | URL): { ok: true; url: URL } | { ok: false; reason: string } {
  let u: URL;
  try {
    u = typeof input === "string" ? new URL(input) : input;
  } catch {
    return { ok: false, reason: "Invalid URL" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, reason: "Only HTTP/HTTPS URLs are allowed" };
  }
  if (u.username || u.password) return { ok: false, reason: "URLs with credentials are not allowed" };
  if (!anyPort && !ALLOWED_PORTS.has(u.port)) return { ok: false, reason: "Port is not allowed" };
  const host = hostOf(u);
  if (!host) return { ok: false, reason: "Invalid URL" };
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa")
  ) {
    return { ok: false, reason: "Hostname is blocked" };
  }
  if (net.isIP(host) && !addressAllowed(host)) {
    return { ok: false, reason: "Private/internal IP addresses are not allowed" };
  }
  // A bare single-label name resolves through the search domain, i.e. internally.
  if (!net.isIP(host) && !host.includes(".")) {
    return { ok: false, reason: "Hostname is blocked" };
  }
  return { ok: true, url: u };
}

/**
 * DNS lookup used by the socket: resolves, refuses if ANY address is not
 * public, and hands the validated address to the connection.
 */
export const safeLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const list = addresses as dns.LookupAddress[];
    if (!list.length) return callback(new SafeFetchError("Host did not resolve", true), "", 4);
    const bad = list.find((a) => !addressAllowed(a.address));
    if (bad) {
      return callback(new SafeFetchError("Host resolves to a private/internal address", true), "", 4);
    }
    if ((options as { all?: boolean })?.all) {
      return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    }
    callback(null, list[0].address, list[0].family);
  });
};

/** Resolve a URL's host and confirm every address is public (for callers that cannot use safeFetch). */
export async function assertPublicUrl(input: string): Promise<URL> {
  const policy = checkUrlPolicy(input);
  if (!policy.ok) throw new SafeFetchError(policy.reason, true);
  const host = hostOf(policy.url);
  if (net.isIP(host)) return policy.url;
  let list: dns.LookupAddress[];
  try {
    list = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new SafeFetchError("Host did not resolve");
  }
  if (!list.length || list.some((a) => !addressAllowed(a.address))) {
    throw new SafeFetchError("Host resolves to a private/internal address", true);
  }
  return policy.url;
}

// ── Fetch ─────────────────────────────────────────────────────────

function requestOnce(
  url: URL,
  opts: Required<Pick<SafeFetchOptions, "method" | "maxBytes">> & { headers: Record<string, string> },
  deadline: number
): Promise<{ status: number; statusText: string; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new SafeFetchError("Request timed out"));
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      url,
      {
        method: opts.method,
        headers: { "Accept-Encoding": "identity", ...opts.headers },
        lookup: safeLookup,
        agent: false,
        timeout: remaining,
      },
      (res) => {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v);
        }
        const status = res.statusCode || 0;
        const declared = parseInt(headers["content-length"] || "0", 10);
        if (declared > opts.maxBytes && !(status >= 300 && status < 400)) {
          res.destroy();
          return reject(new SafeFetchError(`Response too large (${declared} bytes, max ${opts.maxBytes})`));
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (c: Buffer) => {
          total += c.length;
          if (total > opts.maxBytes) {
            res.destroy();
            reject(new SafeFetchError(`Response too large (max ${opts.maxBytes} bytes)`));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () =>
          resolve({ status, statusText: res.statusMessage || "", headers, body: Buffer.concat(chunks) })
        );
        res.on("error", (e) => reject(e));
      }
    );
    const timer = setTimeout(() => req.destroy(new SafeFetchError("Request timed out")), remaining);
    req.on("timeout", () => req.destroy(new SafeFetchError("Request timed out")));
    req.on("error", (e) => {
      clearTimeout(timer);
      // a refusal from safeLookup surfaces here as the SafeFetchError it threw
      reject(e);
    });
    req.on("close", () => clearTimeout(timer));
    req.end();
  });
}

/**
 * Fetch a caller-supplied URL under the SSRF policy above. Throws
 * SafeFetchError (with .blocked=true for policy refusals) on refusal, timeout
 * or oversize; returns non-2xx responses normally (check .ok).
 */
export async function safeFetch(input: string, options: SafeFetchOptions = {}): Promise<SafeResponse> {
  const method = options.method ?? "GET";
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 5;
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  const headers = options.headers ?? {};

  let current = input;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const policy = checkUrlPolicy(current);
    if (!policy.ok) throw new SafeFetchError(policy.reason, true);

    let res;
    try {
      res = await requestOnce(policy.url, { method, maxBytes, headers }, deadline);
    } catch (e) {
      if (e instanceof SafeFetchError) throw e;
      throw new SafeFetchError(e instanceof Error ? e.message : "Fetch failed");
    }

    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      let next: URL;
      try {
        next = new URL(res.headers.location, policy.url);
      } catch {
        throw new SafeFetchError("Invalid redirect");
      }
      current = next.toString();
      continue;
    }

    const body = res.body;
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      statusText: res.statusText,
      url: policy.url.toString(),
      headers: res.headers,
      body,
      text: () => body.toString("utf8"),
    };
  }
  throw new SafeFetchError("Too many redirects");
}
