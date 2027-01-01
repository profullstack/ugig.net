/**
 * Paying a fee-bearing gig invoice through a CoinPay escrow.
 *
 * CoinPay payments (payments/create) forward to one address minus CoinPay's
 * own fee and have no marketplace leg. CoinPay escrow does: the escrow's
 * beneficiary is the worker's wallet, `marketplace_fee_percent` is ugig's fee,
 * and on release CoinPay pays the worker, its own fee and ugig's business
 * wallet in one settlement. That is the same code path Buy now orders use.
 *
 * An invoice is for work already done, so there is nothing to hold: ugig
 * releases the escrow the moment it is funded (webhook or status refresh).
 * `allow_auto_release` with a one-hour expiry is the fallback: a funded escrow
 * nobody released pays the worker at expiry. Any refund would go to ugig's own
 * wallet (`refund_to_business`), never to a third party, and ugig never asks
 * for one.
 */
import { createEscrow, getEscrowStatus, releaseEscrow } from "@/lib/coinpayportal";
import { createServiceClient } from "@/lib/supabase/service";
import { isCoinpayRateLimitError } from "@/lib/coinpay-throttle";
import { sellerEscrowWallets } from "@/lib/orders/buy-now";
import { invoiceFeeBps, invoiceFeeSplit, isInvoiceEscrowCurrency } from "@/lib/invoices/platform-fee";
import type { PaymentRequestResult } from "@/lib/invoices/payment-request";

/** Funding window; also when an unreleased funded escrow pays the worker by itself. */
export const INVOICE_ESCROW_HOURS = 1;

type Db = any;

function metadataOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function isEscrowInvoice(invoice: { metadata?: unknown; platform_fee_bps?: unknown }): boolean {
  return metadataOf(invoice.metadata).payment_kind === "escrow";
}

/**
 * Create (or reuse) the escrow a fee-bearing invoice is paid into, and write
 * its deposit address onto the invoice in the same shape a CoinPay payment
 * request uses, so every payer client (web, bulk, CLI, agents) works unchanged.
 */
