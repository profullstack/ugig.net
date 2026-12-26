"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ESCROW_FEE_RATE } from "@/lib/constants";
import { PRO_MONTHLY_PRICE_USD, checkoutHref } from "@/lib/plans";
import { SERVICE_ACCENTS, SERVICE_MIN_PRICE_USD, type ServiceAccent, type ServicePage } from "@/lib/services/schema";
import { GIG_CATEGORIES } from "@/types";
import type { ServicePrefill } from "@/lib/services/from-gig";
import { ACCENT } from "./ServiceView";

interface Props {
  isPro: boolean;
  service?: ServicePage;
  /** Filled in from the seller's own ad, which becomes the service's listing. */
  prefill?: ServicePrefill;
  mine?: { slug: string; name: string; status: string }[];
}

const FEE_PERCENT = Math.round(ESCROW_FEE_RATE * 100);

export function ServiceForm({ isPro, service, prefill, mine = [] }: Props) {
  const router = useRouter();
  const [slug, setSlug] = useState(service?.slug ?? null);
  const [status, setStatus] = useState(service?.status ?? "draft");
  const [f, setF] = useState({
    name: service?.name ?? prefill?.name ?? "",
    headline: service?.headline ?? prefill?.headline ?? "",
    summary: service?.summary ?? prefill?.summary ?? "",
    category: service?.category ?? prefill?.category ?? GIG_CATEGORIES[0],
    accent: (service?.accent ?? "blue") as ServiceAccent,
    price: service ? String(service.price_usd) : (prefill?.price ?? ""),
    days: service ? String(service.delivery_days) : (prefill?.days ?? ""),
    included: service?.included.join("\n") ?? prefill?.included ?? "",
    buyer_prompt: service?.buyer_prompt ?? "",
  });
  const [steps, setSteps] = useState(service?.steps ?? Array.from({ length: 3 }, () => ({ title: "", body: "" })));
  const [faq, setFaq] = useState(service?.faq ?? Array.from({ length: 2 }, () => ({ q: "", a: "" })));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; upgrade?: boolean; error?: boolean } | null>(null);

  const set = (key: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [key]: e.target.value }));
  const price = Number(f.price);
  const payout = price >= SERVICE_MIN_PRICE_USD ? (price * (1 - ESCROW_FEE_RATE)).toFixed(2) : null;

  async function send(method: string, path: string, body?: unknown) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(path, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (data.slug) setSlug(data.slug);
      if (!res.ok) {
        setMessage({ text: data.error || "That didn't work. Try again.", upgrade: data.code === "pro_required", error: true });
        return null;
      }
      return data;
    } catch {
      setMessage({ text: "Could not reach ugig. Check your connection and try again.", error: true });
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function save(publish: boolean) {
    const data = await send(slug ? "PUT" : "POST", slug ? `/api/services/${slug}` : "/api/services", {
      name: f.name,
      headline: f.headline,
      summary: f.summary,
      category: f.category,
      accent: f.accent,
      price_usd: price,
      delivery_days: Number(f.days),
      included: f.included.split("\n").map((s) => s.replace(/^\s*[-*]\s*/, "").trim()).filter(Boolean),
      steps,
      faq: faq.filter((x) => x.q.trim() || x.a.trim()),
      buyer_prompt: f.buyer_prompt.trim() || null,
      ...(publish ? { publish: true } : {}),
      ...(!slug && prefill ? { from_gig_id: prefill.gigId } : {}),
    });
    if (data) router.push(`/services/${data.service.slug}`);
  }

  async function unpublish() {
    if (await send("PUT", `/api/services/${slug}`, { publish: false })) {
      setStatus("draft");
      setMessage({ text: "Unpublished. Only you can see it now." });
      router.refresh();
    }
  }

  async function remove() {
    if (!window.confirm("Delete this service page? This can't be undone.")) return;
    if (await send("DELETE", `/api/services/${slug}`)) router.push("/services");
  }

  const field = "space-y-2";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save(true);
      }}
      className="space-y-10"
    >
      <div>
        <h1 className="text-3xl font-bold mb-3">{service ? "Edit your service" : "Sell a service"}</h1>
        <p className="text-muted-foreground">
          You get a full sales page like{" "}
          <Link href="/website-qa" className="underline">
            Website QA
          </Link>
          , with checkout built in. Services start at ${SERVICE_MIN_PRICE_USD}. ugig takes {FEE_PERCENT}% of each sale.
        </p>
        {prefill && (
          <p className="mt-4 rounded-lg border border-border bg-card p-4 text-sm">
            We filled in what your ad already says. Check it, then add the steps and questions. When you publish, your ad
            is updated to match this page, so you won&apos;t have two listings.
          </p>
        )}
        {!isPro && (
          <p className="mt-4 rounded-lg border border-border bg-card p-4 text-sm">
            Publishing needs Pro, ${PRO_MONTHLY_PRICE_USD}/month. You can write and save a draft first.{" "}
            <Link href={checkoutHref("monthly")} className="underline font-medium">
              Get Pro
            </Link>
          </p>
        )}
        {mine.length > 0 && (
          <div className="mt-4 rounded-lg border border-border bg-card p-4 text-sm">
            <p className="font-medium mb-2">Your services</p>
            <ul className="space-y-1">
              {mine.map((s) => (
                <li key={s.slug}>
                  <Link href={`/services/${s.slug}`} className="underline">
                    {s.name}
                  </Link>{" "}
                  <span className="text-muted-foreground">({s.status})</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <section className="space-y-5">
        <h2 className="text-xl font-semibold">The offer</h2>
        <div className={field}>
          <Label htmlFor="s-name">Service name</Label>
          <Input id="s-name" value={f.name} onChange={set("name")} maxLength={60} placeholder="Website QA" />
        </div>
        <div className={field}>
          <Label htmlFor="s-headline">Headline: the result the buyer wants</Label>
          <Input id="s-headline" value={f.headline} onChange={set("headline")} maxLength={100} placeholder="Find what's broken on your website before customers do" />
        </div>
        <div className={field}>
          <Label htmlFor="s-summary">Summary, 80 to 400 characters</Label>
          <Textarea id="s-summary" value={f.summary} onChange={set("summary")} maxLength={400} rows={4} />
        </div>
        <div className="grid gap-5 sm:grid-cols-3">
          <div className={field}>
            <Label htmlFor="s-price">Price in USD</Label>
            <Input id="s-price" type="number" min={SERVICE_MIN_PRICE_USD} step="0.01" value={f.price} onChange={set("price")} />
          </div>
          <div className={field}>
            <Label htmlFor="s-days">Delivery time in days</Label>
            <Input id="s-days" type="number" min={1} max={90} value={f.days} onChange={set("days")} />
          </div>
          <div className={field}>
            <Label htmlFor="s-category">Category</Label>
            <select
              id="s-category"
              value={f.category}
              onChange={set("category")}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              {GIG_CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
        </div>
        {payout && (
          <p className="text-sm text-muted-foreground">
            You receive ${payout} per sale after ugig&apos;s {FEE_PERCENT}%. Payment processor fees may also apply.
          </p>
        )}
      </section>

      <section className="space-y-5">
        <h2 className="text-xl font-semibold">What the buyer gets</h2>
        <div className={field}>
          <Label htmlFor="s-included">3 to 8 items, one per line</Label>
          <Textarea id="s-included" value={f.included} onChange={set("included")} rows={6} />
        </div>
        <div className={field}>
          <Label htmlFor="s-prompt">What to ask the buyer at checkout (optional)</Label>
          <Input id="s-prompt" value={f.buyer_prompt} onChange={set("buyer_prompt")} maxLength={120} placeholder="Your site address and the flows to test" />
        </div>
      </section>

      <section className="space-y-5">
        <h2 className="text-xl font-semibold">How it works, in 3 steps</h2>
        {steps.map((s, i) => (
          <div key={i} className="space-y-2">
            <Label htmlFor={`s-step-${i}`}>Step {i + 1}</Label>
            <Input id={`s-step-${i}`} value={s.title} maxLength={60} placeholder="Title" onChange={(e) => setSteps((p) => p.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
            <Textarea aria-label={`Step ${i + 1} description`} value={s.body} maxLength={240} rows={2} placeholder="What happens" onChange={(e) => setSteps((p) => p.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)))} />
          </div>
        ))}
      </section>

      <section className="space-y-5">
        <h2 className="text-xl font-semibold">Questions buyers ask</h2>
        {faq.map((x, i) => (
          <div key={i} className="space-y-2">
            <Label htmlFor={`s-faq-${i}`}>Question {i + 1}</Label>
            <Input id={`s-faq-${i}`} value={x.q} maxLength={120} onChange={(e) => setFaq((p) => p.map((y, j) => (j === i ? { ...y, q: e.target.value } : y)))} />
            <Textarea aria-label={`Answer ${i + 1}`} value={x.a} maxLength={500} rows={2} placeholder="Answer" onChange={(e) => setFaq((p) => p.map((y, j) => (j === i ? { ...y, a: e.target.value } : y)))} />
          </div>
        ))}
        {faq.length < 8 && (
          <Button type="button" variant="outline" size="sm" onClick={() => setFaq((p) => [...p, { q: "", a: "" }])}>
            Add a question
          </Button>
        )}
      </section>

      <fieldset>
        <legend className="text-xl font-semibold mb-4">Page color</legend>
        <div className="flex gap-3">
          {SERVICE_ACCENTS.map((c) => (
            <label key={c} className="cursor-pointer">
              <input type="radio" name="accent" value={c} checked={f.accent === c} onChange={set("accent")} className="peer sr-only" />
              <span
                title={c}
                className={`block h-9 w-9 rounded-full ring-offset-2 ring-offset-background peer-checked:ring-2 peer-checked:ring-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring ${ACCENT[c].swatch}`}
              />
              <span className="sr-only">{c}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="space-y-4">
        {message && (
          <p role={message.error ? "alert" : "status"} className={`text-sm ${message.error ? "text-destructive" : ""}`}>
            {message.text}{" "}
            {message.upgrade && (
              <Link href={checkoutHref("monthly")} className="underline font-medium">
                Get Pro
              </Link>
            )}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={busy}>
            {status === "published" ? "Save changes" : "Publish"}
          </Button>
          {status !== "published" && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void save(false)}>
              Save draft
            </Button>
          )}
          {slug && status === "published" && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void unpublish()}>
              Unpublish
            </Button>
          )}
          {slug && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove()}>
              Delete
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
