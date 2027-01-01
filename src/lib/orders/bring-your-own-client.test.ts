import { describe, it, expect } from "vitest";
import { bringYourOwnClient, clientShareUrl } from "./bring-your-own-client";
import { BUY_NOW_FEE_PERCENT } from "./buy-now";

describe("bring your own client", () => {
  it("tags the listing link with the seller", () => {
    const url = new URL(clientShareUrl("abc-123", "lumora"));
    expect(url.pathname).toBe("/for-hire/abc-123");
    expect(url.searchParams.get("utm_source")).toBe("seller");
    expect(url.searchParams.get("utm_medium")).toBe("byoc");
    expect(url.searchParams.get("utm_campaign")).toBe("lumora");
  });

  it("builds a ready-to-send message with the existing Buy now fee", () => {
    const b = bringYourOwnClient({ id: "g1", title: "Landing page in 48h" }, "seller1");
    expect(b.message).toContain("Landing page in 48h");
    expect(b.message).toContain(b.share_url);
    expect(b.message).toMatch(/escrow/);
    expect(b.fee_percent).toBe(BUY_NOW_FEE_PERCENT);
    expect(b.how).toContain(`${100 - BUY_NOW_FEE_PERCENT}%`);
  });
});