export async function ensureInvoiceEscrowRequest(
  invoice: any,
  options: {
    wallet: { currency: string | null; address: string; label: string | null };
    appUrl: string;
    /** Injected for tests; defaults to the worker's escrow-capable wallets. */
    workerWallets?: typeof sellerEscrowWallets;
  }
): Promise<PaymentRequestResult> {
  const metadata = metadataOf(invoice.metadata);
  const bps = invoiceFeeBps(invoice);
  const { wallet } = options;

  if (!wallet.currency || !wallet.address) {
    return { ok: false, code: "NO_WALLET", error: "This invoice is missing the worker's receiving wallet" };
  }
  if (!isInvoiceEscrowCurrency(wallet.currency)) {
    return {
      ok: false,
      code: "NO_WALLET",
      error:
        "This invoice names a coin CoinPay escrow cannot pay out (USDT or Nano). Ask the worker for a fresh invoice to a USDC, SOL, POL, ETH, BTC or BCH wallet.",
    };
  }

  // The beneficiary must still be one of the worker's own wallets. The
  // address comes from the invoice row, and a row can be older than the
  // worker's current wallets; an escrow pays out automatically, so this is
  // checked before one is made rather than trusted.
  const seller = await (options.workerWallets ?? sellerEscrowWallets)(invoice.worker_id);
  if (!seller.ok) {
    if (seller.reason === "unavailable") {
      return {
        ok: false,
        code: "PROVIDER",
        retryable: true,
        error: "CoinPay did not answer just now. Try again in a minute.",
      };
    }
    if (seller.reason === "needs_reconnect" || seller.reason === "not_connected") {
      return {
        ok: false,
        code: "RECONNECT",
        coinpay_link_state: seller.reason === "needs_reconnect" ? "needs_reconnect" : "none",
        error:
          seller.reason === "needs_reconnect"
            ? "The worker must reconnect CoinPay before this invoice can be paid."
            : "The worker must connect CoinPay or add a payout wallet before this invoice can be paid.",
      };
    }
    return {
      ok: false,
      code: "NO_WALLET",
      error: "The worker no longer has a wallet this invoice can pay. Ask them for a fresh invoice.",
    };
  }
  const stillTheirs = seller.wallets.some(
    (w) => w.currency === wallet.currency && w.address.toLowerCase() === wallet.address.toLowerCase()
  );
  if (!stillTheirs) {
    return {
      ok: false,
      code: "NO_WALLET",
      error: "The worker has changed their payout wallet since this invoice was sent. Ask them for a fresh invoice.",
    };
  }

  const gig = Array.isArray(invoice.gig) ? invoice.gig[0] : invoice.gig;
  const amountUsd = Number(invoice.amount_usd);
  const fee = invoiceFeeSplit(amountUsd, bps);

  let result: Record<string, unknown>;
  try {
    result = (await createEscrow({
      amount_usd: amountUsd,
      currency: wallet.currency as any,
      beneficiary_address: wallet.address,
      refund_to_business: true,
      notify_parties: false,
      description: `ugig invoice: ${gig?.title || invoice.gig_id}`.slice(0, 200),
      marketplace_fee_percent: bps / 100,
      allow_auto_release: true,
      expires_in_hours: INVOICE_ESCROW_HOURS,
      metadata: {
        type: "gig_invoice",
        kind: "gig_invoice",
        gig_id: invoice.gig_id,
        invoice_id: invoice.id,
        application_id: invoice.application_id,
        worker_id: invoice.worker_id,
        poster_id: invoice.poster_id,
        platform_fee_bps: bps,
        platform: "ugig.net",
      },
    })) as unknown as Record<string, unknown>;
  } catch (err) {
    if (isCoinpayRateLimitError(err)) {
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
      error: err instanceof Error ? err.message : "Failed to create the escrow for this invoice",
    };
  }

  // CoinPay returns the escrow at the top level; older shapes nested it.
  const escrow = ((result.escrow as Record<string, unknown>) ?? result) as Record<string, unknown>;
  const escrowId = escrow.id as string | undefined;
  const releaseToken = (escrow.release_token ?? result.release_token) as string | undefined;
  const escrowAddress = (escrow.escrow_address ?? escrow.payment_address ?? null) as string | null;
  const amountCrypto = (escrow.amount as number | string | undefined) ?? null;
  const expiresAt =
    (escrow.expires_at as string | undefined) ||
    new Date(Date.now() + INVOICE_ESCROW_HOURS * 3600 * 1000).toISOString();

  if (!escrowId || !releaseToken || !escrowAddress) {
    console.error("[invoice escrow] CoinPay escrow response missing id/token/address", Object.keys(escrow));
    return { ok: false, code: "PROVIDER", error: "CoinPay returned an incomplete escrow" };
  }

  const svc = createServiceClient() as Db;
  const { error: tokenError } = await svc.from("gig_invoice_escrows").insert({
    coinpay_escrow_id: escrowId,
    invoice_id: invoice.id,
    release_token: releaseToken,
    currency: wallet.currency,
    beneficiary_address: wallet.address,
    amount_usd: amountUsd,
    platform_fee_bps: bps,
  });
  if (tokenError) {
    // Nothing points at the escrow yet; it expires unfunded on its own.
    console.error(`[invoice escrow] escrow ${escrowId} created but not recorded:`, tokenError);
    return { ok: false, code: "PERSIST", error: "Failed to save the payment request" };
  }

  const previousIds = Array.isArray(metadata.previous_coinpay_invoice_ids)
    ? metadata.previous_coinpay_invoice_ids
    : [];
  const nextMetadata = {
    ...metadata,
    previous_coinpay_invoice_ids: invoice.coinpay_invoice_id
      ? [...previousIds, invoice.coinpay_invoice_id]
      : previousIds,
    payment_kind: "escrow",
    payment_address: escrowAddress,
    amount_crypto: amountCrypto,
    payment_currency: wallet.currency,
    receiver_payment_currency: wallet.currency,
    merchant_wallet_address: wallet.address,
    merchant_wallet_label: wallet.label,
    checkout_url: null,
    expires_at: expiresAt,
    payment_request_created_at: new Date().toISOString(),
    coinpay_status: "pending",
    platform_fee_bps: bps,
    platform_fee_usd: fee.feeUsd,
    worker_receives_usd: fee.workerUsd,
  };

  const { data: updated, error: updateError } = await svc
    .from("gig_invoices")
    .update({
      status: "sent",
      coinpay_invoice_id: escrowId,
      pay_url: null,
      metadata: nextMetadata,
      updated_at: new Date().toISOString(),
    })
    .eq("id", invoice.id)
    .select()
    .single();

  if (updateError) {
    console.error("[invoice escrow] update failed:", updateError);
    return { ok: false, code: "PERSIST", error: "Failed to save payment request" };
  }

  return {
    ok: true,
    reused: false,
    data: {
      invoice_id: updated.id,
      coinpay_invoice_id: escrowId,
      pay_url: null,
      payment_address: escrowAddress,
      amount_crypto: amountCrypto,
      payment_currency: wallet.currency,
      expires_at: expiresAt,
      metadata: updated.metadata,
    },
  };
}

