/**
 * The part of a marketplace listing that is the thing being sold.
 *
 * `prompt_listings.prompt_text` and `mcp_listings.mcp_server_url` are what a
 * buyer pays for. The listing and detail endpoints selected `*`, so both went
 * out to every caller, signed in or not, paid listing or free. They are handed
 * out by the `download` routes, which check for a purchase; everywhere else
 * only the seller gets them back (the edit form needs them).
 */
export type PaidField = "prompt_text" | "mcp_server_url";

export function withoutPaidContent<T extends Record<string, unknown>>(
  listing: T,
  field: PaidField,
  viewerId: string | null | undefined,
): T {
  if (!listing || typeof listing !== "object") return listing;
  if (viewerId && listing.seller_id === viewerId) return listing;
  if (!(field in listing)) return listing;
  const rest = { ...listing };
  delete (rest as Record<string, unknown>)[field];
  return rest;
}

export function withoutPaidContentAll<T extends Record<string, unknown>>(
  listings: T[] | null | undefined,
  field: PaidField,
  viewerId: string | null | undefined,
): T[] {
  return (listings || []).map((l) => withoutPaidContent(l, field, viewerId));
}
