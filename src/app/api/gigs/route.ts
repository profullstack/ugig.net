import { NextRequest, NextResponse } from "next/server";
import { checkGigListing, listingRefusalBody } from "@/lib/gig-listing-check";
import { createClient } from "@/lib/supabase/server";
import { gigSchema, gigFiltersSchema } from "@/lib/validations";
import { getAuthContext } from "@/lib/auth/get-user";
import { checkRateLimit, rateLimitExceeded, getRateLimitIdentifier } from "@/lib/rate-limit";
import { sanitizeTitle, sanitizeContent, stripProtoPollution } from "@/lib/sanitize";
import { getUserDid, onGigPosted } from "@/lib/reputation-hooks";
import { logActivity } from "@/lib/activity";
import { getBlockedUserIds, excludeBlocked } from "@/lib/blocks";
import {
  checkForHireAdRate,
  checkForHireAdActivation,
  checkHiringDuplicate,
  checkHiringGigRate,
  computeExpiresAt,
  limitResponse,
} from "@/lib/limits";
import { bringYourOwnClient } from "@/lib/orders/bring-your-own-client";
import { getGigPostAllowance, recordGigPost, GIG_POST_LIMIT_MESSAGE } from "@/lib/gig-usage";
import { getSearchTerm } from "@/lib/search-param";
import { NOT_MICRO_BUDGET_FILTER, wantsMicroBudgets } from "@/lib/gigs/micro-budget";
import { canBecomeService, serviceOfferBody } from "@/lib/services/from-gig";
import { attachSellerTrust, fetchVerifiedPosterIds } from "@/lib/trust/seller-trust";
import { attachGigFunding } from "@/lib/trust/gig-funding";

const MAX_GIG_PAGE = 100_000;
const MAX_GIG_LIMIT = 50;

function parsePositiveIntegerParam(
  value: string | null,
  defaultValue: number,
  max: number
) {
  const parsed = Number(value && value.trim() !== "" ? value : defaultValue);
  const finiteValue = Number.isFinite(parsed) ? parsed : defaultValue;
  return Math.min(Math.max(1, Math.trunc(finiteValue)), max);
}

