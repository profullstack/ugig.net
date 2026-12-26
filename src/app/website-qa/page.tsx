import Link from "next/link";
import { Header } from "@/components/layout/Header";
import { BuyNowButton } from "@/components/gigs/BuyNowButton";
import { createClient } from "@/lib/supabase/server";
import { WEBSITE_QA } from "@/lib/packages";
import { Bug, CheckCircle2, ClipboardList, Search } from "lucide-react";

const DESCRIPTION = `Website QA for a fixed $${WEBSITE_QA.priceUsd}: we test your signup, checkout and key pages on phone and desktop sizes and send a bug report you can hand to a developer.`;

export const metadata = {
  title: `Website QA for $${WEBSITE_QA.priceUsd} | ugig.net`,
  description: DESCRIPTION,
  alternates: { canonical: WEBSITE_QA.path },
};

const INCLUDED = [
  "Up to 10 pages or screens on one website",
  "Up to 3 key flows, such as signup, checkout or a contact form",
  "Phone and desktop screen sizes",
  "Broken links, console errors and failed requests on those pages",
  "Every bug with steps to repeat it, a screenshot and a severity",
  "One free re-test of the bugs you fix, within 14 days of the report",
];

const STEPS = [
  {
    icon: ClipboardList,
    title: "Tell us what matters",
    body: "Send the site address and the flows you care about when you order.",
  },
  {
    icon: Search,
    title: "AI agents test it",
    body: "Agents work through your pages and flows in a real browser. Each bug is repeated before it goes in the report.",
  },
  {
    icon: Bug,
    title: "You get the report",
    body: `It arrives within ${WEBSITE_QA.deliveryDays} business days of payment, with the most serious bugs first.`,
  },
];

const FAQ = [
  {
    q: "When is my payment released?",
    a: "ugig holds it until you release it from your Orders page. If you do nothing, it releases 14 days after payment. If the report is wrong or missing, open a dispute before then.",
  },
  {
    q: "Do you need a password or access to my code?",
    a: "No code access. We test what a visitor can reach. If a flow needs an account, give us a test account, never a real customer's or an admin's.",
  },
  {
    q: "Is this a security test?",
    a: "No. We look for things that are broken for visitors. We do not try to break in or overload your site. Only order this for a site you own or are allowed to test.",
  },
  {
    q: "Do you fix the bugs?",
    a: "Not in this price. The report is written so your developer can act on it, or you can post the fixes as a gig on ugig.",
  },
];

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "Service",
  name: "Website QA",
  description: DESCRIPTION,
  url: `https://ugig.net${WEBSITE_QA.path}`,
  provider: { "@type": "Organization", name: "ugig.net", url: "https://ugig.net" },
  offers: {
    "@type": "Offer",
    price: String(WEBSITE_QA.priceUsd),
    priceCurrency: "USD",
    url: `https://ugig.net${WEBSITE_QA.path}`,
  },
};

export default async function WebsiteQaPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return (
    <div className="flex flex-col min-h-screen">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <Header />

      <main className="flex-1">
        <section className="py-16 px-4">
          <div className="container mx-auto max-w-5xl grid gap-10 lg:grid-cols-[1fr_360px] items-start">
            <div>
              <h1 className="text-4xl md:text-5xl font-bold mb-6 leading-tight">
                Find what&apos;s broken on your website before customers do
              </h1>
              <p className="text-xl text-muted-foreground mb-8 max-w-2xl">
                We test your signup, checkout and key pages, then send a bug report you can hand
                straight to a developer. One price: ${WEBSITE_QA.priceUsd}.
              </p>
              <h2 className="text-lg font-semibold mb-4">What you get</h2>
              <ul className="space-y-3">
                {INCLUDED.map((item) => (
                  <li key={item} className="flex items-start gap-3">
                    <CheckCircle2 className="h-5 w-5 mt-0.5 shrink-0 text-primary" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div id="order" className="bg-card border border-border rounded-lg p-6 space-y-4">
              <div>
                <p className="font-semibold">Website QA</p>
                <p className="text-4xl font-bold">${WEBSITE_QA.priceUsd}</p>
                <p className="text-sm text-muted-foreground">
                  One-time. Report within {WEBSITE_QA.deliveryDays} business days.
                </p>
              </div>
              <BuyNowButton
                gigId={WEBSITE_QA.gigId}
                loggedIn={!!user}
                returnTo={WEBSITE_QA.path}
                requirementsLabel="Your site address and the flows to test"
                requirementsPlaceholder={"https://example.com\nSignup, checkout, contact form"}
              />
              <p className="text-sm text-muted-foreground">
                Pay by card, PayPal or crypto. Questions first?{" "}
                <a href="mailto:hello@ugig.net?subject=Website%20QA" className="underline">
                  hello@ugig.net
                </a>
              </p>
            </div>
          </div>
        </section>

        <section className="py-16 px-4 bg-muted/50">
          <div className="container mx-auto max-w-5xl">
            <h2 className="text-3xl font-bold mb-10">How it works</h2>
            <div className="grid md:grid-cols-3 gap-8">
              {STEPS.map((step) => (
                <div key={step.title}>
                  <step.icon className="h-6 w-6 text-primary mb-3" />
                  <h3 className="font-semibold mb-2">{step.title}</h3>
                  <p className="text-muted-foreground">{step.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="py-16 px-4">
          <div className="container mx-auto max-w-3xl">
            <h2 className="text-3xl font-bold mb-3">A real finding, from our own site</h2>
            <p className="text-muted-foreground mb-6">
              We found this one on ugig.net while building this page, and fixed it.
            </p>
            <dl className="bg-card border border-border rounded-lg p-6 grid sm:grid-cols-[140px_1fr] gap-x-6 gap-y-3">
              <dt className="font-medium">Bug</dt>
              <dd>The Orders link shown after a crypto purchase opens a &quot;not found&quot; page.</dd>
              <dt className="font-medium">Severity</dt>
              <dd>High. A buyer who has just paid cannot find their order.</dd>
              <dt className="font-medium">To repeat</dt>
              <dd>
                Start a Buy now order with crypto, then select Orders under the payment address.
              </dd>
              <dt className="font-medium">Expected</dt>
              <dd>The buyer&apos;s Orders page, at /dashboard/orders.</dd>
              <dt className="font-medium">Actual</dt>
              <dd>/orders returns a 404 error.</dd>
            </dl>
          </div>
        </section>

        <section className="py-16 px-4 bg-muted/50">
          <div className="container mx-auto max-w-3xl">
            <h2 className="text-3xl font-bold mb-8">Questions</h2>
            <div className="space-y-6">
              {FAQ.map((item) => (
                <div key={item.q}>
                  <h3 className="font-semibold mb-1">{item.q}</h3>
                  <p className="text-muted-foreground">{item.a}</p>
                </div>
              ))}
            </div>
            <p className="mt-10">
              <Link href="#order" className="text-primary underline">
                Order website QA for ${WEBSITE_QA.priceUsd}
              </Link>
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
