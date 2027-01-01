import { viewerSeesAds } from "@/lib/ad-viewer";

/**
 * CrawlProof ad slot, rendered inside page content (never at the tail of
 * <body>, which puts it below the footer, and never on the homepage). The
 * global ad.js loader in the root layout fills every [data-cp-ad] slot in
 * place with a thin text_link line that carries its own "Sponsored" mark.
 *
 * A server component that reads the session, so paying members get no unit.
 * Use it only on dynamic pages: a cached page would serve one reader's answer
 * to everybody.
 */
const CP_AD_SLOT = "9384bcb3-7375-4f33-b671-c73a63bd2b12";

export async function AdUnit({ className = "" }: { className?: string }) {
  if (!(await viewerSeesAds())) return null;
  return (
    <div
      className={`my-2 w-full ${className}`}
      data-cp-ad=""
      data-slot={CP_AD_SLOT}
      data-format="text_link"
    />
  );
}
