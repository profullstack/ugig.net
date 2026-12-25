/**
 * Ask CoinPay whether money really arrived before acting on a webhook.
 *
 * A webhook signature proves the sender knows a shared secret, not that anyone
 * paid. Every event that grants something of value is checked against CoinPay's
 * own record first. CoinPay commits its status before it sends the webhook, so
 * a genuine event always passes; one that doesn't yet is answered with an
 * error, which makes CoinPay retry it.
 */
import { coinpayFetch } from "@/lib/coinpay-throttle";

const COINPAY_API_URL = "https://coinpayportal.com/api";

/**
 * - paid: CoinPay's record says the money is there
 * - unpaid: CoinPay knows this id and it is not paid
 * - unknown: CoinPay has no payment with this id
 */
export type CoinPayVerdict = "paid" | "unpaid" | "unknown";

const PAID_PAYMENT = new Set(["confirmed", "forwarding", "forwarded", "forwarding_failed", "completed"]);
const RELEASED_ESCROW = new Set(["released", "settled", "settle_failed"]);
const FUNDED_ESCROW = new Set(["funded", "disputed", ...RELEASED_ESCROW]);

function lookup(path: string): Promise<Response> {
  return coinpayFetch(
    `${COINPAY_API_URL}/${path}`,
    { headers: { Authorization: `Bearer ${process.env.COINPAY_API_KEY ?? ""}` } },
    { label: "webhook/confirm" }
  );
}

/** Crypto payments and PayPal/card transactions share the webhook's `payment_id`. */
export async function confirmPayment(paymentId: unknown): Promise<CoinPayVerdict> {
  if (typeof paymentId !== "string" || !paymentId) return "unknown";
  const id = encodeURIComponent(paymentId);

  const crypto = await lookup(`payments/${id}`);
  if (crypto.ok) {
    const body = await crypto.json();
    return PAID_PAYMENT.has(String(body?.payment?.status)) ? "paid" : "unpaid";
  }
  if (crypto.status !== 404) throw new Error(`CoinPay payment lookup failed: ${crypto.status}`);

  // The hosted PayPal page's lookup: 200 while it can still be paid, 409 with
  // the status in words once it can't.
  const paypal = await lookup(`paypal/checkout/${id}`);
  if (paypal.ok) return "unpaid";
  if (paypal.status === 404) return "unknown";
  if (paypal.status === 409) {
    const body = await paypal.json().catch(() => null);
    return body?.error === "This payment is completed" ? "paid" : "unpaid";
  }
  throw new Error(`CoinPay PayPal lookup failed: ${paypal.status}`);
}

export async function confirmEscrow(
  escrowId: unknown,
  event: "escrow.funded" | "escrow.released" | "escrow.settled"
): Promise<CoinPayVerdict> {
  if (typeof escrowId !== "string" || !escrowId) return "unknown";
  const res = await lookup(`escrow/${encodeURIComponent(escrowId)}`);
  if (res.status === 404) return "unknown";
  if (!res.ok) throw new Error(`CoinPay escrow lookup failed: ${res.status}`);
  const body = await res.json();
  const status = String((body?.escrow ?? body)?.status);
  return (event === "escrow.funded" ? FUNDED_ESCROW : RELEASED_ESCROW).has(status) ? "paid" : "unpaid";
}
