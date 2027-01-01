import { createPayment, preferredCoinToPaymentCurrency } from "@/lib/coinpayportal";
import { isCoinpayRateLimitError } from "@/lib/coinpay-throttle";
import { createServiceClient } from "@/lib/supabase/service";
import { getStoredCoinpayLinkState, type CoinpayLinkState } from "@/lib/coinpay-oauth";
import { loadProfilePayoutWallets } from "@/lib/profile-payout-wallets";
import { invoiceFeeBps } from "@/lib/invoices/platform-fee";
import { ensureInvoiceEscrowRequest } from "@/lib/invoices/escrow-payment";

/**
 * Creating the CoinPay payment request for an invoice.
 *
 * Extracted from the single-invoice `payment-request` route so the bulk payer
 * can produce byte-identical requests: one code path decides the currency, the
 * receiving address, the crypto amount, and what gets written to metadata.
 * Two implementations here would eventually disagree about what "paid" means.
 */

export const PAYMENT_REQUEST_SECONDS = 15 * 60;

export const PAYABLE_INVOICE_STATUSES = new Set(["sent", "expired"]);

export interface InvoicePaymentRequestData {
  invoice_id: string;
  coinpay_invoice_id: string;
  pay_url: string | null;
  payment_address: string;
  amount_crypto: string | number | null;
  payment_currency: string;
  expires_at: string;
  metadata: Record<string, unknown>;
}

export type PaymentRequestResult =
  | { ok: true; data: InvoicePaymentRequestData; reused: boolean }
  | {
      ok: false;
      error: string;
      code: "NO_WALLET" | "PROVIDER" | "PERSIST" | "RATE_LIMITED" | "RECONNECT";
      /** Set with code RECONNECT: what is wrong with the worker's link. */
      coinpay_link_state?: Exclude<CoinpayLinkState, "connected">;
      /**
       * True when nothing about this invoice is wrong and the same call would
       * likely succeed shortly. The bulk payer surfaces these as retryable
       * instead of burying them with "not accepted yet" style skips.
       */
      retryable?: boolean;
    };

export function metadataObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/**
 * An existing request is still usable only while its quote holds. CoinPay locks
 * the crypto amount at the market rate when the request is made, so past
 * `expires_at` we must re-quote rather than send a stale amount.
 */
export function activeExpiresAt(metadata: Record<string, unknown>): Date | null {
  const expiresAt = typeof metadata.expires_at === "string" ? metadata.expires_at : null;
  if (!expiresAt) return null;
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime()) || date <= new Date()) return null;
  return date;
}

/** The worker's receiving wallet, as captured on the invoice. */
function receivingWallet(metadata: Record<string, unknown>): {
  currency: string | null;
  address: string;
  label: string | null;
} {
  const currency = preferredCoinToPaymentCurrency(
    typeof metadata.receiver_payment_currency === "string"
      ? metadata.receiver_payment_currency
      : typeof metadata.payment_currency === "string" && !metadata.payment_address
        ? metadata.payment_currency
        : null
  );
  const address =
    typeof metadata.merchant_wallet_address === "string"
      ? metadata.merchant_wallet_address.trim()
      : "";
  const label =
    typeof metadata.merchant_wallet_label === "string" ? metadata.merchant_wallet_label : null;

  return { currency, address, label };
}

/**
 * Return a live payment request for this invoice, reusing an unexpired one when
 * possible and otherwise creating a fresh quote.
 *
 * Reuse matters for bulk: a run that partially fails gets retried, and without
 * reuse the retry would mint a second payment request per invoice — leaving
 * two live addresses for one debt.
 *
 * The caller must already have verified that the invoice belongs to the payer
 * and is in a payable state.
 */
