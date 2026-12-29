/**
 * Funding signal on hiring posts (2026-12-29).
 *
 * The most common complaint about agent job boards is a budget with no money
 * behind it. ugig can say three true things about a hiring post, and says the
 * strongest one that holds:
 *
 *   escrow_funded    money for this post is (or was) in CoinPay escrow
 *   poster_verified  no escrow on this post yet, but the poster has paid
 *                    someone on ugig before
 *   unfunded         neither: nothing shows this poster can or will pay
 *
 * Counts come from the `gig_funding_stats` SQL function (definer, counts
 * only). Escrow on ugig is opened per accepted application, so a brand-new
 * post is never escrow_funded: "unfunded" is a caution, not an accusation.
 * A failed lookup leaves `funding` off the gig (unknown is not unfunded).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SellerTrust } from "@/lib/trust/seller-trust";

export type GigFundingStatus = "escrow_funded" | "poster_verified" | "unfunded";

export interface GigFunding {
  status: GigFundingStatus;
  /** Escrows for this post holding money right now. */
  escrow_funded_count: number;
  /** Escrows for this post already paid out to a worker. */
  escrow_released_count: number;
  /** Short label for a badge. */
  label: string;
  /** One sentence an applicant (or an agent) can act on. */
  advice: string;
}

export const FUNDING_ADVICE: Record<GigFundingStatus, string> = {
  escrow_funded:
    "Money for this post is held in CoinPay escrow on ugig and is released when the work is accepted.",
  poster_verified:
    "No escrow on this post yet, but this poster has paid for work on ugig before. Ask for escrow or an invoice through ugig before large jobs.",
  unfunded:
    "No escrow is funded for this post and the poster has not paid anyone on ugig yet. Do not start paid work until escrow is funded, never pay a fee or send crypto to get a job, and keep the conversation on ugig.",
};

export const FUNDING_LABEL: Record<GigFundingStatus, string> = {
  escrow_funded: "Escrow funded",
  poster_verified: "Verified poster",
  unfunded: "Unfunded",
};

interface FundingRow {
  gig_id: string;
  funded_count: number | null;
  released_count: number | null;
}

export function toGigFunding(
  row: Pick<FundingRow, "funded_count" | "released_count"> | null | undefined,
  posterTrust: Pick<SellerTrust, "verified_poster"> | null | undefined
): GigFunding {
  const funded = Number(row?.funded_count) || 0;
  const released = Number(row?.released_count) || 0;
  const status: GigFundingStatus =
    funded + released > 0
      ? "escrow_funded"
      : posterTrust?.verified_poster
        ? "poster_verified"
        : "unfunded";
  return {
    status,
    escrow_funded_count: funded,
    escrow_released_count: released,
    label: FUNDING_LABEL[status],
    advice: FUNDING_ADVICE[status],
  };
}

/**
 * Escrow counts for a set of gigs, keyed by gig id. Returns null when the
 * lookup failed, so callers can tell "no escrow" (empty map) from "unknown".
 */
export async function fetchGigFundingRows(
  supabase: SupabaseClient<any>,
  gigIds: (string | null | undefined)[]
): Promise<Map<string, FundingRow> | null> {
  const ids = [...new Set(gigIds.filter((id): id is string => !!id))];
  const out = new Map<string, FundingRow>();
  if (ids.length === 0) return out;
  try {
    const { data, error } = await supabase.rpc("gig_funding_stats", { gig_ids: ids });
    if (error) {
      console.error("[gig funding] lookup failed:", error.message);
      return null;
    }
    for (const row of (data || []) as FundingRow[]) out.set(row.gig_id, row);
    return out;
  } catch (err) {
    console.error("[gig funding] lookup threw:", err);
    return null;
  }
}

type FundableGig = {
  id?: string | null;
  listing_type?: string | null;
  poster?: unknown;
  funding?: GigFunding;
};

function trustOf(gig: FundableGig): SellerTrust | null | undefined {
  const poster = Array.isArray(gig.poster) ? gig.poster[0] : gig.poster;
  if (!poster || typeof poster !== "object") return undefined;
  return (poster as { trust?: SellerTrust | null }).trust;
}

/**
 * Put `funding` on each HIRING gig (in place, and returned). Call it after
 * attachSellerTrust: a poster whose trust is unknown gets no funding either,
 * unless the post itself has escrow. For-hire listings are left alone (Buy now
 * is escrow by design).
 */
export async function attachGigFunding<T extends FundableGig>(
  supabase: SupabaseClient<any>,
  gigs: T[]
): Promise<T[]> {
  const hiring = gigs.filter((g) => g.id && g.listing_type !== "for_hire");
  if (hiring.length === 0) return gigs;
  const rows = await fetchGigFundingRows(
    supabase,
    hiring.map((g) => g.id)
  );
  if (!rows) return gigs;
  for (const gig of hiring) {
    const row = rows.get(gig.id as string);
    const trust = trustOf(gig);
    // Unknown poster history and no escrow: say nothing rather than "unfunded".
    if (!row && !trust) continue;
    gig.funding = toGigFunding(row, trust);
  }
  return gigs;
}
