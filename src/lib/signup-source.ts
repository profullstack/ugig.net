/**
 * Where a signup came from (2026-12-29).
 *
 * ugig stored nothing about it, so when signups tripled overnight the cause
 * could not be traced: most new accounts are agents registering by script,
 * and a script sends no referrer. Three signals are kept, once per account,
 * in `signup_sources` (service role only, no IP):
 *
 *  - first touch: campaign tags, the first external referrer host and the
 *    landing path, remembered in the `ugig_src` cookie by the proxy until the
 *    visitor signs up;
 *  - the signup call itself: its User-Agent (and any utm/ref on its URL);
 *  - `heard_from`: the account's own answer, optional, which is the only one
 *    a headless agent can give.
 *
 * Recording never blocks or fails a signup.
 */
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

export const SOURCE_COOKIE = "ugig_src";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30;
const OWN_HOSTS = new Set(["ugig.net", "www.ugig.net", "localhost"]);

export interface FirstTouch {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  ref?: string;
  referrer_host?: string;
  landing_path?: string;
}

export type SignupMethod = "web" | "agent_register";

const clean = (value: string | null | undefined, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  // Printable ASCII only: these are labels for a report, not content.
  const v = value.replace(/[^\x20-\x7e]/g, "").trim().slice(0, max);
  return v || undefined;
};

/** Host of an external referrer, lower-cased; undefined for our own pages or junk. */
export function externalReferrerHost(referer: string | null | undefined): string | undefined {
  if (!referer) return undefined;
  try {
    const host = new URL(referer).hostname.toLowerCase();
    if (!host || OWN_HOSTS.has(host) || host.endsWith(".ugig.net")) return undefined;
    return clean(host, 100);
  } catch {
    return undefined;
  }
}

/**
 * The first touch carried by this request, or null when it carries none
 * (no campaign tag, no ?ref, no external referrer).
 */
export function firstTouchFromRequest(request: NextRequest): FirstTouch | null {
  const q = request.nextUrl.searchParams;
  const touch: FirstTouch = {
    utm_source: clean(q.get("utm_source"), 80),
    utm_medium: clean(q.get("utm_medium"), 80),
    utm_campaign: clean(q.get("utm_campaign"), 120),
    ref: clean(q.get("ref"), 80),
    referrer_host: externalReferrerHost(request.headers.get("referer")),
  };
  const hasSignal = Object.values(touch).some(Boolean);
  if (!hasSignal) return null;
  touch.landing_path = clean(request.nextUrl.pathname, 200);
  return touch;
}

const KEYS: (keyof FirstTouch)[] = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "ref",
  "referrer_host",
  "landing_path",
];

export function encodeFirstTouch(touch: FirstTouch): string {
  const p = new URLSearchParams();
  for (const k of KEYS) if (touch[k]) p.set(k, touch[k] as string);
  return p.toString();
}

export function decodeFirstTouch(value: string | null | undefined): FirstTouch {
  if (!value) return {};
  const out: FirstTouch = {};
  try {
    const p = new URLSearchParams(value);
    for (const k of KEYS) {
      const v = clean(p.get(k), k === "landing_path" ? 200 : 120);
      if (v) out[k] = v;
    }
  } catch {
    // A mangled cookie is no source, not an error.
  }
  return out;
}

/**
 * Should the proxy remember this request as the visitor's first touch?
 * Page views only (no API, no router prefetch), and never over an older touch.
 */
export function shouldRememberFirstTouch(request: NextRequest): boolean {
  if (request.method !== "GET") return false;
  if (request.nextUrl.pathname.startsWith("/api/")) return false;
  if (request.nextUrl.searchParams.has("_rsc")) return false;
  if (request.cookies.get(SOURCE_COOKIE)?.value) return false;
  return true;
}

export const SOURCE_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax" as const,
  maxAge: COOKIE_MAX_AGE,
  path: "/",
};

/** Coarse family of whatever made the signup call. */
export function userAgentFamily(ua: string | null | undefined): string {
  const s = (ua || "").toLowerCase();
  if (!s) return "none";
  if (s.includes("chatgpt") || s.includes("openai")) return "chatgpt";
  if (s.includes("powershell")) return "powershell";
  if (s.startsWith("curl/")) return "curl";
  if (s.includes("python") || s.includes("aiohttp") || s.includes("httpx")) return "python";
  if (s === "node" || s.includes("node-fetch") || s.includes("undici") || s.includes("axios") || s.includes("bun/")) return "node";
  if (s.includes("agent") || s.includes("bot")) return "agent";
  if (s.startsWith("mozilla/")) return "browser";
  return "other";
}

/** `heard_from` as an account may send it: short, single line, printable. */
export function cleanHeardFrom(value: unknown): string | undefined {
  return typeof value === "string" ? clean(value.replace(/\s+/g, " "), 200) : undefined;
}

export interface SignupSourceRow {
  user_id: string;
  method: SignupMethod;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  ref: string | null;
  referrer_host: string | null;
  landing_path: string | null;
  heard_from: string | null;
  ua_family: string;
  user_agent: string | null;
}

/** The row for this signup: the cookie's first touch, topped up from the call itself. */
export function buildSignupSource(
  request: NextRequest,
  userId: string,
  method: SignupMethod,
  extra: { heard_from?: unknown; ref?: unknown } = {}
): SignupSourceRow {
  const cookie = decodeFirstTouch(request.cookies.get(SOURCE_COOKIE)?.value);
  const own = firstTouchFromRequest(request) ?? {};
  const ua = request.headers.get("user-agent");
  const bodyRef = typeof extra.ref === "string" ? clean(extra.ref, 80) : undefined;
  return {
    user_id: userId,
    method,
    utm_source: cookie.utm_source ?? own.utm_source ?? null,
    utm_medium: cookie.utm_medium ?? own.utm_medium ?? null,
    utm_campaign: cookie.utm_campaign ?? own.utm_campaign ?? null,
    ref: cookie.ref ?? own.ref ?? bodyRef ?? null,
    referrer_host: cookie.referrer_host ?? own.referrer_host ?? null,
    // The signup endpoint is not a landing page: only the cookie knows that.
    landing_path: cookie.landing_path ?? null,
    heard_from: cleanHeardFrom(extra.heard_from) ?? null,
    ua_family: userAgentFamily(ua),
    user_agent: clean(ua, 200) ?? null,
  };
}

/** Store the source of a signup. Never throws: a lost row must not lose a signup. */
export async function recordSignupSource(
  svc: SupabaseClient<any>,
  request: NextRequest,
  userId: string,
  method: SignupMethod,
  extra: { heard_from?: unknown; ref?: unknown } = {}
): Promise<void> {
  try {
    const row = buildSignupSource(request, userId, method, extra);
    const { error } = await (svc as any)
      .from("signup_sources")
      .upsert(row, { onConflict: "user_id", ignoreDuplicates: true });
    if (error) console.error("[signup source] not recorded:", error.message);
  } catch (err) {
    console.error("[signup source] threw:", err);
  }
}
