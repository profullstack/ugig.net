import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PRO_MONTHLY_PRICE_USD } from "@/lib/plans";
import { servicePathFromGig } from "@/lib/services/from-gig";

/** Shown to the owner of an ad that is priced like a service. */
export function ServiceOfferCard({ gigId, service }: { gigId: string; service: { slug: string; status: string } | null }) {
  if (service) {
    return (
      <p className="rounded-lg border border-border bg-card p-3 text-sm">
        This ad has a services page{service.status === "draft" ? " (draft)" : ""}.{" "}
        <Link href={`/services/${service.slug}`} className="underline font-medium">
          View it
        </Link>
      </p>
    );
  }
  return (
    <div className="rounded-lg border border-blue-500/40 bg-blue-500/5 p-4 text-sm space-y-3">
      <p className="font-semibold">Turn this ad into a sales page</p>
      <p className="text-muted-foreground">
        Your price fits Services. You get a full page with checkout and a spot in the Services directory. We fill in what
        your ad already says.
      </p>
      <Link href={servicePathFromGig(gigId)} className="block">
        <Button className="w-full">Make a services page</Button>
      </Link>
      <p className="text-muted-foreground">Free to draft. Publishing needs Pro, ${PRO_MONTHLY_PRICE_USD}/month.</p>
    </div>
  );
}
