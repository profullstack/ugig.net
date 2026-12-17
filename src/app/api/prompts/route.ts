import { withoutPaidContentAll } from "@/lib/marketplace/paid-content";
import { NextRequest, NextResponse } from "next/server";
import { getBlockedUserIds, excludeBlocked } from "@/lib/blocks";
import { createClient } from "@/lib/supabase/server";
import { getAuthContext } from "@/lib/auth/get-user";
import { createServiceClient } from "@/lib/supabase/service";
import { promptListingSchema, slugify } from "@/lib/prompts/validation";
import { scanPrompt } from "@/lib/prompts/security-scan";
import { parsePaginationParam } from "@/lib/api-pagination";
import { getSearchTerm } from "@/lib/search-param";

function escapePostgrestSearch(value: string) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_")
    .replace(/,/g, "\\,")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)")
    .replace(/\./g, "\\.");
}

/**
 * GET /api/prompts - Public listing of active prompts
 */
export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url);
    const search = getSearchTerm(url.searchParams);
    const category = url.searchParams.get("category") || "";
    const tag = url.searchParams.get("tag") || "";
    const sort = url.searchParams.get("sort") || "newest";
    const page = parsePaginationParam(url.searchParams.get("page"), 1, 1, 100_000);
    const limit = 20;
    const offset = (page - 1) * limit;

    const supabase = await createClient();

    // Read-only listing, so auth is optional — a logged-out caller sees the
    // unfiltered list. `blocked_user_ids` is not granted to anon, so ask through
    // the client the auth context hands us.
    const listAuth = await getAuthContext(request);
    const blockedIds = listAuth
      ? await getBlockedUserIds(listAuth.supabase, listAuth.user.id)
      : [];

    let query = supabase
      .from("prompt_listings" as any)
      .select(
        `*, seller:profiles!seller_id (id, username, full_name, avatar_url, account_type, verified)`,
        { count: "exact" }
      )
      .eq("status", "active");

    if (search) {
      const safeSearch = escapePostgrestSearch(search);
      query = query.or(
        `title.ilike.%${safeSearch}%,description.ilike.%${safeSearch}%,tagline.ilike.%${safeSearch}%`
      );
    }

    if (category) {
      query = query.eq("category", category);
    }

    if (tag) {
      const tags = tag.split(",").map((t) => t.trim());
      query = query.overlaps("tags", tags);
    }

    switch (sort) {
      case "popular":
        query = query.order("downloads_count", { ascending: false });
        break;
      case "rating":
        query = query.order("rating_avg", { ascending: false });
        break;
      case "price_low":
        query = query.order("price_sats", { ascending: true });
        break;
      case "price_high":
        query = query.order("price_sats", { ascending: false });
        break;
      default:
        query = query.order("created_at", { ascending: false });
    }

    query = query.range(offset, offset + limit - 1);

    // Hide listings by anyone on either side of a block.
    query = excludeBlocked(query, "seller_id", blockedIds);

    const { data: listings, count, error } = await query;

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      listings: withoutPaidContentAll(listings as any, "prompt_text", listAuth?.user.id),
      total: count || 0,
      page,
      per_page: limit,
    });
  } catch {
    return NextResponse.json({ error: "An unexpected error occurred" }, { status: 500 });
  }
}

/**
 * POST /api/prompts - Create a new prompt listing (authenticated)
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const parsed = promptListingSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      );
    }

    const {
      title, tagline, description, price_sats, category, tags,
      status: requestedStatusRaw, prompt_text, model_compatibility,
      example_output, use_case,
    } = parsed.data;
    const requestedStatus = requestedStatusRaw || "active";

    // Generate unique slug
    let slug = slugify(title);
    if (!slug) slug = "prompt";

    const admin = createServiceClient();

    // Check for slug collision and append suffix
    const { data: existing } = await admin
      .from("prompt_listings" as any)
      .select("id")
      .eq("slug", slug)
      .single();

    if (existing) {
      slug = `${slug}-${Date.now().toString(36)}`;
    }

    const { data: listing, error } = await admin
      .from("prompt_listings" as any)
      .insert({
        seller_id: auth.user.id,
        slug,
        title,
        tagline: tagline || null,
        description,
        price_sats,
        category: category || null,
        tags: tags || [],
        status: requestedStatus,
        prompt_text,
        model_compatibility: model_compatibility || [],
        example_output: example_output || null,
        use_case: use_case || null,
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // Auto-scan in background (non-blocking)
    const listingId = (listing as any).id;
    if (listingId && parsed.data.prompt_text) {
      try {
        const scanResult = scanPrompt({
          promptText: parsed.data.prompt_text,
          exampleOutput: example_output || null,
          useCase: use_case || null,
          description,
        });

        await admin
          .from("prompt_security_scans" as any)
          .insert({
            listing_id: listingId,
            scanner_version: scanResult.scannerVersion,
            status: scanResult.status,
            rating: scanResult.rating,
            security_score: scanResult.securityScore,
            findings: scanResult.findings,
          });

        await admin
          .from("prompt_listings" as any)
          .update({
            scan_status: scanResult.status,
            scan_rating: scanResult.rating,
          })
          .eq("id", listingId);

        console.log(`[Prompt Auto-Scan] ${slug}: ${scanResult.status} (${scanResult.rating || "unrated"})`);
      } catch (scanErr) {
        console.error("[Prompt Auto-Scan] Scan failed for", slug, scanErr);
      }
    }

    return NextResponse.json({ listing }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "An unexpected error occurred" }, { status: 500 });
  }
}
