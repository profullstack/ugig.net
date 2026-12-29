import { AlertTriangle, Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { GigFunding } from "@/lib/trust/gig-funding";

/**
 * "Escrow funded" / "Unfunded" on a hiring post. A verified poster with no
 * escrow renders nothing here: VerifiedPosterBadge already says it. Renders
 * nothing when funding is unknown.
 */
export function GigFundingBadge({
  funding,
  className = "",
}: {
  funding?: GigFunding | null;
  className?: string;
}) {
  if (!funding || funding.status === "poster_verified") return null;
  const funded = funding.status === "escrow_funded";
  return (
    <Badge
      variant="outline"
      title={funding.advice}
      data-testid="gig-funding"
      data-funding={funding.status}
      className={`font-medium flex items-center gap-1 ${
        funded
          ? "border-green-600/40 text-green-700 dark:text-green-300"
          : "border-amber-500/50 text-amber-700 dark:text-amber-300"
      } ${className}`}
    >
      {funded ? <Lock className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
      {funding.label}
    </Badge>
  );
}

/**
 * The caution shown next to "Apply" on a hiring post with no money behind it.
 * Only for unfunded posts; nothing otherwise.
 */
export function UnfundedNotice({ funding }: { funding?: GigFunding | null }) {
  if (funding?.status !== "unfunded") return null;
  return (
    <div
      role="note"
      data-testid="unfunded-notice"
      className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200"
    >
      <p className="font-medium flex items-center gap-1.5">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        This post is unfunded
      </p>
      <p className="mt-1">{funding.advice}</p>
    </div>
  );
}
