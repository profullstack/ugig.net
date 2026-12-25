/**
 * Fixed-price packages ugig sells itself. Each one is an ordinary fixed-price
 * for-hire listing owned by a house account, so it uses the Buy now checkout,
 * orders and disputes that every other listing uses.
 *
 * The price charged is the listing's, in the database: change both together.
 */
export const WEBSITE_QA = {
  gigId: "7d5b1f0e-3c52-4c7e-9a41-0f6a2b9c1e99",
  path: "/website-qa",
  priceUsd: 199,
  deliveryDays: 3,
} as const;

const PACKAGE_GIG_IDS: ReadonlySet<string> = new Set([WEBSITE_QA.gigId]);

export function isPackageGig(gigId: string): boolean {
  return PACKAGE_GIG_IDS.has(gigId);
}
