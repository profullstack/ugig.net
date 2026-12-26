import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabase } from "@/test/fake-supabase";

let db: FakeSupabase;
const wallets = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => db }));
vi.mock("@/lib/orders/paypal-payout", () => ({ loadPaypalPayoutEmail: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/orders/buy-now", () => ({
  sellerEscrowWallets: wallets,
  ownerNotReadyMessage: () => "Add a payout wallet",
  paypalBuyNowEnabled: () => true,
}));

import { getService, listPublicServices, saveService, unpublishService } from "./store";
import { serviceGigFields, serviceSchema, serviceSlug } from "./schema";
import { canBecomeService, prefillFromGig } from "./from-gig";
import { deleteService } from "./store";

const input = {
  name: "Website QA",
  headline: "Find what is broken on your site before customers do",
  summary: "We test your signup, checkout and key pages in a real browser, then send a bug report your developer can use.",
  category: "Development",
  price_usd: 199,
  delivery_days: 3,
  included: ["Up to 10 pages on one site", "Up to 3 key flows tested", "Steps and a screenshot per bug"],
  steps: [1, 2, 3].map((n) => ({ title: `Step ${n}`, body: "Something useful happens in this step." })),
  faq: [1, 2].map((n) => ({ q: `Question number ${n}?`, a: "An answer that is long enough to help." })),
};
const parsed = serviceSchema.parse(input);
const SELLER = "seller-1";

function seed(plan: string) {
  const profile = { id: SELLER, username: "alice", is_spam: false, full_name: "Alice" };
  db = createFakeSupabase({
    profiles: [profile],
    subscriptions: [{ user_id: SELLER, plan, status: "active" }],
    gigs: [],
    service_pages: [],
  });
}
/** The fake client has no joins: attach what the real select embeds. */
function join() {
  for (const p of db.tables.service_pages) {
    p.seller = db.tables.profiles.find((x) => x.id === p.user_id);
    p.gig = db.tables.gigs.find((g) => g.id === p.gig_id) ?? null;
  }
}

describe("service rules", () => {
  it.each([
    [{ price_usd: 98.99 }, /start at \$99/],
    [{ included: ["Only one thing here"] }, /at least 3/],
    [{ steps: input.steps.slice(0, 2) }, /exactly 3/],
    [{ faq: [] }, /at least 2/],
    [{ category: "Nonsense" }, /Category must be/],
  ])("refuses %j", (change, message) => {
    const r = serviceSchema.safeParse({ ...input, ...change });
    expect(r.success).toBe(false);
    expect(r.error!.issues[0].message).toMatch(message);
  });

  it("strips HTML from seller text", () => {
    expect(serviceSchema.parse({ ...input, headline: "<script>x</script>A safe headline for buyers" }).headline).not.toContain("<");
  });

  it("makes slugs that cannot shadow our own pages", () => {
    expect(serviceSlug("Website QA!", "Alice")).toBe("website-qa-alice");
    expect(serviceSlug("new", "")).toBe("service-new");
    expect(serviceSlug("修复", "")).toMatch(/^[a-z0-9-]{3,}$/);
  });
});

describe("listing title", () => {
  it("joins the name and headline without repeating the name", () => {
    expect(serviceGigFields(parsed, "x").title).toBe("Website QA: Find what is broken on your site before customers do");
    const same = { ...parsed, name: "Audit your checkout", headline: "Audit your checkout: full report" };
    expect(serviceGigFields(same, "x").title).toBe("Audit your checkout: full report");
  });
});

describe("publishing", () => {
  beforeEach(() => wallets.mockResolvedValue({ ok: true, wallets: [] }));

  it("saves a draft but does not publish without Pro", async () => {
    seed("free");
    const r = await saveService(SELLER, parsed, { publish: true });
    expect(r).toMatchObject({ ok: false, status: 403, body: { code: "pro_required", slug: "website-qa-alice" } });
    expect(db.tables.service_pages).toHaveLength(1);
    expect(db.tables.service_pages[0].status ?? "draft").toBe("draft");
    expect(db.tables.gigs).toHaveLength(0);
  });

  it("needs a way to pay the seller", async () => {
    seed("pro");
    wallets.mockResolvedValue({ ok: false, reason: "not_connected" });
    expect(await saveService(SELLER, parsed, { publish: true })).toMatchObject({ ok: false, status: 409, body: { code: "payout_required" } });
    expect(db.tables.gigs).toHaveLength(0);
  });
});

