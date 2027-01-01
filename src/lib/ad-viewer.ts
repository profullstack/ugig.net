import { hasPaidAccess } from "@/lib/plans";
import { createClient } from "@/lib/supabase/server";

/**
 * Does the person asking for this page see ads? Signed-out visitors and free
 * accounts do; Pro and lifetime members do not. When a signed-in user's plan
 * cannot be read, the ad is left out rather than shown to somebody who paid.
 */
export async function viewerSeesAds(): Promise<boolean> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return true;
  const { data, error } = await supabase
    .from("subscriptions")
    .select("plan, status")
    .eq("user_id", user.id)
    .maybeSingle();
  return !error && !hasPaidAccess(data);
}
