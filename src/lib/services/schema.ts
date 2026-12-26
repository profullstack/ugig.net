import { z } from "zod";
import { GIG_CATEGORIES } from "@/types";
import { sanitizeContent, sanitizeTitle } from "@/lib/sanitize";

/** Services are the higher-priced tier: below this, a normal for-hire ad fits. */
export const SERVICE_MIN_PRICE_USD = 99;
export const SERVICE_MAX_PRICE_USD = 25_000;
/** Service pages one account may keep, drafts included. */
export const MAX_SERVICES_PER_USER = 10;

export const SERVICE_ACCENTS = ["blue", "green", "amber", "rose", "violet"] as const;
export type ServiceAccent = (typeof SERVICE_ACCENTS)[number];

const line = (label: string, min: number, max: number) =>
  z
    .string({ message: `${label} is required` })
    .transform((s) => sanitizeTitle(s).trim())
    .pipe(
      z
        .string()
        .min(min, `${label} must be at least ${min} characters`)
        .max(max, `${label} must be at most ${max} characters`)
    );
const text = (label: string, min: number, max: number) =>
  z
    .string({ message: `${label} is required` })
    .transform((s) => sanitizeContent(s).trim())
    .pipe(
      z
        .string()
        .min(min, `${label} must be at least ${min} characters`)
        .max(max, `${label} must be at most ${max} characters`)
    );

export const serviceSchema = z.object({
  name: line("Service name", 5, 60),
  headline: line("Headline", 20, 100),
  summary: text("Summary", 80, 400),
  category: z.enum(GIG_CATEGORIES, { message: `Category must be one of: ${GIG_CATEGORIES.join(", ")}` }),
  accent: z.enum(SERVICE_ACCENTS).default("blue"),
  price_usd: z
    .number({ message: "Price is required" })
    .min(SERVICE_MIN_PRICE_USD, `Services start at $${SERVICE_MIN_PRICE_USD}. For smaller jobs, post a for-hire ad.`)
    .max(SERVICE_MAX_PRICE_USD, `Price must be at most $${SERVICE_MAX_PRICE_USD}`)
    .transform((n) => Math.round(n * 100) / 100),
  delivery_days: z
    .number({ message: "Delivery time is required" })
    .int("Delivery time must be whole days")
    .min(1, "Delivery time must be at least 1 day")
    .max(90, "Delivery time must be at most 90 days"),
  included: z
    .array(line("Each included item", 10, 140))
    .min(3, "List at least 3 things the buyer gets")
    .max(8, "List at most 8 things the buyer gets"),
  steps: z
    .array(z.object({ title: line("Step title", 3, 60), body: text("Step description", 20, 240) }))
    .length(3, "Describe how it works in exactly 3 steps"),
  faq: z
    .array(z.object({ q: line("Question", 8, 120), a: text("Answer", 20, 500) }))
    .min(2, "Answer at least 2 buyer questions")
    .max(8, "Answer at most 8 buyer questions"),
  buyer_prompt: line("What to ask the buyer", 5, 120).nullish(),
});

export type ServiceInput = z.infer<typeof serviceSchema>;

export interface ServicePage extends Omit<ServiceInput, "buyer_prompt"> {
  id: string;
  slug: string;
  status: "draft" | "published";
  gig_id: string | null;
  buyer_prompt: string | null;
  published_at: string | null;
  updated_at: string;
  seller: {
    id: string;
    username: string;
    full_name: string | null;
    avatar_url: string | null;
    account_type: string | null;
    average_rating: number | null;
    total_reviews: number | null;
  };
}

const RESERVED_SLUGS = new Set(["new", "edit", "mine", "website-qa"]);

export function serviceSlug(name: string, username: string): string {
  const part = (s: string) =>
    s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const slug = [part(name).slice(0, 45), part(username).slice(0, 30)]
    .filter(Boolean)
    .join("-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length < 3 || RESERVED_SLUGS.has(slug) ? `service-${slug || "page"}` : slug;
}

/** The for-hire listing behind a service page: what Buy now charges for. */
export function serviceGigFields(s: ServiceInput, slug: string) {
  return {
    // A headline that already opens with the name is not said twice.
    title: (s.headline.toLowerCase().startsWith(s.name.toLowerCase()) ? s.headline : `${s.name}: ${s.headline}`)
      .slice(0, 100)
      .trim(),
    description: [
      s.summary,
      "What you get:\n" + s.included.map((i) => `- ${i}`).join("\n"),
      `Delivered within ${s.delivery_days} ${s.delivery_days === 1 ? "day" : "days"} of payment.`,
      `Full details: https://ugig.net/services/${slug}`,
    ].join("\n\n"),
    category: s.category,
    budget_type: "fixed" as const,
    budget_min: s.price_usd,
    budget_max: s.price_usd,
    duration: `${s.delivery_days} ${s.delivery_days === 1 ? "day" : "days"}`,
    payment_coin: null,
    listing_type: "for_hire" as const,
    location_type: "remote" as const,
  };
}