describe("who can see a service", () => {
  beforeEach(() => {
    seed("pro");
    db.tables.gigs.push({ id: "g1", poster_id: SELLER, status: "active", budget_min: 199, expires_at: null });
    db.tables.service_pages.push({ ...parsed, id: "s1", user_id: SELLER, slug: "qa", status: "published", gig_id: "g1", published_at: "2026-12-25" });
    join();
  });

  it("is public while Pro is active", async () => {
    expect((await getService("qa", null))?.live).toBe(true);
    expect(await listPublicServices()).toHaveLength(1);
  });

  it("never exposes the spam flag", async () => {
    expect((await getService("qa", null))!.service.seller).not.toHaveProperty("is_spam");
  });

  it.each([
    ["Pro lapsed", () => (db.tables.subscriptions[0].plan = "free")],
    ["the listing was closed", () => (db.tables.gigs[0].status = "closed")],
    ["the listing price was changed", () => (db.tables.gigs[0].budget_min = 5)],
    ["the seller is held as spam", () => (db.tables.profiles[0].is_spam = true)],
    ["it is a draft", () => (db.tables.service_pages[0].status = "draft")],
  ])("is hidden from the public, not its owner, when %s", async (_why, change) => {
    change();
    expect(await getService("qa", null)).toBeNull();
    expect(await getService("qa", "someone-else")).toBeNull();
    expect(await listPublicServices()).toHaveLength(0);
    expect(await getService("qa", SELLER)).toMatchObject({ live: false, own: true });
  });

  it("only its owner can change it", async () => {
    db.tables.profiles.push({ id: "mallory", username: "mallory", is_spam: false });
    expect(await saveService("mallory", parsed, { slug: "qa", publish: false })).toMatchObject({ ok: false, status: 404 });
    expect(await unpublishService("mallory", "qa")).toMatchObject({ ok: false, status: 404 });
    expect(db.tables.gigs[0].status).toBe("active");
  });
});

describe("turning an ad into a service", () => {
  const ad = {
    id: "11111111-1111-4111-8111-111111111111",
    poster_id: SELLER,
    title: "I will audit your website checkout: full report",
    description: "I test checkout on phone and desktop.\n\nWhat you get:\n- A list of every broken step\n- Screenshots of each problem\n1. A call to go through it",
    category: "Development",
    listing_type: "for_hire",
    status: "active",
    budget_type: "fixed",
    budget_min: 150,
    budget_max: 150,
    payment_coin: null,
    duration: "48 hours",
    expires_at: null,
  };
  beforeEach(() => {
    wallets.mockResolvedValue({ ok: true, wallets: [] });
    seed("free");
    db.tables.gigs.push({ ...ad });
  });

  it.each([
    [{}, true],
    [{ budget_min: 98 }, false],
    [{ listing_type: "hiring" }, false],
    [{ budget_type: "hourly" }, false],
    [{ status: "draft" }, false],
    [{ payment_coin: "SATS", budget_min: 5000 }, false],
  ])("offers it for %j: %s", (change, expected) => {
    expect(canBecomeService({ ...ad, ...change })).toBe(expected);
  });

  it("fills the form from what the ad says", () => {
    expect(prefillFromGig(ad)).toMatchObject({
      name: "Audit your website checkout",
      summary: "I test checkout on phone and desktop.",
      price: "150",
      days: "2",
      included: "A list of every broken step\nScreenshots of each problem\nA call to go through it",
    });
  });

  it("does not end a shortened name on a dangling word", () => {
    const title = "Build a mobile quote calculator for your service business in English or Spanish";
    expect(prefillFromGig({ ...ad, title }).name).toBe("Build a mobile quote calculator for your service business");
  });

  it("links the ad to the draft without touching or closing it", async () => {
    await saveService(SELLER, parsed, { publish: false, fromGig: ad.id }).catch(() => undefined);
    expect(db.tables.service_pages[0].gig_id).toBe(ad.id);
    expect(db.tables.gigs[0]).toMatchObject({ title: ad.title, budget_min: 150, status: "active" });
    db.tables.service_pages[0].status = "draft";
    join();
    expect(await deleteService(SELLER, db.tables.service_pages[0].slug)).toBe(true);
    expect(db.tables.gigs[0].status).toBe("active");
  });

  it("refuses someone else's ad", async () => {
    db.tables.profiles.push({ id: "mallory", username: "mallory", is_spam: false });
    expect(await saveService("mallory", parsed, { publish: false, fromGig: ad.id })).toMatchObject({ ok: false, status: 400 });
    expect(db.tables.service_pages).toHaveLength(0);
  });
});
