/**
 * ugig's fee on gig invoices.
 *
 * Since 2027-01-01 ugig keeps 5% of an invoice paid through ugig. The fee is
 * part of the invoice's terms, fixed when it is created (gig_invoices.
 * platform_fee_bps): invoices sent before then carry 0 and are paid exactly as
 * they always were.
 *
 * How it is collected: a fee-bearing invoice is paid into a short CoinPay
 * escrow whose beneficiary is the worker's wallet and whose
 * `marketplace_fee_percent` is the fee, the same leg Buy now orders use. ugig
 * releases it as soon as it is funded, so CoinPay pays the worker and ugig's
 * business wallet in one settlement and ugig never holds the money.
 *
 * Client-safe: no server-only imports.
 */

/** The rate every new invoice is created with, in basis points (500 = 5%). */
export const INVOICE_PLATFORM_FEE_BPS = 500;

/**
 * Coins a fee-bearing invoice can be paid in: the ones CoinPay escrow settles
 * with a marketplace fee leg (the Buy now list). USDT and Nano are not among
 * them, so a worker who only has those wallets must add another to invoice.
 */
export const INVOICE_ESCROW_CURRENCIES = [
  "usdc_sol",
  "usdc_pol",
  "usdc_eth",
  "sol",
  "pol",
  "eth",
  "btc",
  "bch",
] as const;

export function isInvoiceEscrowCurrency(currency: string | null | undefined): boolean {
  return INVOICE_ESCROW_CURRENCIES.includes(
    String(currency || "").trim().toLowerCase() as (typeof INVOICE_ESCROW_CURRENCIES)[number]
  );
}

/** The fee recorded on an invoice row; anything unreadable is treated as no fee. */
export function invoiceFeeBps(invoice: { platform_fee_bps?: unknown } | null | undefined): number {
  const bps = Number(invoice?.platform_fee_bps ?? 0);
  return Number.isFinite(bps) && bps > 0 ? Math.round(bps) : 0;
}

/** "5%", "2.5%" */
export function formatFeeBps(bps: number): string {
  return `${Math.round(bps) / 100}%`;
}

/**
 * How a USD invoice total splits. The payer pays the total; the fee comes out
 * of the worker's share. Rounded to the cent the way CoinPay's escrow fee is
 * shown; CoinPay's own processing fee (0.5-1%) is taken on top of this from
 * the worker's share, as it is on every CoinPay payment.
 */
export function invoiceFeeSplit(
  totalUsd: number,
  bps: number
): { feeUsd: number; workerUsd: number } {
  const total = Math.round(Number(totalUsd) * 100) / 100;
  if (!(bps > 0) || !(total > 0)) return { feeUsd: 0, workerUsd: total > 0 ? total : 0 };
  const feeCents = Math.round((total * bps) / 100);
  return { feeUsd: feeCents / 100, workerUsd: Math.round(total * 100 - feeCents) / 100 };
}
