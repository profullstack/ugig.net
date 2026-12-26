import { createServiceClient } from "@/lib/supabase/service";
import { checkGigListing, listingRefusalBody } from "@/lib/gig-listing-check";
import { loadPaypalPayoutEmail } from "@/lib/orders/paypal-payout";
import { ownerNotReadyMessage, paypalBuyNowEnabled, sellerEscrowWallets } from "@/lib/orders/buy-now";
import { PRO_MONTHLY_PRICE_USD, checkoutHref, hasPaidAccess } from "@/lib/plans";
import { canBecomeService, type OfferableGig } from "./from-gig";
import {
  MAX_SERVICES_PER_USER,
  SERVICE_MIN_PRICE_USD,
  serviceGigFields,
  serviceSlug,
  type ServiceInput,
  type ServicePage,
} from "./schema";

/* service_pages has no RLS policies: every read and write goes through here. */

const COLUMNS =
  "id, slug, status, gig_id, name, headline, summary, category, accent, price_usd, delivery_days, included, steps, faq, " +
  "buyer_prompt, published_at, updated_at, " +
  "seller:profiles!service_pages_user_id_fkey(id, username, full_name, avatar_url, account_type, average_rating, total_reviews, is_spam), " +
  "gig:gigs(status, budget_min, expires_at)";

const LISTING_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;

type Row = any;
const db = () => createServiceClient() as any;

export type ServiceResult =
  | { ok: true; service: ServicePage }
  | { ok: false; status: number; body: Record<string, unknown> };

const fail = (status: number, error: string, extra: Record<string, unknown> = {}): ServiceResult => ({
  ok: false,
  status,
  body: { error, ...extra },
});

function toPage(row: Row): ServicePage {
  const { gig: _gig, seller, ...rest } = row;
  const { is_spam: _spam, ...publicSeller } = seller;
  return { ...rest, price_usd: Number(rest.price_usd), seller: publicSeller };
}

/** The listing must still be the one the page describes: live, and at its price. */
function rowIsLive(row: Row, now = Date.now()): boolean {
  return (
    row.status === "published" &&
    row.seller?.is_spam === false &&
    row.gig?.status === "active" &&
    Number(row.gig.budget_min) >= SERVICE_MIN_PRICE_USD &&
    Number(row.gig.budget_min) === Number(row.price_usd) &&
    (!row.gig.expires_at || Date.parse(row.gig.expires_at) > now)
  );
}

async function paidUserIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data } = await db().from("subscriptions").select("user_id, plan, status").in("user_id", ids);
  return new Set((data ?? []).filter(hasPaidAccess).map((s: { user_id: string }) => s.user_id));
}

export async function userHasPaidPlan(userId: string): Promise<boolean> {
  return (await paidUserIds([userId])).has(userId);
}

export async function listPublicServices(category?: string): Promise<ServicePage[]> {
  let query = db().from("service_pages").select(COLUMNS).eq("status", "published").order("published_at", { ascending: false }).limit(100);
  if (category) query = query.eq("category", category);
  const { data, error } = await query;
  if (error) {
    console.error("[services] list failed:", error);
    return [];
  }
  const live = (data as Row[]).filter((r) => rowIsLive(r));
  const paid = await paidUserIds([...new Set(live.map((r) => r.seller.id as string))]);
  return live.filter((r) => paid.has(r.seller.id)).map(toPage);
}

/** The services page a listing already backs, or null. */
export async function serviceForGig(gigId: string): Promise<{ slug: string; status: "draft" | "published" } | null> {
  const { data } = await db().from("service_pages").select("slug, status").eq("gig_id", gigId).maybeSingle();
  return data ? { slug: data.slug, status: data.status } : null;
}