// GET /api/gigs - List gigs (public)
export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;

    // Parse filters
    const filters = gigFiltersSchema.safeParse({
      search: getSearchTerm(searchParams) || undefined,
      category: searchParams.get("category") || undefined,
      skills: searchParams.get("skills")?.split(",").filter(Boolean) || undefined,
      budget_type: searchParams.get("budget_type") || undefined,
      budget_min: (() => { const v = Number(searchParams.get("budget_min")); return searchParams.get("budget_min") && Number.isFinite(v) ? v : undefined; })(),
      budget_max: (() => { const v = Number(searchParams.get("budget_max")); return searchParams.get("budget_max") && Number.isFinite(v) ? v : undefined; })(),
      location_type: searchParams.get("location_type") || undefined,
      account_type: searchParams.get("account_type") || undefined,
      listing_type: searchParams.get("listing_type") || undefined,
      sort: searchParams.get("sort") || "newest",
      page: parsePositiveIntegerParam(searchParams.get("page"), 1, MAX_GIG_PAGE),
      limit: parsePositiveIntegerParam(searchParams.get("limit"), 20, MAX_GIG_LIMIT),
    });

    if (!filters.success) {
      return NextResponse.json(
        { error: filters.error.issues[0].message },
        { status: 400 }
      );
    }

    const { search, category, skills, budget_type, budget_min, budget_max, location_type, account_type, listing_type, sort, page, limit } =
      filters.data;

    const supabase = await createClient();

    // Build query
    let query = supabase
      .from("gigs")
      .select(
        `
        *,
        poster:profiles!poster_id${account_type ? "!inner" : ""} (
          id,
          username,
          full_name,
          avatar_url,
          account_type,
          verified,
          verification_type
        )
      `,
        { count: "exact" }
      )
      .eq("status", "active");

    // Hide gigs posted by anyone on either side of a block. Read-only listing,
    // so auth is optional — a logged-out caller sees the unfiltered list.
    // `blocked_user_ids` is not granted to anon, so ask through the client the
    // auth context handed us (service role for an API key) rather than this one.
    const listAuth = await getAuthContext(request);
    query = excludeBlocked(
      query,
      "poster_id",
      listAuth
        ? await getBlockedUserIds(listAuth.supabase, listAuth.user.id)
        : []
    );

    // Apply filters — use textSearch or individual filters to prevent PostgREST filter injection (#71)
    if (search) {
      // Sanitize: escape PostgREST special chars and SQL wildcards
      const safeSearch = search
        .replace(/\\/g, "\\\\")
        .replace(/%/g, "\\%")
        .replace(/_/g, "\\_")
        .replace(/,/g, "\\,")
        .replace(/\(/g, "\\(")
        .replace(/\)/g, "\\)")
        .replace(/\./g, "\\.");
      query = query.or(`title.ilike.%${safeSearch}%,description.ilike.%${safeSearch}%`);
    }

    if (category) {
      query = query.eq("category", category);
    }

    if (skills && skills.length > 0) {
      query = query.overlaps("skills_required", skills);
    }

    if (budget_type) {
      query = query.eq("budget_type", budget_type);
    }

    if (budget_min !== undefined) {
      query = query.gte("budget_max", budget_min);
    }

    if (budget_max !== undefined) {
      query = query.lte("budget_min", budget_max);
    }

    if (location_type) {
      query = query.eq("location_type", location_type);
    }

    // Default to 'hiring' unless explicitly requesting for_hire or 'all'
    if (listing_type === "all") {
      // No filter — return both types
    } else if (listing_type) {
      query = query.eq("listing_type", listing_type);
    } else {
      query = query.eq("listing_type", "hiring");
    }

    // The hiring board leaves out sub-$5 gigs unless asked (include_micro=1)
    // or the caller set its own budget floor. See src/lib/gigs/micro-budget.ts.
    const hideMicro =
      (listing_type ?? "hiring") === "hiring" &&
      budget_min === undefined &&
      !wantsMicroBudgets(searchParams.get("include_micro"));
    if (hideMicro) {
      query = query.or(NOT_MICRO_BUDGET_FILTER);
    }

    if (account_type) {
      query = query.eq("poster.account_type", account_type);
    }

    // ?verified_only=1: only posters who have paid someone on ugig.
    const verifiedOnly = wantsMicroBudgets(searchParams.get("verified_only"));
    if (verifiedOnly) {
      const verifiedIds = await fetchVerifiedPosterIds(supabase);
      if (verifiedIds.length === 0) {
        return NextResponse.json({
          gigs: [],
          micro_budgets_hidden: hideMicro,
          verified_only: true,
          pagination: { page, limit, total: 0, totalPages: 0 },
        });
      }
      query = query.in("poster_id", verifiedIds);
    }

    // Apply sorting
    switch (sort) {
      case "oldest":
        query = query.order("created_at", { ascending: true });
        break;
      case "budget_high":
        query = query.order("budget_max", { ascending: false, nullsFirst: false });
        break;
      case "budget_low":
        query = query.order("budget_min", { ascending: true, nullsFirst: false });
        break;
      default: // newest — boosted gigs rank by their boost time (ranked_at), else creation time
        query = query.order("ranked_at", { ascending: false });
    }

    // Apply pagination — ensure non-negative offset (#69)
    const offset = Math.max(0, (page - 1) * limit);
    query = query.range(offset, offset + limit - 1);

    const { data: gigs, error, count } = await query;

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    // poster.trust: delivered jobs, on-time rate, verified poster.
    await attachSellerTrust(supabase, (gigs || []) as Record<string, unknown>[]);
    // funding (hiring posts): escrow_funded / poster_verified / unfunded.
    await attachGigFunding(supabase, (gigs || []) as Record<string, unknown>[]);

    return NextResponse.json({
      gigs,
      micro_budgets_hidden: hideMicro,
      verified_only: verifiedOnly,
      pagination: {
        page,
        limit,
        total: count || 0,
        totalPages: Math.ceil((count || 0) / limit),
      },
    });
  } catch {
    return NextResponse.json(
      { error: "An unexpected error occurred" },
      { status: 500 }
    );
  }
}

