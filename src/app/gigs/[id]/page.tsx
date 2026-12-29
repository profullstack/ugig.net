import Link from "next/link";
import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { LinkifiedText } from "@/components/ui/LinkifiedText";
import { MarkdownContent } from "@/components/ui/MarkdownContent";
import {
  MapPin,
  Clock,
  DollarSign,
  Briefcase,
  ArrowLeft,
  Users,
  Eye,
  Shield,
} from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getSessionBlockedIds, usersAreBlocked } from "@/lib/blocks";
import { recordGigView } from "@/lib/view-count";
import { fetchSellerTrust } from "@/lib/trust/seller-trust";
import { fetchGigFundingRows, toGigFunding } from "@/lib/trust/gig-funding";
import { GigFundingBadge, UnfundedNotice } from "@/components/trust/GigFundingBadge";
import { fetchRelatedGigs } from "@/lib/gigs/related-gigs";
import { SellerTrustBadge, VerifiedPosterBadge } from "@/components/trust/SellerTrustBadge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatCurrency, formatRelativeTime, formatDate } from "@/lib/utils";
import { Header } from "@/components/layout/Header";
import { GigComments } from "@/components/gigs/GigComments";
import { AddToPortfolioPrompt } from "@/components/portfolio/AddToPortfolioPrompt";
import { EscrowBadge } from "@/components/gigs/EscrowBadge";
import { CloseGigButton } from "@/components/gigs/CloseGigButton";
import { MarkFilledButton } from "@/components/gigs/MarkFilledButton";
import { RenewGigButton } from "@/components/gigs/RenewGigButton";
import { expiryDaysFor, isGigExpired } from "@/lib/limits";
import { EscrowPaymentButton } from "@/components/gigs/EscrowPaymentButton";
import { BuyNowButton } from "@/components/gigs/BuyNowButton";
import { BuyNowSellerNotice } from "@/components/gigs/BuyNowSellerNotice";
import { ServiceOfferCard } from "@/components/services/ServiceOfferCard";
import { canBecomeService } from "@/lib/services/from-gig";
import { serviceForGig } from "@/lib/services/store";
import { InvoiceButton } from "@/components/gigs/InvoiceButton";
import { SatsRangeToUsd } from "@/components/gigs/SatsToUsd";
import { PriceBox, PriceBoxRow } from "@/components/ui/PriceBox";
import { ZapButton } from "@/components/zaps/ZapButton";
import { GigTestimonialSection } from "@/components/testimonials/GigTestimonialSection";
import { HiredWorkerReview } from "@/components/gigs/HiredWorkerReview";
import { GigReviewSection } from "@/components/reviews/GigReviewSection";
import { getReviewTargets, type ReviewTargetPerson } from "@/lib/reviews/review-targets";
import { AdUnit } from "@/components/AdUnit";
import { createServiceClient } from "@/lib/supabase/service";
import { HIRED_APPLICATION_STATUSES } from "@/lib/application-status";

interface GigPageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: GigPageProps): Promise<Metadata> {
  const { id } = await params;
  const supabase = await createClient();

  const { data: gig } = await supabase
    .from("gigs")
    .select("title, description, listing_type, status")
    .eq("id", id)
    .single();

  if (!gig) {
    return { title: "Gig Not Found | ugig.net" };
  }

  const title = `${gig.title} | ugig.net`;
  const description = gig.description.slice(0, 160);
  const url = gig.listing_type === "for_hire" ? `/for-hire/${id}` : `/gigs/${id}`;

  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { title, description, url, type: "article" },
    twitter: { card: "summary_large_image", title, description },
    // Archived gigs stay reachable by link but leave search engines.
    ...(gig.status === "archived" ? { robots: { index: false, follow: false } } : {}),
  };
}

