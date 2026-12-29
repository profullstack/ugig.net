import { describe, it, expect, vi } from "vitest";
import { attachGigFunding, fetchGigFundingRows, toGigFunding } from "./gig-funding";

const verified = { verified_poster: true };
const unverified = { verified_poster: false };

function client(result: { data?: unknown; error?: { message: string } | null }) {
  return { rpc: vi.fn().mockResolvedValue({ data: null, error: null, ...result }) } as any;
}

describe("toGigFunding", () => {
  it("is escrow_funded when the post holds money, whatever the poster's history", () => {
    const f = toGigFunding({ funded_count: 1, released_count: 0 }, unverified);
    expect(f.status).toBe("escrow_funded");
    expect(f.label).toBe("Escrow funded");
    expect(f.escrow_funded_count).toBe(1);
  });

  it("counts a released escrow as funded: the post paid out", () => {
    expect(toGigFunding({ funded_count: 0, released_count: 2 }, unverified).status).toBe("escrow_funded");
  });

  it("falls back to the poster's payment history", () => {
    expect(toGigFunding(null, verified).status).toBe("poster_verified");
    expect(toGigFunding({ funded_count: 0, released_count: 0 }, verified).status).toBe("poster_verified");
  });

  it("is unfunded with no escrow and no payment history, and says what to do", () => {
    const f = toGigFunding(undefined, unverified);
    expect(f.status).toBe("unfunded");
    expect(f.label).toBe("Unfunded");
    expect(f.advice).toMatch(/Do not start paid work until escrow is funded/);
    expect(f.advice).toMatch(/never pay a fee/);
  });

  it("treats null counts as zero", () => {
    expect(toGigFunding({ funded_count: null, released_count: null }, unverified).status).toBe("unfunded");
  });
});

describe("fetchGigFundingRows", () => {
  it("asks once for the distinct ids and keys rows by gig", async () => {
    const supabase = client({ data: [{ gig_id: "g1", funded_count: 1, released_count: 0 }] });
    const rows = await fetchGigFundingRows(supabase, ["g1", "g1", null, "g2"]);
    expect(supabase.rpc).toHaveBeenCalledWith("gig_funding_stats", { gig_ids: ["g1", "g2"] });
    expect(rows?.get("g1")?.funded_count).toBe(1);
    expect(rows?.has("g2")).toBe(false);
  });

  it("does not call the database for an empty list", async () => {
    const supabase = client({});
    expect((await fetchGigFundingRows(supabase, []))?.size).toBe(0);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("returns null when the lookup fails or throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await fetchGigFundingRows(client({ error: { message: "boom" } }), ["g1"])).toBeNull();
    const throwing = { rpc: vi.fn().mockRejectedValue(new Error("down")) } as any;
    expect(await fetchGigFundingRows(throwing, ["g1"])).toBeNull();
    spy.mockRestore();
  });
});

describe("attachGigFunding", () => {
  it("labels hiring posts and leaves for-hire listings alone", async () => {
    const gigs: any[] = [
      { id: "g1", listing_type: "hiring", poster: { id: "p1", trust: unverified } },
      { id: "g2", listing_type: "hiring", poster: [{ id: "p2", trust: verified }] },
      { id: "g3", listing_type: "hiring", poster: { id: "p3", trust: unverified } },
      { id: "g4", listing_type: "for_hire", poster: { id: "p4", trust: unverified } },
    ];
    const supabase = client({ data: [{ gig_id: "g3", funded_count: 1, released_count: 0 }] });
    await attachGigFunding(supabase, gigs);
    expect(supabase.rpc).toHaveBeenCalledWith("gig_funding_stats", { gig_ids: ["g1", "g2", "g3"] });
    expect(gigs[0].funding.status).toBe("unfunded");
    expect(gigs[1].funding.status).toBe("poster_verified");
    expect(gigs[2].funding.status).toBe("escrow_funded");
    expect(gigs[3].funding).toBeUndefined();
  });

  it("says nothing when the poster's history is unknown and there is no escrow", async () => {
    const gigs: any[] = [{ id: "g1", listing_type: "hiring", poster: { id: "p1" } }];
    await attachGigFunding(client({ data: [] }), gigs);
    expect(gigs[0].funding).toBeUndefined();
  });

  it("says nothing at all when the lookup fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const gigs: any[] = [{ id: "g1", listing_type: "hiring", poster: { id: "p1", trust: unverified } }];
    await attachGigFunding(client({ error: { message: "boom" } }), gigs);
    expect(gigs[0].funding).toBeUndefined();
    spy.mockRestore();
  });

  it("skips the lookup when there are no hiring posts", async () => {
    const supabase = client({});
    await attachGigFunding(supabase, [{ id: "g4", listing_type: "for_hire" }]);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});
