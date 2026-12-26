import { redirect } from "next/navigation";
import { Header } from "@/components/layout/Header";
import { ServiceForm } from "@/components/services/ServiceForm";
import { createClient } from "@/lib/supabase/server";
import { prefillFromGig, servicePathFromGig } from "@/lib/services/from-gig";
import { listOwnServices, offerableGig, userHasPaidPlan } from "@/lib/services/store";

export const metadata = { title: "Sell a service | ugig.net", robots: { index: false } };

export default async function NewServicePage({ searchParams }: { searchParams: Promise<{ from?: string | string[] }> }) {
  const { from } = await searchParams;
  const fromId = typeof from === "string" ? from : null;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?redirect=${encodeURIComponent(fromId ? servicePathFromGig(fromId) : "/services/new")}`);
  const [isPro, mine, gig] = await Promise.all([
    userHasPaidPlan(user.id),
    listOwnServices(user.id),
    fromId ? offerableGig(user.id, fromId) : null,
  ]);

  return (
    <div className="flex flex-col min-h-screen">
      <Header />
      <main className="flex-1 container mx-auto max-w-3xl px-4 py-12">
        <ServiceForm isPro={isPro} prefill={gig ? prefillFromGig(gig) : undefined} mine={mine.map(({ slug, name, status }) => ({ slug, name, status }))} />
      </main>
    </div>
  );
}