export interface EscrowSyncOutcome {
  /** CoinPay's status for the escrow, lower-cased. */
  upstream: string;
  /** True when the money is the worker's (funded and released or releasing). */
  paid: boolean;
  /** True when the escrow ran out unfunded. */
  expired: boolean;
  released: boolean;
  release_error?: string;
}

/**
 * Read an invoice escrow's state from CoinPay and, when it is funded, release
 * it. Safe to call repeatedly (webhook, status refresh): a release already
 * asked for is not asked again, and a release CoinPay refuses is left to the
 * escrow's own auto-release at expiry.
 */
export async function settleInvoiceEscrow(
  supabase: Db,
  escrowId: string,
  deps: {
    getStatus?: typeof getEscrowStatus;
    release?: typeof releaseEscrow;
  } = {}
): Promise<EscrowSyncOutcome> {
  const status = await (deps.getStatus ?? getEscrowStatus)(escrowId);
  const upstream = String((status as any)?.escrow?.status ?? (status as any)?.status ?? "").toLowerCase();
  const now = new Date().toISOString();

  const { data: row } = await supabase
    .from("gig_invoice_escrows")
    .select("coinpay_escrow_id, release_token, status, release_requested_at")
    .eq("coinpay_escrow_id", escrowId)
    .maybeSingle();

  if (upstream === "funded" && row && !row.release_requested_at) {
    try {
      await (deps.release ?? releaseEscrow)(escrowId, row.release_token);
      await supabase
        .from("gig_invoice_escrows")
        .update({ status: "released", release_requested_at: now, release_error: null, updated_at: now })
        .eq("coinpay_escrow_id", escrowId);
      return { upstream, paid: true, expired: false, released: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[invoice escrow] release of ${escrowId} failed (auto-release at expiry covers it):`, message);
      await supabase
        .from("gig_invoice_escrows")
        .update({ status: "funded", release_error: message.slice(0, 500), updated_at: now })
        .eq("coinpay_escrow_id", escrowId);
      return { upstream, paid: true, expired: false, released: false, release_error: message };
    }
  }

  if (row && row.status !== upstream && ["funded", "released", "settled", "expired", "refunded"].includes(upstream)) {
    await supabase
      .from("gig_invoice_escrows")
      .update({ status: upstream, updated_at: now })
      .eq("coinpay_escrow_id", escrowId);
  }

  return {
    upstream,
    // settle_failed: released, CoinPay retries the settlement; the payer has paid.
    paid: ["funded", "released", "settled", "settle_failed"].includes(upstream),
    expired: upstream === "expired",
    released: ["released", "settled"].includes(upstream),
  };
}
