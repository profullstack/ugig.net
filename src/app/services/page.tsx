import Link from "next/link";
import { Header } from "@/components/layout/Header";
import { Button } from "@/components/ui/button";
import { ACCENT, days, formatServicePrice } from "@/components/services/ServiceView";
import { WEBSITE_QA } from "@/lib/packages";
import { PRO_MONTHLY_PRICE_USD } from "@/lib/plans";
import { SERVICE_MIN_PRICE_USD, type ServiceAccent } from "@/lib/services/schema";
import { listPublicServices } from "@/lib/services/store";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Services | ugig.net",
  description: "Fixed-price services with a clear scope, a delivery time and payment held until you release it.",
  alternates: { canonical: "/services" },
};

function ServiceCard(props: {
  href: string; accent: ServiceAccent; name: string; headline: string; seller: string; price: number; delivery: string;
}) {
  const a = ACCENT[props.accent] ?? ACCENT.blue;
  return (
    <Link
      href={props.href}
      className={`flex flex-col rounded-lg border border-border bg-gradient-to-b ${a.wash} to-card p-6 transition-colors hover:border-foreground/40`}
    >
      <p className={`text-sm font-semibold mb-2 break-words ${a.text}`}>{props.name}</p>
      <h2 className="text-xl font-bold leading-snug mb-6 break-words">{props.headline}</h2>
      <div className="mt-auto flex items-end justify-between gap-4">
        <p className="text-sm text-muted-foreground min-w-0 break-words">
          {props.seller}
          <br />
          {props.delivery}
        </p>
        <p className="text-2xl font-bold">{formatServicePrice(props.price)}</p>
      </div>
    </Link>
  );
}

export default async function ServicesPage() {
  const services = await listPublicServices();

  return (
    <div className="flex flex-col min-h-screen">
      <Header />
      <main className="flex-1 container mx-auto max-w-6xl px-4 py-12">
        <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between mb-10">
          <div className="max-w-2xl">
            <h1 className="text-4xl font-bold mb-3">Services</h1>
            <p className="text-lg text-muted-foreground">
              Bigger, fixed-price work with a clear scope and delivery time. Your payment is held until you release it.
            </p>
          </div>
          <div className="shrink-0">
            <Link href="/services/new">
              <Button>Sell a service</Button>
            </Link>
            <p className="text-sm text-muted-foreground mt-2">
              Pro, ${PRO_MONTHLY_PRICE_USD}/month. From ${SERVICE_MIN_PRICE_USD} a sale.
            </p>
          </div>
        </div>

        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          <ServiceCard
            href={WEBSITE_QA.path}
            accent="blue"
            name="Website QA"
            headline="Find what's broken on your website before customers do"
            seller="ugig.net"
            price={WEBSITE_QA.priceUsd}
            delivery={`${WEBSITE_QA.deliveryDays} business days`}
          />
          {services.map((s) => (
            <ServiceCard
              key={s.id}
              href={`/services/${s.slug}`}
              accent={s.accent}
              name={s.name}
              headline={s.headline}
              seller={s.seller.full_name || s.seller.username}
              price={s.price_usd}
              delivery={days(s.delivery_days)}
            />
          ))}
        </div>
      </main>
    </div>
  );
}