/** The caller's ad, when it can be turned into a service. */
export async function offerableGig(userId: string, gigId: string): Promise<OfferableGig | null> {
  if (!/^[0-9a-f-]{36}$/i.test(gigId)) return null;
  const { data } = await db()
    .from("gigs")
    .select("id, poster_id, title, description, category, listing_type, status, budget_type, budget_min, budget_max, payment_coin, duration")
    .eq("id", gigId)
    .eq("poster_id", userId)
    .maybeSingle();
  return data && canBecomeService(data) && !(await serviceForGig(gigId)) ? data : null;
}

export async function listOwnServices(userId: string): Promise<ServicePage[]> {
  const { data } = await db().from("service_pages").select(COLUMNS).eq("user_id", userId).order("created_at", { ascending: false });
  return ((data ?? []) as Row[]).map(toPage);
}

async function loadRow(slug: string): Promise<Row | null> {
  const { data } = await db().from("service_pages").select(COLUMNS).eq("slug", slug).maybeSingle();
  return data ?? null;
}

/** A page the viewer may see: anyone's live page, or their own in any state. */
export async function getService(
  slug: string,
  viewerId: string | null
): Promise<{ service: ServicePage; live: boolean; own: boolean } | null> {
  const row = await loadRow(slug);
  if (!row) return null;
  const own = viewerId !== null && row.seller.id === viewerId;
  const live = rowIsLive(row) && (await userHasPaidPlan(row.seller.id));
  return live || own ? { service: toPage(row), live, own } : null;
}

/** Why this account can't publish, or null when it can. */
async function publishBlocker(userId: string): Promise<ServiceResult | null> {
  if (!(await userHasPaidPlan(userId))) {
    return fail(403, `Publishing a service needs Pro ($${PRO_MONTHLY_PRICE_USD}/month). Your draft is saved.`, {
      code: "pro_required",
      upgrade_url: `https://ugig.net${checkoutHref("monthly")}`,
    });
  }
  const [wallets, paypal] = await Promise.all([sellerEscrowWallets(userId), loadPaypalPayoutEmail(userId)]);
  if (!wallets.ok && !(paypal && paypalBuyNowEnabled())) {
    return fail(409, ownerNotReadyMessage(wallets.reason), { code: "payout_required" });
  }
  return null;
}

