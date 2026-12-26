import { isSatsCoin } from "@/lib/rates";
import { PRO_MONTHLY_PRICE_USD } from "@/lib/plans";
import { GIG_CATEGORIES } from "@/types";
import { SERVICE_MAX_PRICE_USD, SERVICE_MIN_PRICE_USD } from "./schema";

export interface OfferableGig {
  id: string;
  title: string;
  description?: string | null;
  category?: string | null;
  listing_type?: string | null;
  status?: string | null;
  budget_type?: string | null;
  budget_min?: number | null;
  budget_max?: number | null;
  payment_coin?: string | null;
  duration?: string | null;
}

/** A live fixed-price ad in the services price range, so its seller is offered a services page. */
export function canBecomeService(gig: OfferableGig): boolean {
  const price = Number(gig.budget_min ?? gig.budget_max ?? 0);
  return (
    gig.listing_type === "for_hire" &&
    gig.status === "active" &&
    gig.budget_type === "fixed" &&
    !isSatsCoin(gig.payment_coin) &&
    price >= SERVICE_MIN_PRICE_USD &&
    price <= SERVICE_MAX_PRICE_USD
  );
}

export interface ServicePrefill {
  gigId: string;
  name: string;
  headline: string;
  summary: string;
  category: string;
  price: string;
  days: string;
  included: string;
}

const clip = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  return cut
    .slice(0, cut.lastIndexOf(" ") > max / 2 ? cut.lastIndexOf(" ") : max)
    .replace(/(?:\s+(?:a|an|the|and|or|of|in|on|to|for|with|from|by|at|your))+$/i, "")
    .replace(/[\s,;:.-]+$/, "");
};
const plain = (s: string) => s.replace(/\*\*|__|`/g, "").replace(/^#+\s*/, "");
const BULLET = /^\s*(?:[-*•–]|\d+[.)])\s+/;

/** What the ad already says, laid out for the services form. Nothing is made up. */
export function prefillFromGig(gig: OfferableGig): ServicePrefill {
  const title = plain(gig.title).replace(/^\s*i\s+will\s+/i, "").trim();
  const capital = title.charAt(0).toUpperCase() + title.slice(1);
  const lines = (gig.description ?? "").split(/\r?\n/);
  const bullets = lines
    .filter((l) => BULLET.test(l))
    .map((l) => clip(plain(l.replace(BULLET, "")), 140))
    .filter((l) => l.length >= 10)
    .slice(0, 8);
  const prose = lines.filter((l) => l.trim() && !BULLET.test(l) && !/^\s*#|:\s*$/.test(l)).map(plain).join(" ");
  const time = /(\d+)\s*(hour|hr|h|day|week)/i.exec(gig.duration ?? "");
  const unit = time?.[2].toLowerCase();
  const n = time ? Number(time[1]) : 0;
  const days = !time ? 0 : unit === "week" ? n * 7 : unit === "day" ? n : Math.ceil(n / 24);
  return {
    gigId: gig.id,
    name: clip(capital.split(/\s[|–—-]\s|:\s/)[0], 60),
    headline: clip(capital, 100),
    summary: clip(prose, 400),
    category: (GIG_CATEGORIES as readonly string[]).includes(gig.category ?? "") ? gig.category! : GIG_CATEGORIES[0],
    price: String(Number(gig.budget_min ?? gig.budget_max)),
    days: days >= 1 && days <= 90 ? String(days) : "",
    included: bullets.join("\n"),
  };
}

export const servicePathFromGig = (gigId: string) => `/services/new?from=${gigId}`;

/** The same offer for API clients, sent back when an eligible ad goes live. */
export function serviceOfferBody(gigId: string) {
  return {
    message: `This ad is priced for Services: a full sales page with checkout, listed at https://ugig.net/services. Publishing needs Pro ($${PRO_MONTHLY_PRICE_USD}/month); drafts are free. Your ad becomes the service's listing.`,
    url: `https://ugig.net${servicePathFromGig(gigId)}`,
    api: `POST /api/services with "from_gig_id": "${gigId}"`,
  };
}