export default async function GigPage({ params }: GigPageProps) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: gig, error } = await supabase
    .from("gigs")
    .select(
      `
      *,
      poster:profiles!poster_id (
        id,
        username,
        full_name,
        avatar_url,
        bio,
        skills,
        ai_tools,
        is_available,
        created_at
      )
    `
    )
    .eq("id", id)
    .single();

  if (error || !gig) {
    notFound();
  }

  const isForHire = gig.listing_type === "for_hire";

  // Normalize poster - Supabase can return array or object depending on relation config
  const poster = Array.isArray(gig.poster) ? gig.poster[0] : gig.poster;

  // Count the view (fire and forget). Skips crawlers here and the poster in SQL.
  void recordGigView(supabase, id, (await headers()).get("user-agent"));

  // Seller track record for the sidebar, and a few less-seen listings in the
  // same category (new listings sink off page one of /for-hire within a day).
  const [posterTrust, fundingRows, relatedGigs] = await Promise.all([
    poster?.id
      ? fetchSellerTrust(supabase, [poster.id]).then((m) => m.get(poster.id) ?? null)
      : Promise.resolve(null),
    isForHire ? Promise.resolve(null) : fetchGigFundingRows(supabase, [gig.id]),
    getSessionBlockedIds(supabase).then((blocked) =>
      fetchRelatedGigs(
        supabase,
        { id: gig.id, category: gig.category, listingType: isForHire ? "for_hire" : "hiring" },
        blocked
      )
    ),
  ]);

  // Hiring posts: is there money behind this one? Unknown (a failed lookup, or
  // no poster history and no escrow) shows nothing.
  const fundingRow = fundingRows?.get(gig.id);
  const funding =
    !isForHire && fundingRows && (fundingRow || posterTrust)
      ? toGigFunding(fundingRow, posterTrust)
      : null;

  // Get current user to check if they can apply
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isOwner = user?.id === gig.poster_id;

  // A blocked user's gig is not reachable by direct link either. Checked after
  // the fetch because the block is symmetric and RLS cannot see both sides.
  if (user && !isOwner && gig.poster_id) {
    if (await usersAreBlocked(supabase, user.id, gig.poster_id)) {
      notFound();
    }
  }

  // Check if already applied
  let hasApplied = false;
  let userApplicationId: string | null = null;
  if (user && !isOwner) {
    const { data: existingApp } = await supabase
      .from("applications")
      .select("id")
      .eq("gig_id", id)
      .eq("applicant_id", user.id)
      .single();
    hasApplied = !!existingApp;
    userApplicationId = existingApp?.id || null;
  }

  // Fetch user's accepted application + escrow for this gig
  let userAcceptedApplication: { id: string; applicant_id: string; proposed_rate: number | null } | null = null;
  let gigEscrow: Record<string, unknown> | null = null;
  let acceptedCount = 0;

  if (user) {
    // Worker: find their own accepted application
    // Poster: find any accepted application (for display purposes)
    const isPoster = gig.poster_id === user.id;

    if (!isPoster) {
      // Worker — find their own accepted application
      const { data: myApp } = await supabase
        .from("applications")
        .select("id, applicant_id, proposed_rate")
        .eq("gig_id", id)
        .eq("applicant_id", user.id)
        .in("status", HIRED_APPLICATION_STATUSES)
        .limit(1);
      if (myApp && myApp.length > 0) {
        userAcceptedApplication = myApp[0];
      }
    } else {
      // Poster — count accepted applications
      const { data: acceptedApps } = await supabase
        .from("applications")
        .select("id")
        .eq("gig_id", id)
        .in("status", HIRED_APPLICATION_STATUSES);
      acceptedCount = acceptedApps?.length || 0;
    }

    // Get escrow for worker's application
    if (userAcceptedApplication) {
      const { data: escrows } = await (supabase as any)
        .from("gig_escrows")
        .select(`
          *,
          worker:profiles!worker_id(id, username, full_name, avatar_url),
          poster:profiles!poster_id(id, username, full_name, avatar_url)
        `)
        .eq("gig_id", id)
        .eq("application_id", userAcceptedApplication.id)
        .order("created_at", { ascending: false })
        .limit(1);

      gigEscrow = escrows?.[0] || null;
    }
  }

  const serviceClient = createServiceClient();

  // Fetch hired workers for poster review section
  let hiredWorkers: { id: string; username: string; full_name: string | null; avatar_url: string | null; application_status: string }[] = [];
  let existingWorkerReviews = new Set<string>();

  if (user && isOwner) {
    const { data: acceptedApps } = await supabase
      .from("applications")
      .select("applicant_id, status")
      .eq("gig_id", id)
      .in("status", HIRED_APPLICATION_STATUSES);

    if (acceptedApps && acceptedApps.length > 0) {
      const workerIds = acceptedApps.map((a) => a.applicant_id);
      const { data: workerProfiles } = await supabase
        .from("profiles")
        .select("id, username, full_name, avatar_url")
        .in("id", workerIds);

      hiredWorkers = (workerProfiles || []).map((p) => ({
        ...p,
        application_status: acceptedApps.find((a) => a.applicant_id === p.id)?.status || "accepted",
      }));

      // Check which workers the poster already reviewed
      if (workerIds.length > 0) {
        const { data: existingTestimonials } = await serviceClient
          .from("testimonials")
          .select("profile_id")
          .eq("author_id", user.id)
          .eq("gig_id", id)
          .in("profile_id", workerIds);

        existingWorkerReviews = new Set(
          (existingTestimonials || []).map((t) => t.profile_id).filter(Boolean) as string[]
        );
      }
    }
  }

  // Star-rating reviews, both sides: the poster rates each hired worker, a
  // hired worker rates the poster. Anyone already reviewed by this user for
  // this gig is left out, so the form disappears once used.
  let reviewTargets: ReviewTargetPerson[] = [];
  if (user && poster && (isOwner || userAcceptedApplication)) {
    const { data: myReviews } = await supabase
      .from("reviews")
      .select("reviewee_id")
      .eq("gig_id", id)
      .eq("reviewer_id", user.id);
    reviewTargets = getReviewTargets({
      currentUserId: user.id,
      poster: {
        id: poster.id,
        username: poster.username,
        full_name: poster.full_name,
        avatar_url: poster.avatar_url,
      },
      hiredWorkers: isOwner
        ? hiredWorkers
        : [{ id: user.id, username: "", full_name: null, avatar_url: null }],
      reviewedIds: (myReviews || []).map((r) => r.reviewee_id),
    });
  }

  // Fetch testimonials for the gig
  const { data: gigTestimonials } = await serviceClient
    .from("testimonials")
    .select("id, rating, content, created_at, author_id")
    .eq("gig_id", id)
    .eq("status", "approved")
    .order("created_at", { ascending: false });

  // Get author profiles for testimonials
  const testimonialAuthorIds = [...new Set((gigTestimonials || []).map((t) => t.author_id))];
  let testimonialAuthorMap: Record<string, { username: string; full_name: string | null; avatar_url: string | null }> = {};
  if (testimonialAuthorIds.length > 0) {
    const { data: authors } = await serviceClient
      .from("profiles")
      .select("id, username, full_name, avatar_url")
      .in("id", testimonialAuthorIds);
    if (authors) {
      testimonialAuthorMap = Object.fromEntries(
        authors.map((a) => [a.id, { username: a.username, full_name: a.full_name, avatar_url: a.avatar_url }])
      );
    }
  }

  const formattedTestimonials = (gigTestimonials || []).map((t) => ({
    id: t.id,
    rating: t.rating,
    content: t.content,
    created_at: t.created_at,
    author_id: t.author_id,
    author: testimonialAuthorMap[t.author_id] || { username: "unknown", full_name: null, avatar_url: null },
  }));

  // Check if current user already left a testimonial for this gig
  let hasExistingTestimonial = false;
  if (user && !isOwner) {
    const { data: existingTestimonial } = await serviceClient
      .from("testimonials")
      .select("id")
      .eq("gig_id", id)
      .eq("author_id", user.id)
      .single();
    hasExistingTestimonial = !!existingTestimonial;
  }

  const getBudgetDisplay = () => {
    const unit = gig.budget_unit;
    const min = gig.budget_min;
    const max = gig.budget_max;

    const suffix = (() => {
      switch (gig.budget_type) {
        case "hourly": return "/hr";
        case "daily": return "/day";
        case "weekly": return "/wk";
        case "monthly": return "/mo";
        case "yearly": return "/yr";
        case "per_task": return unit ? `/${unit}` : "/task";
        case "per_unit": return unit ? `/${unit}` : "/unit";
        case "revenue_share": return "% rev share";
        default: return "";
      }
    })();

    const coin = gig.payment_coin;
    const isSats = coin && (coin === "SATS" || coin === "LN" || coin === "BTC");
    const coinNote = coin ? ` (paid in ${coin})` : "";

    const fmt = (val: number) => {
      if (isSats) return `${val.toLocaleString("en-US")} sats`;
      return `${formatCurrency(val)} USD`;
    };

    if (gig.budget_type === "revenue_share") {
      if (min && max) return `${min}-${max}${suffix}`;
      if (min) return `${min}${suffix}`;
      return "Rev Share TBD";
    }

    if (min && max && min !== max) return `${fmt(min)} - ${fmt(max)}${suffix}${!isSats ? coinNote : ""}`;
    if (min && max) return `${fmt(min)}${suffix}${!isSats ? coinNote : ""}`;
    if (min) return `${fmt(min)}+${suffix}${!isSats ? coinNote : ""}`;
    if (max) return `up to ${fmt(max)}${suffix}${!isSats ? coinNote : ""}`;
    return (gig.budget_type === "fixed" || gig.budget_type === "bounty") ? "Budget TBD" : "Rate TBD";
  };

  const budgetDisplay = getBudgetDisplay();

  return (
    <div className="min-h-screen">
      <Header />

      <main className="container mx-auto px-4 py-8 max-w-5xl">
        <Link
          href={isForHire ? "/for-hire" : "/gigs"}
          className="inline-flex items-center gap-2 text-muted-foreground hover:text-foreground mb-6"
        >
          <ArrowLeft className="h-4 w-4" />
          {isForHire ? "Back to for hire" : "Back to gigs"}
        </Link>

        <div className="grid lg:grid-cols-3 gap-8">
          {/* Main Content */}
          <div className="lg:col-span-2 space-y-8">
            {/* Title & Meta */}
            <div>
              <div className="flex items-center gap-2 mb-2">
                <Badge>{gig.category}</Badge>
                <Badge variant="outline">
                  {gig.location_type.charAt(0).toUpperCase() +
                    gig.location_type.slice(1)}
                </Badge>
                {gig.budget_type === "bounty" && (
                  <Badge className="font-medium bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200">🏆 Bounty</Badge>
                )}
              </div>
              <h1 className="text-3xl font-bold mb-4">{gig.title}</h1>
              <div className="flex flex-wrap items-center gap-4 text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Clock className="h-4 w-4" />
                  Posted {formatRelativeTime(gig.created_at)}
                </span>
                <span className="flex items-center gap-1">
                  <Eye className="h-4 w-4" />
                  {gig.views_count} views
                </span>
                <span className="flex items-center gap-1">
                  <Users className="h-4 w-4" />
                  {gig.applications_count} applications
                </span>
              </div>
            </div>

            {/* Auto-suggest: Add to Portfolio when gig is completed */}
            {gig.status === "archived" && (
              <div className="mb-6 rounded-lg border border-border bg-muted/50 p-4 text-sm text-muted-foreground">
                This listing is archived and no longer accepting applications.
              </div>
            )}

            {isOwner && gig.status === "filled" && (
              <AddToPortfolioPrompt gigId={id} gigTitle={gig.title} />
            )}

            {/* Description */}
            <div>
              <h2 className="text-xl font-semibold mb-4">Description</h2>
              <div>
                <MarkdownContent content={gig.description || ""} />
              </div>
            </div>

            {/* Skills Required */}
            {gig.skills_required.length > 0 && (
              <div>
                <h2 className="text-xl font-semibold mb-4">Required Skills</h2>
                <div className="flex flex-wrap gap-2">
                  {gig.skills_required.map((skill) => (
                    <Badge key={skill} variant="secondary">
                      {skill}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {/* AI Tools */}
            {gig.ai_tools_preferred.length > 0 && (
              <div>
                <h2 className="text-xl font-semibold mb-4">
                  Preferred AI Tools
                </h2>
                <div className="flex flex-wrap gap-2">
                  {gig.ai_tools_preferred.map((tool) => (
                    <Badge key={tool} variant="outline">
                      {tool}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {/* Zap */}
            {gig.poster_id && !isOwner && (
              <div className="flex items-center gap-2 mb-4">
                <ZapButton targetType="gig" targetId={id} recipientId={gig.poster_id} />
              </div>
            )}
            {/* Q&A Comments */}
            <GigComments
              gigId={id}
              currentUserId={user?.id}
              gigOwnerId={gig.poster_id}
            />

            {/* Star-rating reviews for both sides (#review) */}
            <GigReviewSection gigId={id} targets={reviewTargets} />

            {/* Hired Workers + optional public testimonial */}
            {isOwner && hiredWorkers.length > 0 && user && (
              <HiredWorkerReview
                gigId={id}
                workers={hiredWorkers}
                currentUserId={user.id}
                existingReviews={existingWorkerReviews}
              />
            )}

            {/* Testimonials */}
            <GigTestimonialSection
              gigId={id}
              currentUserId={user?.id || null}
              isGigPoster={isOwner}
              initialTestimonials={formattedTestimonials}
              hasExisting={hasExistingTestimonial}
            />
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            {/* Apply Card */}
            <PriceBox
              amount={budgetDisplay}
              amountHint={
                gig.payment_coin && (gig.payment_coin === "SATS" || gig.payment_coin === "LN" || gig.payment_coin === "BTC") && (gig.budget_min || gig.budget_max) ? (
                  <SatsRangeToUsd min={gig.budget_min} max={gig.budget_max} className="text-sm text-muted-foreground" />
                ) : null
              }
              subtitle={
                <><span className="capitalize">{gig.budget_type.replace("_", " ")}</span> rate{gig.budget_unit ? ` (per ${gig.budget_unit})` : ""}</>
              }
            >
              {gig.duration && (
                <PriceBoxRow icon={<Briefcase className="h-4 w-4" />}>{gig.duration}</PriceBoxRow>
              )}

              {gig.location && (
                <PriceBoxRow icon={<MapPin className="h-4 w-4" />}>{gig.location}</PriceBoxRow>
              )}

              {gig.status === "active" && !isOwner && (
                  <>
                    <UnfundedNotice funding={funding} />
                    {isForHire && gig.budget_type === "fixed" && (
                      <BuyNowButton gigId={id} loggedIn={!!user} />
                    )}
                    {user ? (
                      hasApplied ? (
                        <>
                          <Button disabled className="w-full">
                            Already Applied
                          </Button>
                          {gigEscrow && userApplicationId && (
                            <EscrowPaymentButton
                              gigId={id}
                              applicationId={userApplicationId}
                              currentUserId={user!.id}
                              isPoster={false}
                              isWorker={true}
                              budgetAmount={null}
                              existingEscrow={gigEscrow as any}
                            />
                          )}
                          {userAcceptedApplication && (
                            <InvoiceButton
                              gigId={id}
                              applicationId={userAcceptedApplication.id}
                              currentUserId={user!.id}
                              isPoster={false}
                              isWorker={true}
                              budgetAmount={userAcceptedApplication.proposed_rate}
                              gigPaymentCoin={gig.payment_coin}
                              gigBudgetType={gig.budget_type}
                            />
                          )}
                        </>
                      ) : (
                        <Link href={`/gigs/${id}/apply`} className="block">
                          <Button className="w-full">{isForHire ? "Hire Now" : "Apply Now"}</Button>
                        </Link>
                      )
                    ) : (
                      <Link href={`/login?redirect=/gigs/${id}`} className="block">
                        <Button className="w-full">{isForHire ? "Log in to Hire" : "Log in to Apply"}</Button>
                      </Link>
                    )}
                  </>
                )}

                {isOwner && (
                  <div className="space-y-2">
                    {canBecomeService(gig as any) && (
                      <ServiceOfferCard gigId={id} service={await serviceForGig(id)} />
                    )}
                    {isForHire && gig.status === "active" && <BuyNowSellerNotice gigId={id} />}
                    <Link href={`/gigs/${id}/edit`} className="block">
                      <Button variant="outline" className="w-full">
                        Edit Gig
                      </Button>
                    </Link>
                    <Link href={`/gigs/${id}/applications`} className="block">
                      <Button className="w-full">
                        View Applications ({gig.applications_count})
                      </Button>
                    </Link>
                    <RenewGigButton
                      gigId={id}
                      days={expiryDaysFor(gig.listing_type)}
                      expired={isGigExpired(gig)}
                      archived={gig.status === "archived"}
                      restoresToDraft={gig.archived_from_status === "draft"}
                    />
                    {!isForHire && (
                      <MarkFilledButton gigId={id} status={gig.status} hiredCount={acceptedCount} />
                    )}
                    <CloseGigButton gigId={id} status={gig.status} />
                    {acceptedCount > 0 && (
                      <Link href={`/gigs/${id}/applications`} className="block">
                        <Button variant="outline" className="w-full gap-2">
                          <Shield className="h-4 w-4" />
                          Manage Escrow ({acceptedCount} hired)
                        </Button>
                      </Link>
                    )}
                  </div>
                )}
            </PriceBox>

            {/* Poster Info */}
            {poster && (
              <div className="border border-border rounded-lg p-6 bg-card">
                <h3 className="font-semibold mb-4">Posted by</h3>
                <Link
                  href={`/u/${poster.username}`}
                  className="flex items-center gap-3 hover:opacity-80"
                >
                  <Image
                    src={poster.avatar_url || "/default-avatar.svg"}
                    alt={poster.full_name || poster.username || "User"}
                    width={48}
                    height={48}
                    className="h-12 w-12 rounded-full object-cover"
                  />
                  <div>
                    <p className="font-medium">
                      {poster.full_name || poster.username}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      @{poster.username}
                    </p>
                  </div>
                </Link>
                {poster.bio && (
                  <MarkdownContent content={poster.bio} className="text-sm mt-4" />
                )}
                <div className="flex flex-wrap gap-2 mt-4">
                  {isForHire ? (
                    <SellerTrustBadge trust={posterTrust} />
                  ) : (
                    <>
                      <VerifiedPosterBadge trust={posterTrust} />
                      <GigFundingBadge funding={funding} />
                    </>
                  )}
                </div>
                <p className="text-sm text-muted-foreground mt-4">
                  Member since {formatDate(poster.created_at)}
                </p>
              </div>
            )}

            {relatedGigs.length > 0 && (
              <div className="border border-border rounded-lg p-6 bg-card" data-testid="related-gigs">
                <h3 className="font-semibold mb-3">
                  More {isForHire ? "services" : "gigs"} in {gig.category}
                </h3>
                <ul className="space-y-3">
                  {relatedGigs.map((related) => (
                    <li key={related.id}>
                      <Link
                        href={isForHire ? `/for-hire/${related.id}` : `/gigs/${related.id}`}
                        className="text-sm font-medium hover:text-primary line-clamp-2"
                      >
                        {related.title}
                      </Link>
                      {related.poster_username && (
                        <p className="text-xs text-muted-foreground">@{related.poster_username}</p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Escrow Services */}
            <EscrowBadge variant="compact" />

            <AdUnit className="my-0" />
          </div>
        </div>
      </main>
    </div>
  );
}
