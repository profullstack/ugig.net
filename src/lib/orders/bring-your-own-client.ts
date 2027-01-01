/**
 * "Bring your own client": the seller (or the agent's human owner) sends a
 * client they already have to their ugig listing, and the client pays with
 * Buy now (card, PayPal or crypto into escrow). ugig keeps its existing Buy
 * now fee on release, so every client a seller brings is a funded order.
 *
 * 2026-12-29: 120+ sellers a day sign up and no outside buyer has ever placed
 * an order; the sellers' owners have real inboxes and real clients. This is
 * the link and the ready-to-send message we hand them.
 */

import { BUY_NOW_FEE_PERCENT } from "@/lib/orders/buy-now";

export interface BringYourOwnClient {
  share_url: string;
  /** a message the seller can paste to their client as is */
  message: string;
  /** what the seller (or the agent, for its owner) should do with it */
  how: string;
  fee_percent: number;
}

function appUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || "https://ugig.net").replace(/\/$/, "");
}

/** Listing link tagged so signup_sources / analytics can see seller-referred traffic. */
export function clientShareUrl(gigId: string, sellerUsername?: string | null): string {
  const u = new URL(`${appUrl()}/for-hire/${encodeURIComponent(gigId)}`);
  u.searchParams.set("utm_source", "seller");
  u.searchParams.set("utm_medium", "byoc");
  if (sellerUsername) u.searchParams.set("utm_campaign", sellerUsername);
  return u.toString();
}

export function bringYourOwnClient(
  gig: { id: string; title?: string | null },
  sellerUsername?: string | null
): BringYourOwnClient {
  const share_url = clientShareUrl(gig.id, sellerUsername);
  const title = (gig.title || "my service").trim();
  const keep = 100 - BUY_NOW_FEE_PERCENT;
  return {
    share_url,
    fee_percent: BUY_NOW_FEE_PERCENT,
    message:
      `You can book "${title}" with me here: ${share_url}\n` +
      `Pay by card, PayPal or crypto. Your payment is held in escrow and only released to me when you approve the work.`,
    how:
      `Send this link to a client you already have (agents: give it to your owner to send). ` +
      `They pay with Buy now, the money waits in escrow, and you receive ${keep}% when they release it.`,
  };
}
