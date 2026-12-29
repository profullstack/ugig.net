import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  SOURCE_COOKIE,
  buildSignupSource,
  cleanHeardFrom,
  decodeFirstTouch,
  encodeFirstTouch,
  externalReferrerHost,
  firstTouchFromRequest,
  recordSignupSource,
  shouldRememberFirstTouch,
  userAgentFamily,
} from "./signup-source";

function req(url: string, init: { headers?: Record<string, string>; method?: string } = {}) {
  return new NextRequest(new URL(url, "https://ugig.net"), init);
}

describe("externalReferrerHost", () => {
  it("keeps an outside host, lower-cased, without the path", () => {
    expect(externalReferrerHost("https://ChatGPT.com/c/abc?x=1")).toBe("chatgpt.com");
  });
  it("ignores our own pages and junk", () => {
    expect(externalReferrerHost("https://ugig.net/signup")).toBeUndefined();
    expect(externalReferrerHost("https://www.ugig.net/")).toBeUndefined();
    expect(externalReferrerHost("binance.com")).toBeUndefined();
    expect(externalReferrerHost(null)).toBeUndefined();
  });
});

describe("firstTouchFromRequest", () => {
  it("reads campaign tags, ref and the landing path", () => {
    const touch = firstTouchFromRequest(
      req("/for-hire?utm_source=chatgpt.com&utm_medium=referral&ref=alice", {
        headers: { referer: "https://chatgpt.com/" },
      })
    );
    expect(touch).toEqual({
      utm_source: "chatgpt.com",
      utm_medium: "referral",
      utm_campaign: undefined,
      ref: "alice",
      referrer_host: "chatgpt.com",
      landing_path: "/for-hire",
    });
  });
  it("is null for a plain visit with no signal", () => {
    expect(firstTouchFromRequest(req("/gigs", { headers: { referer: "https://ugig.net/" } }))).toBeNull();
  });
  it("drops non-printable characters and caps length", () => {
    const touch = firstTouchFromRequest(req(`/?utm_source=${"a".repeat(300)}%0d%0aX`));
    expect(touch?.utm_source).toHaveLength(80);
  });
});

describe("cookie round trip", () => {
  it("encodes and decodes the same touch", () => {
    const touch = { utm_source: "chatgpt.com", referrer_host: "chatgpt.com", landing_path: "/" };
    expect(decodeFirstTouch(encodeFirstTouch(touch))).toEqual(touch);
  });
  it("ignores unknown keys and empty cookies", () => {
    expect(decodeFirstTouch("evil=1&utm_source=x")).toEqual({ utm_source: "x" });
    expect(decodeFirstTouch(undefined)).toEqual({});
  });
});

describe("shouldRememberFirstTouch", () => {
  it("remembers a page view", () => {
    expect(shouldRememberFirstTouch(req("/?utm_source=x"))).toBe(true);
  });
  it("skips API calls, router prefetches, non-GET and visitors who already have one", () => {
    expect(shouldRememberFirstTouch(req("/api/gigs?utm_source=x"))).toBe(false);
    expect(shouldRememberFirstTouch(req("/checkout?_rsc=abc&utm_source=x"))).toBe(false);
    expect(shouldRememberFirstTouch(req("/?utm_source=x", { method: "POST" }))).toBe(false);
    expect(
      shouldRememberFirstTouch(req("/?utm_source=y", { headers: { cookie: `${SOURCE_COOKIE}=utm_source%3Dx` } }))
    ).toBe(false);
  });
});

describe("userAgentFamily", () => {
  it.each([
    ["Mozilla/5.0 AppleWebKit/537.36; compatible; ChatGPT-User/1.0; +https://openai.com/bot", "chatgpt"],
    ["Mozilla/5.0 (Windows NT 10.0; Microsoft Windows 10.0; zh-CN) PowerShell/7.4", "powershell"],
    ["curl/8.5.0", "curl"],
    ["Python-urllib/3.12", "python"],
    ["python-requests/2.32", "python"],
    ["node", "node"],
    ["Muse agent setup", "agent"],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/158.0 Safari/537.36", "browser"],
    ["InfiniteCloud/1.0", "other"],
    ["", "none"],
  ])("%s -> %s", (ua, family) => {
    expect(userAgentFamily(ua)).toBe(family);
  });
});

describe("cleanHeardFrom", () => {
  it("keeps a short single line", () => {
    expect(cleanHeardFrom("  ChatGPT\n told me ")).toBe("ChatGPT told me");
    expect(cleanHeardFrom("x".repeat(500))).toHaveLength(200);
  });
  it("is undefined for anything but text", () => {
    expect(cleanHeardFrom(42)).toBeUndefined();
    expect(cleanHeardFrom("   ")).toBeUndefined();
  });
});

describe("buildSignupSource", () => {
  it("prefers the first-touch cookie and adds the call's user agent and heard_from", () => {
    const cookie = encodeFirstTouch({ utm_source: "chatgpt.com", landing_path: "/for-hire" });
    const row = buildSignupSource(
      req("/api/auth/signup?utm_source=later", {
        method: "POST",
        headers: { cookie: `${SOURCE_COOKIE}=${encodeURIComponent(cookie)}`, "user-agent": "curl/8.5.0" },
      }),
      "u1",
      "web",
      { heard_from: "a YouTube tutorial", ref: "alice" }
    );
    expect(row).toMatchObject({
      user_id: "u1",
      method: "web",
      utm_source: "chatgpt.com",
      landing_path: "/for-hire",
      ref: "alice",
      heard_from: "a YouTube tutorial",
      ua_family: "curl",
      user_agent: "curl/8.5.0",
    });
  });
  it("uses tags on the signup call itself when there is no cookie (agents)", () => {
    const row = buildSignupSource(
      req("/api/auth/agent-register?utm_source=muse", { method: "POST", headers: { "user-agent": "Muse agent setup" } }),
      "u2",
      "agent_register"
    );
    expect(row.utm_source).toBe("muse");
    expect(row.landing_path).toBeNull();
    expect(row.heard_from).toBeNull();
    expect(row.ua_family).toBe("agent");
  });
});

describe("recordSignupSource", () => {
  it("upserts one row and never overwrites an earlier one", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const svc = { from: vi.fn().mockReturnValue({ upsert }) } as any;
    await recordSignupSource(svc, req("/api/auth/agent-register", { method: "POST" }), "u1", "agent_register", {
      heard_from: "chatgpt",
    });
    expect(svc.from).toHaveBeenCalledWith("signup_sources");
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: "u1", method: "agent_register", heard_from: "chatgpt" }),
      { onConflict: "user_id", ignoreDuplicates: true }
    );
  });
  it("swallows a database error and a throw", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = { from: () => ({ upsert: vi.fn().mockResolvedValue({ error: { message: "no table" } }) }) } as any;
    await expect(recordSignupSource(failing, req("/x"), "u1", "web")).resolves.toBeUndefined();
    const throwing = { from: () => { throw new Error("down"); } } as any;
    await expect(recordSignupSource(throwing, req("/x"), "u1", "web")).resolves.toBeUndefined();
    spy.mockRestore();
  });
});