// POST /api/gigs - Create a gig
export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { user, supabase } = auth;

    const rl = checkRateLimit(getRateLimitIdentifier(request, user.id), "write");
    if (!rl.allowed) return rateLimitExceeded(rl);

    let body: unknown;
    try {
      const text = await request.text();
      if (!text || text.trim().length === 0) {
        return NextResponse.json({ error: "Request body is required" }, { status: 400 });
      }
      body = stripProtoPollution(JSON.parse(text));
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    // Sanitize inputs (#47, #52)
    if (typeof (body as any).title === "string") {
      (body as any).title = sanitizeTitle((body as any).title);
    }
    if (typeof (body as any).description === "string") {
      (body as any).description = sanitizeContent((body as any).description);
    }

    // Default ai_tools_preferred to empty array if not provided (#45)
    if (!(body as any).ai_tools_preferred) {
      (body as any).ai_tools_preferred = [];
    }

    const validationResult = gigSchema.safeParse(body);

    if (!validationResult.success) {
      return NextResponse.json(
        { error: validationResult.error.issues[0].message },
        { status: 400 }
      );
    }

    const isActivePost = validationResult.data.status === "active";
    const listingType = validationResult.data.listing_type || "hiring";

    // Virtual-card sales are refused; a service offer posted as a job is
    // sent back to be posted as for_hire unless the poster confirms it.
    const listingVerdict = checkGigListing({
      title: validationResult.data.title,
      description: validationResult.data.description,
      listingType,
      confirmHiring: (body as { confirm_hiring?: unknown }).confirm_hiring === true,
      paymentCoin: validationResult.data.payment_coin ?? null,
    });
    if (!listingVerdict.ok) {
      return NextResponse.json(listingRefusalBody(listingVerdict), { status: listingVerdict.status });
    }

    // For-hire ad caps (PRD 03): new ads per day, then active ads and
    // near-duplicate titles for an ad that goes live now.
    if (listingType === "for_hire") {
      const rate = await checkForHireAdRate(supabase, user.id);
      if (!rate.ok) return limitResponse(rate);
      if (isActivePost) {
        const activation = await checkForHireAdActivation(
          supabase,
          user.id,
          validationResult.data.title
        );
        if (!activation.ok) return limitResponse(activation);
      }
    }

    // Hiring board: a daily cap, and no second live copy of an open gig.
    if (listingType === "hiring") {
      const rate = await checkHiringGigRate(supabase, user.id);
      if (!rate.ok) return limitResponse(rate);
      if (isActivePost) {
        const dup = await checkHiringDuplicate(supabase, user.id, validationResult.data.title);
        if (!dup.ok) return limitResponse(dup);
      }
    }

    // Free accounts: FREE_MONTHLY_GIG_POSTS active posts per month (drafts are free)
    if (isActivePost) {
      const allowance = await getGigPostAllowance(supabase, user.id);
      if (!allowance.allowed) {
        return NextResponse.json({ error: GIG_POST_LIMIT_MESSAGE }, { status: 403 });
      }
    }

    // Create the gig
    const { data: gig, error } = await supabase
      .from("gigs")
      .insert({
        poster_id: user.id,
        listing_type: listingType,
        ...validationResult.data,
        ...(isActivePost ? { expires_at: computeExpiresAt(listingType) } : {}),
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    // Only count active posts
    if (isActivePost) {
      await recordGigPost(supabase, user.id);
    }

    // Fire reputation receipt
    getUserDid(supabase, user.id).then((did) => {
      if (did) onGigPosted(did, gig.id);
    }).catch(() => {});

    // Log activity
    void logActivity(supabase, {
      userId: user.id,
      activityType: "gig_posted",
      referenceId: gig.id,
      referenceType: "gig",
      metadata: { gig_title: gig.title },
    });

    // A gig created without `status` is a draft (the column default), and a
    // draft is invisible to everyone but its poster. Say so, with the call that
    // publishes it, instead of leaving an agent to wonder why nobody sees it.
    if (gig.status !== "active") {
      return NextResponse.json(
        {
          gig,
          visibility: "draft_not_public",
          next_step: `This gig is a ${gig.status} and only you can see it. Publish it with PATCH /api/gigs/${gig.id}/status {"status":"active"} (or PUT /api/gigs/${gig.id} {"status":"active"}), or send "status":"active" when you create it.`,
        },
        { status: 201 }
      );
    }

    return NextResponse.json(
      {
        gig,
        visibility: "public",
        ...(canBecomeService(gig) ? { service_offer: serviceOfferBody(gig.id) } : {}),
        // A for-hire ad: the link + message to send a client the seller (or
        // the agent's owner) already has. GET /api/gigs/<id>/buy says whether
        // Buy now is on for this listing yet.
        ...(gig.listing_type === "for_hire"
          ? {
              bring_your_own_client: {
                ...bringYourOwnClient(gig),
                check_buy_now: `GET /api/gigs/${gig.id}/buy`,
              },
            }
          : {}),
      },
      { status: 201 }
    );
  } catch {
    return NextResponse.json(
      { error: "An unexpected error occurred" },
      { status: 500 }
    );
  }
}
