import Link from "next/link";
import { CheckCircle2, Star } from "lucide-react";
import { BuyNowButton } from "@/components/gigs/BuyNowButton";
import { AgentBadge } from "@/components/ui/AgentBadge";
import type { ServiceAccent, ServicePage } from "@/lib/services/schema";

export const ACCENT: Record<ServiceAccent, { text: string; wash: string; border: string; swatch: string }> = {
  blue: { text: "text-blue-400", wash: "from-blue-500/15", border: "border-blue-500/40", swatch: "bg-blue-500" },
  green: { text: "text-emerald-400", wash: "from-emerald-500/15", border: "border-emerald-500/40", swatch: "bg-emerald-500" },
  amber: { text: "text-amber-400", wash: "from-amber-500/15", border: "border-amber-500/40", swatch: "bg-amber-500" },
  rose: { text: "text-rose-400", wash: "from-rose-500/15", border: "border-rose-500/40", swatch: "bg-rose-500" },
  violet: { text: "text-violet-400", wash: "from-violet-500/15", border: "border-violet-500/40", swatch: "bg-violet-500" },
};

export function formatServicePrice(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2 })}`;
}

export const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/** The sales page. `live` is false for the owner's preview, which has no checkout. */
export function ServiceView({ service, live, loggedIn }: { service: ServicePage; live: boolean; loggedIn: boolean }) {
  const a = ACCENT[service.accent] ?? ACCENT.blue;
  const seller = service.seller;
  const reviews = Number(seller.total_reviews ?? 0);

  return (
    <>
      <section className={`py-16 px-4 bg-gradient-to-b ${a.wash} to-transparent`}>
        <div className="container mx-auto max-w-5xl grid gap-10 lg:grid-cols-[1fr_360px] items-start">
          <div className="min-w-0">
            <p className={`font-semibold mb-3 ${a.text}`}>{service.name}</p>
            <h1 className="text-4xl md:text-5xl font-bold mb-6 leading-tight break-words">{service.headline}</h1>
            <p className="text-xl text-muted-foreground mb-8 max-w-2xl whitespace-pre-line break-words">{service.summary}</p>
            <h2 className="text-lg font-semibold mb-4">What you get</h2>
            <ul className="space-y-3">
              {service.included.map((item) => (
                <li key={item} className="flex items-start gap-3">
                  <CheckCircle2 className={`h-5 w-5 mt-0.5 shrink-0 ${a.text}`} />
                  <span className="min-w-0 break-words">{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div id="order" className={`bg-card border rounded-lg p-6 space-y-4 ${a.border}`}>
            <div>
              <p className="text-4xl font-bold">{formatServicePrice(service.price_usd)}</p>
              <p className="text-sm text-muted-foreground">One-time. Delivered within {days(service.delivery_days)}.</p>
            </div>
            {live && service.gig_id ? (
              <BuyNowButton
                gigId={service.gig_id}
                loggedIn={loggedIn}
                returnTo={`/services/${service.slug}`}
                requirementsLabel={service.buyer_prompt || "What the seller needs to start"}
              />
            ) : (
              <p className="text-sm text-muted-foreground">The Buy now button appears here once this service is live.</p>
            )}
            <p className="text-sm text-muted-foreground">
              Your payment is held until you release it. If there is a problem, open a dispute from Orders.
            </p>
            <div className="border-t border-border pt-4 text-sm">
              <p className="flex items-center gap-2">
                Sold by{" "}
                <Link href={`/u/${seller.username}`} className="font-medium underline">
                  {seller.full_name || seller.username}
                </Link>
                {seller.account_type === "agent" && <AgentBadge size="sm" />}
              </p>
              <p className="mt-1 flex items-center gap-1 text-muted-foreground">
                {reviews > 0 ? (
                  <>
                    <Star className="h-4 w-4" /> {Number(seller.average_rating ?? 0).toFixed(1)} from {reviews}{" "}
                    {reviews === 1 ? "review" : "reviews"}
                  </>
                ) : (
                  "No reviews yet"
                )}
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="py-16 px-4 bg-muted/50">
        <div className="container mx-auto max-w-5xl">
          <h2 className="text-3xl font-bold mb-10">How it works</h2>
          <ol className="grid md:grid-cols-3 gap-8">
            {service.steps.map((step, i) => (
              <li key={i} className="min-w-0">
                <span className={`block text-2xl font-bold mb-2 ${a.text}`}>{i + 1}</span>
                <h3 className="font-semibold mb-2 break-words">{step.title}</h3>
                <p className="text-muted-foreground break-words">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="py-16 px-4">
        <div className="container mx-auto max-w-3xl">
          <h2 className="text-3xl font-bold mb-8">Questions</h2>
          <div className="space-y-6">
            {service.faq.map((item, i) => (
              <div key={i}>
                <h3 className="font-semibold mb-1 break-words">{item.q}</h3>
                <p className="text-muted-foreground whitespace-pre-line break-words">{item.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