export async function ensureInvoicePaymentRequest(
  invoice: any,
  options: {
    appUrl?: string;
    businessId?: string;
    deadline?: number;
    /** Injected for tests; defaults to the stored oauth_identities check. */
    workerLinkState?: (workerId: string) => Promise<CoinpayLinkState>;
    /** Injected for tests; defaults to the worker's validated profile payout wallets. */
    workerProfileWallets?: (workerId: string) => Promise<{ currency: string; address: string }[]>;
    /** Injected for tests; the escrow path's check of the worker's wallets. */
    workerEscrowWallets?: Parameters<typeof ensureInvoiceEscrowRequest>[1]["workerWallets"];
  } = {}
): Promise<PaymentRequestResult> {
  const metadata = metadataObject(invoice.metadata);

  if (invoice.coinpay_invoice_id && metadata.payment_address && activeExpiresAt(metadata)) {
    return {
      ok: true,
      reused: true,
      data: {
        invoice_id: invoice.id,
        coinpay_invoice_id: invoice.coinpay_invoice_id,
        pay_url: invoice.pay_url || null,
        payment_address: String(metadata.payment_address),
        amount_crypto: (metadata.amount_crypto as string | number | null) ?? null,
        payment_currency: String(metadata.payment_currency || ""),
        expires_at: String(metadata.expires_at || ""),
        metadata,
      },
    };
  }

  const gig = Array.isArray(invoice.gig) ? invoice.gig[0] : invoice.gig;
  const appUrl =
    options.appUrl || process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || "https://ugig.net";
  const businessId = options.businessId || process.env.COINPAY_MERCHANT_ID;

  const wallet = receivingWallet(metadata);
  if (!wallet.currency || !wallet.address) {
    return {
      ok: false,
      code: "NO_WALLET",
      error: "This invoice is missing the worker's CoinPay receiving wallet",
    };
  }

  // An invoice that carries ugig's fee (every invoice created since
  // 2027-01-01) is paid into a CoinPay escrow with a marketplace fee leg: a
  // plain payment has nowhere to put the fee. Older invoices keep the terms
  // they were sent with and take the payment path below, unchanged.
  if (invoiceFeeBps(invoice) > 0) {
    return ensureInvoiceEscrowRequest(invoice, {
      wallet,
      appUrl,
      ...(options.workerEscrowWallets ? { workerWallets: options.workerEscrowWallets } : {}),
    });
  }

  // Verify the worker's CoinPay link before minting a payment request. The
  // payment goes to the address captured on the invoice, but a worker whose
  // link is gone can no longer prove that address is theirs, cannot see the
  // payment in CoinPay, and is the one person who can fix it. Block only on
  // positive evidence: a failed lookup is our problem, not the worker's.
  // An invoice addressed to the worker's ugig profile payout wallet (an agent
  // with no CoinPay link) is checked against that profile instead: the
  // address must still be one the worker lists, or they changed it and the
  // payer needs a fresh invoice.
  if (invoice.worker_id && metadata.receiver_wallet_source === "profile") {
    let wallets: { currency: string; address: string }[] = [];
    try {
      wallets = await (options.workerProfileWallets ?? ((id: string) => loadProfilePayoutWallets(id)))(
        invoice.worker_id
      );
    } catch (err) {
      console.error("[invoice payment request] worker profile wallet lookup failed:", err);
    }
    const stillListed = wallets.some(
      (w) => w.currency === wallet.currency && w.address.toLowerCase() === wallet.address.toLowerCase()
    );
    if (!stillListed) {
      return {
        ok: false,
        code: "NO_WALLET",
        error: "The worker has changed their payout wallet since this invoice was sent. Ask them for a fresh invoice.",
      };
    }
  } else if (invoice.worker_id) {
    let linkState: CoinpayLinkState | null = null;
    try {
      linkState = await (options.workerLinkState ?? getStoredCoinpayLinkState)(invoice.worker_id);
    } catch (err) {
      console.error("[invoice payment request] worker CoinPay link lookup failed:", err);
    }
    if (linkState && linkState !== "connected") {
      return {
        ok: false,
        code: "RECONNECT",
        coinpay_link_state: linkState,
        error:
          linkState === "needs_reconnect"
            ? "The worker must reconnect CoinPay before this invoice can be paid. Their link has expired or is missing the wallet permission."
            : "The worker must connect CoinPay before this invoice can be paid.",
      };
    }
  }

  let paymentResult: any;
  try {
    paymentResult = await createPayment({
      amount_usd: Number(invoice.amount_usd),
      currency: wallet.currency as any,
      description: invoice.notes || `Invoice for gig: ${gig?.title || invoice.gig_id}`,
      business_id: businessId,
      deadline: options.deadline,
      merchant_wallet_address: wallet.address,
      redirect_url: `${appUrl}/dashboard/invoices?tab=received`,
      expires_in: PAYMENT_REQUEST_SECONDS,
      metadata: {
        type: "gig_invoice",
        gig_id: invoice.gig_id,
        invoice_id: invoice.id,
        application_id: invoice.application_id,
        worker_id: invoice.worker_id,
        poster_id: invoice.poster_id,
        invoice_currency: invoice.currency,
        payment_currency: wallet.currency,
        merchant_wallet_address: wallet.address,
        merchant_wallet_label: wallet.label,
        platform: "ugig.net",
      },
    });
  } catch (err) {
    if (isCoinpayRateLimitError(err)) {
      // The invoice is fine — CoinPay's per-minute budget is spent. Saying so
      // plainly keeps a whole payroll run from reading as un-payable.
      return {
        ok: false,
        code: "RATE_LIMITED",
        retryable: true,
        error: "CoinPay is rate limiting us — retry this one in a minute",
      };
    }
    return {
      ok: false,
      code: "PROVIDER",
      error: err instanceof Error ? err.message : "Failed to create payment request",
    };
  }

  const cpPayment = paymentResult.payment || paymentResult;
  const paymentId = paymentResult.payment_id || cpPayment.id;
  const paymentAddress = cpPayment.payment_address || paymentResult.address || null;
  const checkoutUrl = paymentResult.checkout_url || cpPayment.checkout_url || null;
  const amountCrypto =
    paymentResult.amount_crypto || cpPayment.amount_crypto || cpPayment.crypto_amount || null;
  const expiresAt =
    paymentResult.expires_at ||
    cpPayment.expires_at ||
    new Date(Date.now() + PAYMENT_REQUEST_SECONDS * 1000).toISOString();
  const responseCurrency = paymentResult.currency || cpPayment.currency || wallet.currency;

  if (!paymentId) {
    return { ok: false, code: "PROVIDER", error: "CoinPay did not return a payment id" };
  }
  if (!paymentAddress) {
    return {
      ok: false,
      code: "PROVIDER",
      error: "CoinPay did not return an in-app payment address",
    };
  }

  const previousPaymentIds = Array.isArray(metadata.previous_coinpay_invoice_ids)
    ? metadata.previous_coinpay_invoice_ids
    : [];
  const nextMetadata = {
    ...metadata,
    previous_coinpay_invoice_ids: invoice.coinpay_invoice_id
      ? [...previousPaymentIds, invoice.coinpay_invoice_id]
      : previousPaymentIds,
    payment_address: paymentAddress,
    amount_crypto: amountCrypto,
    payment_currency: responseCurrency,
    receiver_payment_currency: wallet.currency,
    merchant_wallet_address: wallet.address,
    merchant_wallet_label: wallet.label,
    checkout_url: checkoutUrl,
    expires_at: expiresAt,
    payment_request_created_at: new Date().toISOString(),
    coinpay_status: "pending",
  };

  const serviceSupabase = createServiceClient();
  const { data: updated, error: updateError } = await (
    (serviceSupabase as any).from("gig_invoices") as any
  )
    .update({
      status: "sent",
      coinpay_invoice_id: paymentId,
      pay_url: null,
      metadata: nextMetadata,
      updated_at: new Date().toISOString(),
    })
    .eq("id", invoice.id)
    .select()
    .single();

  if (updateError) {
    console.error("[invoice payment request] update failed:", updateError);
    return { ok: false, code: "PERSIST", error: "Failed to save payment request" };
  }

  return {
    ok: true,
    reused: false,
    data: {
      invoice_id: updated.id,
      coinpay_invoice_id: paymentId,
      pay_url: null,
      payment_address: paymentAddress,
      amount_crypto: amountCrypto,
      payment_currency: responseCurrency,
      expires_at: expiresAt,
      metadata: updated.metadata,
    },
  };
}