export async function saveService(
  userId: string,
  input: ServiceInput,
  options: { slug?: string; publish: boolean; fromGig?: string }
): Promise<ServiceResult> {
  const client = db();
  const { data: profile } = await client.from("profiles").select("username, is_spam").eq("id", userId).maybeSingle();
  if (!profile) return fail(404, "Profile not found");
  if (profile.is_spam) return fail(403, "This account is held for review. Contact hello@ugig.net.");

  let row: Row | null = null;
  if (options.slug) {
    row = await loadRow(options.slug);
    if (!row || row.seller.id !== userId) return fail(404, "Service not found");
  }

  let slug: string = row?.slug ?? serviceSlug(input.name, profile.username);
  const gigFields = serviceGigFields(input, slug);
  const verdict = checkGigListing({
    title: gigFields.title,
    description: [gigFields.description, ...input.faq.map((f) => f.a)].join("\n"),
    listingType: "for_hire",
    confirmHiring: false,
    paymentCoin: null,
  });
  if (!verdict.ok) {
    return { ok: false, status: verdict.status, body: listingRefusalBody(verdict) as Record<string, unknown> };
  }

  // Turning an ad into a service reuses that ad as the listing, so the seller
  // doesn't end up with two of the same thing. It changes only on publish.
  const linked = !row && options.fromGig ? await offerableGig(userId, options.fromGig) : null;
  if (!row && options.fromGig && !linked) {
    return fail(400, "That ad can't be turned into a service: it must be your own live fixed-price for-hire ad, from $99, without a services page.");
  }
  let listingId: string | null = row?.gig_id ?? linked?.id ?? null;

  const now = new Date().toISOString();
  const values = { ...input, buyer_prompt: input.buyer_prompt ?? null, updated_at: now };

  if (!row) {
    const { count } = await client.from("service_pages").select("id", { count: "exact", head: true }).eq("user_id", userId);
    if ((count ?? 0) >= MAX_SERVICES_PER_USER) {
      return fail(409, `You can have up to ${MAX_SERVICES_PER_USER} services. Delete one first.`);
    }
    let inserted = await client.from("service_pages").insert({ ...values, user_id: userId, slug, gig_id: listingId }).select("id").single();
    if (inserted.error?.code === "23505") {
      slug = `${slug.slice(0, 72)}-${crypto.randomUUID().slice(0, 6)}`;
      inserted = await client.from("service_pages").insert({ ...values, user_id: userId, slug, gig_id: listingId }).select("id").single();
    }
    if (inserted.error) {
      console.error("[services] insert failed:", inserted.error);
      return fail(500, "Failed to save the service");
    }
  }

  const staysPublished = row?.status === "published";
  if (options.publish || staysPublished) {
    const blocked = await publishBlocker(userId);
    // A new page is already stored as a draft; an existing one keeps its last good version.
    if (blocked) {
      if (row && !staysPublished) await client.from("service_pages").update(values).eq("id", row.id);
      if (!blocked.ok) blocked.body.slug = slug;
      return blocked;
    }
    const listing = {
      ...serviceGigFields(input, slug),
      status: "active",
      expires_at: new Date(Date.now() + LISTING_LIFETIME_MS).toISOString(),
    };
    if (listingId) {
      const { error } = await client.from("gigs").update(listing).eq("id", listingId).eq("poster_id", userId);
      if (error) {
        console.error("[services] listing update failed:", error);
        return fail(500, "Failed to update the service listing", { slug });
      }
    } else {
      const { data: gig, error } = await client
        .from("gigs")
        .insert({ ...listing, poster_id: userId, skills_required: [input.category], ai_tools_preferred: [] })
        .select("id")
        .single();
      if (error || !gig) {
        console.error("[services] listing insert failed:", error);
        return fail(500, "Failed to create the service listing", { slug });
      }
      listingId = gig.id;
    }
    const { error } = await client
      .from("service_pages")
      .update({ ...values, gig_id: listingId, status: "published", published_at: row?.published_at ?? now })
      .eq("slug", slug);
    if (error) {
      console.error("[services] publish failed:", error);
      return fail(500, "Failed to publish the service", { slug });
    }
  } else if (row) {
    const { error } = await client.from("service_pages").update(values).eq("id", row.id);
    if (error) return fail(500, "Failed to save the service", { slug });
  }

  return { ok: true, service: toPage(await loadRow(slug)) };
}

async function closeListing(row: Row, userId: string): Promise<boolean> {
  // A draft made from an ad leaves that ad alone.
  if (!row.gig_id || row.status !== "published") return true;
  const { error } = await db().from("gigs").update({ status: "closed" }).eq("id", row.gig_id).eq("poster_id", userId);
  if (error) console.error("[services] listing close failed:", error);
  return !error;
}

export async function unpublishService(userId: string, slug: string): Promise<ServiceResult> {
  const row = await loadRow(slug);
  if (!row || row.seller.id !== userId) return fail(404, "Service not found");
  if (!(await closeListing(row, userId))) return fail(500, "Failed to unpublish");
  const { error } = await db().from("service_pages").update({ status: "draft" }).eq("id", row.id);
  if (error) return fail(500, "Failed to unpublish");
  return { ok: true, service: { ...toPage(row), status: "draft" } };
}

/** Deletes the page. Its listing is closed, never deleted: orders point at it. */
export async function deleteService(userId: string, slug: string): Promise<boolean | null> {
  const row = await loadRow(slug);
  if (!row || row.seller.id !== userId) return null;
  if (!(await closeListing(row, userId))) return false;
  const { error } = await db().from("service_pages").delete().eq("id", row.id);
  return !error;
}
