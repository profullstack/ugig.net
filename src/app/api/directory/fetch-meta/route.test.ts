import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/ai", () => ({
  generateListingDescription: vi.fn(),
  generateListingTags: vi.fn(),
}));

import { POST } from "./route";

function post(url: string) {
  return POST(
    new NextRequest("https://ugig.net/api/directory/fetch-meta", {
      method: "POST",
      body: JSON.stringify({ url }),
      headers: { "content-type": "application/json" },
    })
  );
}

describe("POST /api/directory/fetch-meta SSRF policy", () => {
  it.each([
    "http://[::ffff:127.0.0.1]/",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://localhost:54321/",
    "http://10.0.0.5/",
    "file:///etc/passwd",
    "gopher://127.0.0.1:6379/_INFO",
  ])("refuses %s with 400 and never fetches", async (url) => {
    const spy = vi.spyOn(globalThis, "fetch");
    const res = await post(url);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/not allowed/i);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
