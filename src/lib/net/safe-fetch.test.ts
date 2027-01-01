import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  isPublicAddress,
  checkUrlPolicy,
  safeFetch,
  SafeFetchError,
  __setPolicyForTests,
} from "./safe-fetch";

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "::ffff:10.0.0.1",
    "::127.0.0.1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "2001:db8::1",
    "not-an-ip",
  ])("refuses %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each(["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "::ffff:1.1.1.1", "64:ff9b::101:101"])(
    "allows %s",
    (ip) => {
      expect(isPublicAddress(ip)).toBe(true);
    }
  );
});

describe("checkUrlPolicy", () => {
  it.each([
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::1]/",
    "http://127.0.0.1/",
    "http://0x7f000001/",
    "http://2130706433/",
    "http://017700000001/",
    "http://169.254.169.254/latest/meta-data/",
    "http://localhost/",
    "http://foo.localhost/",
    "http://metadata.google.internal/",
    "http://intranet/",
    "file:///etc/passwd",
    "gopher://example.com/",
    "ftp://example.com/",
    "http://user:pw@example.com/",
    "http://example.com:22/",
    "http://example.com:6379/",
  ])("refuses %s", (u) => {
    expect(checkUrlPolicy(u).ok).toBe(false);
  });

  it.each(["https://example.com/", "http://example.com:8080/x", "https://1.1.1.1/"])("allows %s", (u) => {
    expect(checkUrlPolicy(u).ok).toBe(true);
  });
});

describe("safeFetch", () => {
  let server: http.Server;
  let base: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/ok") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<title>hi</title>");
      } else if (req.url === "/to-private") {
        res.writeHead(302, { location: "http://10.0.0.1/" });
        res.end();
      } else if (req.url === "/to-mapped") {
        res.writeHead(301, { location: "http://[::ffff:169.254.169.254]/latest/meta-data/" });
        res.end();
      } else if (req.url === "/to-localhost") {
        res.writeHead(307, { location: `http://localhost:${(server.address() as AddressInfo).port}/ok` });
        res.end();
      } else if (req.url === "/to-ok") {
        res.writeHead(302, { location: "/ok" });
        res.end();
      } else if (req.url === "/loop") {
        res.writeHead(302, { location: "/loop" });
        res.end();
      } else if (req.url === "/big") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("x".repeat(5000));
      } else if (req.url === "/slow") {
        setTimeout(() => res.end("late"), 2000);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.close();
  });

  afterEach(() => __setPolicyForTests(null));

  it("refuses loopback under the production policy", async () => {
    await expect(safeFetch("http://127.0.0.1/ok")).rejects.toMatchObject({ blocked: true });
  });

  it("refuses an IPv4-mapped IPv6 loopback literal", async () => {
    await expect(safeFetch("http://[::ffff:127.0.0.1]/")).rejects.toMatchObject({ blocked: true });
  });

  it("refuses the random test port under the production policy", async () => {
    await expect(safeFetch(`${base}/ok`)).rejects.toMatchObject({ blocked: true });
  });

  describe("with the loopback test server allowed", () => {
    const allowLoopback = (ip: string) => ip === "127.0.0.1" || isPublicAddress(ip);
    const url = (path: string) => `${base}${path}`;
    const allow = () => __setPolicyForTests({ address: allowLoopback, anyPort: true });

    it("fetches a normal page", async () => {
      allow();
      const res = await safeFetch(url("/ok"));
      expect(res.ok).toBe(true);
      expect(res.text()).toContain("<title>hi</title>");
    });

    it("follows a same-origin redirect", async () => {
      allow();
      const res = await safeFetch(url("/to-ok"));
      expect(res.status).toBe(200);
      expect(res.url).toBe(url("/ok"));
    });

    it("re-checks every redirect hop: private target", async () => {
      allow();
      await expect(safeFetch(url("/to-private"))).rejects.toMatchObject({ blocked: true });
    });

    it("re-checks every redirect hop: IPv4-mapped metadata address", async () => {
      allow();
      await expect(safeFetch(url("/to-mapped"))).rejects.toMatchObject({ blocked: true });
    });

    it("re-checks every redirect hop: localhost by name", async () => {
      allow();
      await expect(safeFetch(url("/to-localhost"))).rejects.toMatchObject({ blocked: true });
    });

    it("stops redirect loops", async () => {
      allow();
      await expect(safeFetch(url("/loop"))).rejects.toThrow(/redirects/);
    });

    it("caps the body size", async () => {
      allow();
      await expect(safeFetch(url("/big"), { maxBytes: 1000 })).rejects.toThrow(/too large/);
    });

    it("times out", async () => {
      allow();
      await expect(safeFetch(url("/slow"), { timeoutMs: 300 })).rejects.toThrow(/timed out/);
    });

    it("HEAD works", async () => {
      allow();
      const res = await safeFetch(url("/ok"), { method: "HEAD" });
      expect(res.ok).toBe(true);
    });
  });
});
