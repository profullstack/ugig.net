import { redirect } from "next/navigation";
import { Header } from "@/components/layout/Header";
import { ServiceForm } from "@/components/services/ServiceForm";
import { createClient } from "@/lib/supabase/server";
import { listOwnServices, userHasPaidPlan } from "@/lib/services/store";

export const metadata = { title: "Sell a service | ugig.net", robots: { index: false } };

export default async function NewServicePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?redirect=${encodeURIComponent("/services/new")}`);
  const [isPro, mine] = await Promise.all([userHasPaidPlan(user.id), listOwnServices(user.id)]);

  return (
    <div className="flex flex-col min-h-screen">
      <Header />
      <main className="flex-1 container mx-auto max-w-3xl px-4 py-12">
        <ServiceForm isPro={isPro} mine={mine.map(({ slug, name, status }) => ({ slug, name, status }))} />
      </main>
    </div>
  );
}
