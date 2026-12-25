import { notFound, redirect } from "next/navigation";
import { Header } from "@/components/layout/Header";
import { ServiceForm } from "@/components/services/ServiceForm";
import { createClient } from "@/lib/supabase/server";
import { getService, userHasPaidPlan } from "@/lib/services/store";

export const metadata = { title: "Edit service | ugig.net", robots: { index: false } };

export default async function EditServicePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?redirect=${encodeURIComponent(`/services/${slug}/edit`)}`);
  const [found, isPro] = await Promise.all([getService(slug, user.id), userHasPaidPlan(user.id)]);
  if (!found?.own) notFound();

  return (
    <div className="flex flex-col min-h-screen">
      <Header />
      <main className="flex-1 container mx-auto max-w-3xl px-4 py-12">
        <ServiceForm isPro={isPro} service={found.service} />
      </main>
    </div>
  );
}
