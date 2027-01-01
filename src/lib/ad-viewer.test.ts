import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  subscription: { data: null, error: null } as { data: unknown; error: unknown },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.user } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => state.subscription }) }) }),
  }),
}));

import { AdUnit } from "@/components/AdUnit";
import { viewerSeesAds } from "./ad-viewer";

describe("who sees ads", () => {
  beforeEach(() => {
    state.user = { id: "u1" };
    state.subscription = { data: null, error: null };
  });

  it("a signed-out visitor does", async () => {
    state.user = null;
    expect(await viewerSeesAds()).toBe(true);
    expect(await AdUnit({})).not.toBeNull();
  });

  it("a free account does, with or without a subscription row", async () => {
    expect(await viewerSeesAds()).toBe(true);
    state.subscription.data = { plan: "free", status: "active" };
    expect(await viewerSeesAds()).toBe(true);
  });

  it("a lapsed Pro account does", async () => {
    state.subscription.data = { plan: "pro", status: "canceled" };
    expect(await viewerSeesAds()).toBe(true);
  });

  it("Pro and lifetime members do not", async () => {
    for (const plan of ["pro", "lifetime"]) {
      state.subscription.data = { plan, status: "active" };
      expect(await viewerSeesAds()).toBe(false);
      expect(await AdUnit({})).toBeNull();
    }
  });

  it("a signed-in user whose plan cannot be read does not", async () => {
    state.subscription = { data: null, error: { message: "timeout" } };
    expect(await viewerSeesAds()).toBe(false);
  });
});
