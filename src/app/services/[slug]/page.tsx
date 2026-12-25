import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Header } from "@/components/layout/Header";
import { ServiceView } from "@/components/services/ServiceView";
import { createClient } from "@/lib/supabase/server";
import { getService } from "@/lib/services/store";

type Props = { params: Promise<{ slug: string }> };

const load = cache(async (slug: string) => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { user, found: await getService(slug, user?.id ?? null) };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { found } = await load((await params).slug);
  if (!found) return { title: "Service not found | ugig.net", robots: { index: false } };
  const { service, live } = found;
  return {
    title: `${service.name} | ugig.net`,
    description: service.summary.slice(0, 160),
    alternates: { canonical: `/services/${service.slug}` },
    robots: { index: live },
    openGraph: { title: service.headline, description: service.summary.slice(0, 200) },
  };
}

export default async function ServiceDetailPage({ params }: Props) {
  const { user, found } = await load((await params).slug);
  if (!found) notFound();
  const { service, live, own } = found;
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Service",
    name: service.name,
    description: service.summary,
    url: `https://ugig.net/services/${service.slug}`,
    provider: { "@type": "Person", name: service.seller.full_name || service.seller.username },
    offers: { "@type": "Offer", price: String(service.price_usd), priceCurrency: "USD" },
  };

  return (
    <div className="flex flex-col min-h-screen">
      {live && (
        <script
          type="application/ld+json"
          // Seller text: "<" is escaped so it cannot close the script tag.
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
        />
      )}
      <Header />
      {own && (
        <div className="border-b border-border bg-muted/50 px-4 py-3">
          <div className="container mx-auto max-w-5xl flex flex-wrap items-center justify-between gap-3 text-sm">
            <span>
              {live
                ? "This service is live."
                : service.status === "published"
                  ? "Only you can see this. It is hidden because your Pro plan ended, or its listing was closed or changed."
                  : "Draft. Only you can see this."}
            </span>
            <Link href={`/services/${service.slug}/edit`} className="underline font-medium">
              {live ? "Edit" : "Edit or publish"}
            </Link>
          </div>
        </div>
      )}
      <main className="flex-1">
        <ServiceView service={service} live={live} loggedIn={!!user} />
      </main>
    </div>
  );
}
