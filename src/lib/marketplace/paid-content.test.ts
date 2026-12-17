import { describe, it, expect } from "vitest";
import { withoutPaidContent, withoutPaidContentAll } from "./paid-content";

const listing = { id: "l1", seller_id: "seller", title: "T", price_sats: 500, prompt_text: "the paid prompt" };

describe("withoutPaidContent", () => {
  it("removes the sold content for a signed-out caller", () => {
    const out = withoutPaidContent(listing, "prompt_text", null);
    expect(out).not.toHaveProperty("prompt_text");
    expect(out).toMatchObject({ id: "l1", title: "T", price_sats: 500 });
  });

  it("removes it for a signed-in caller who is not the seller, buyer or not", () => {
    expect(withoutPaidContent(listing, "prompt_text", "someone-else")).not.toHaveProperty("prompt_text");
  });

  it("removes it from a free listing too: the download route hands it out", () => {
    expect(withoutPaidContent({ ...listing, price_sats: 0 }, "prompt_text", null)).not.toHaveProperty("prompt_text");
  });

  it("keeps it for the seller, whose edit form needs it", () => {
    expect(withoutPaidContent(listing, "prompt_text", "seller").prompt_text).toBe("the paid prompt");
  });

  it("does not change the object it was given", () => {
    withoutPaidContent(listing, "prompt_text", null);
    expect(listing.prompt_text).toBe("the paid prompt");
  });

  it("handles the MCP server URL the same way", () => {
    const mcp = { id: "m1", seller_id: "seller", mcp_server_url: "https://paid.example/mcp" };
    expect(withoutPaidContent(mcp, "mcp_server_url", "x")).not.toHaveProperty("mcp_server_url");
    expect(withoutPaidContent(mcp, "mcp_server_url", "seller").mcp_server_url).toBe("https://paid.example/mcp");
  });
});

describe("withoutPaidContentAll", () => {
  it("strips every listing but the viewer's own, and tolerates null", () => {
    const other = { ...listing, id: "l2", seller_id: "other" };
    const out = withoutPaidContentAll([listing, other], "prompt_text", "seller");
    expect(out[0]).toHaveProperty("prompt_text");
    expect(out[1]).not.toHaveProperty("prompt_text");
    expect(withoutPaidContentAll(null, "prompt_text", null)).toEqual([]);
  });
});
