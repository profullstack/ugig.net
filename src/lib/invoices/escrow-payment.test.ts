import { beforeEach, describe, expect, it, vi } from "vitest";

const createEscrow = vi.fn();
vi.mock("@/lib/coinpayportal", () => ({
  SUPPORTED_CURRENCIES: {},
  createEscrow: (...a: unknown[]) => createEscrow(...a),
  getEscrowStatus: vi.fn(),
  releaseEscrow: vi.fn(),
  getPaymentStatus: vi.fn(),
}));

// In-memory tables shared by the service client and the sync's client.
type Row = Record<string, any>;
const db: Record<string, Row[]> = {};

function table(name: string) {
  db[name] ??= [];
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  const q: any = {
    select: () => q,
    eq: (col: string, val: unknown) => (filters.push((r) => r[col] === val), q),
    in: (col: string, vals: unknown[]) => (filters.push((r) => vals.includes(r[col])), q),
    update: (p: Row) => ((patch = p), q),
    insert: (row: Row | Row[]) => {
      for (const r of Array.isArray(row) ? row : [row]) db[name].push({ ...r });
      return Promise.resolve({ error: null });
    },
    maybeSingle: () => run(true),
    single: () => run(true),
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run(false).then(res, rej),
  };
  function run(one: boolean) {
    const rows = db[name].filter((r) => filters.every((f) => f(r)));
    if (patch) rows.forEach((r) => Object.assign(r, patch));
    return Promise.resolve({ data: one ? rows[0] ?? null : rows, error: null });
  }
  return q;
}
const fakeDb = { from: (name: string) => table(name) };

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => fakeDb }));
vi.mock("@/lib/reputation-hooks", () => ({
  getUserDid: vi.fn(async () => null),
  onPaymentReceived: vi.fn(),
  onPaymentSent: vi.fn(),
}));

import { ensureInvoiceEscrowRequest, settleInvoiceEscrow } from "./escrow-payment";
import { syncGigInvoicePaymentStatus } from "@/lib/coinpay-payment-sync";
import { getEscrowStatus, releaseEscrow } from "@/lib/coinpayportal";

const WALLET = { currency: "usdc_sol", address: "So11111111111111111111111111111111111111112", label: null };
const ok = (wallets = [WALLET]) => vi.fn(async () => ({ ok: true as const, wallets: wallets as any, source: "coinpay" as const }));

function invoice(over: Row = {}): Row {
  return {
    id: "inv-1",
    gig_id: "gig-1",
    application_id: "app-1",
    worker_id: "worker-1",
    poster_id: "poster-1",
    amount_usd: 20,
    platform_fee_bps: 500,
    status: "sent",
    coinpay_invoice_id: null,
    metadata: { receiver_payment_currency: "usdc_sol", merchant_wallet_address: WALLET.address },
    gig: { title: "Logo" },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(db)) delete db[k];
  createEscrow.mockResolvedValue({
    id: "esc-1",
    release_token: "esc_tok",
    escrow_address: "EscrowAddr111",
    amount: 20,
    expires_at: "2099-01-01T00:00:00Z",
  });
});

describe("ensureInvoiceEscrowRequest", () => {
  it("creates a 5% marketplace-fee escrow to the worker's wallet and keeps the release token private", async () => {
    db.gig_invoices = [invoice()];
    const res = await ensureInvoiceEscrowRequest(invoice(), { wallet: WALLET, appUrl: "https://ugig.net", workerWallets: ok() });

    expect(res.ok).toBe(true);
    expect(createEscrow).toHaveBeenCalledWith(
      expect.objectContaining({
        amount_usd: 20,
        currency: "usdc_sol",
        beneficiary_address: WALLET.address,
        marketplace_fee_percent: 5,
        allow_auto_release: true,
        refund_to_business: true,
        notify_parties: false,
        expires_in_hours: 1,
      })
    );
    expect(db.gig_invoice_escrows[0]).toMatchObject({
      coinpay_escrow_id: "esc-1",
      invoice_id: "inv-1",
      release_token: "esc_tok",
      platform_fee_bps: 500,
    });
    const row = db.gig_invoices[0];
    expect(row.coinpay_invoice_id).toBe("esc-1");
    expect(row.metadata).toMatchObject({
      payment_kind: "escrow",
      payment_address: "EscrowAddr111",
      platform_fee_usd: 1,
      worker_receives_usd: 19,
    });
    expect(JSON.stringify(row.metadata)).not.toContain("esc_tok");
  });

  it("refuses when the invoice's wallet is no longer one of the worker's", async () => {
    const res = await ensureInvoiceEscrowRequest(invoice(), {
      wallet: WALLET,
      appUrl: "https://ugig.net",
      workerWallets: ok([{ ...WALLET, address: "So1Other111111111111111111111111111111111111" }]),
    });
    expect(res).toMatchObject({ ok: false, code: "NO_WALLET" });
    expect(createEscrow).not.toHaveBeenCalled();
  });

  it("refuses a coin escrow cannot pay out", async () => {
    const res = await ensureInvoiceEscrowRequest(invoice(), {
      wallet: { ...WALLET, currency: "usdt_pol" },
      appUrl: "https://ugig.net",
      workerWallets: ok(),
    });
    expect(res).toMatchObject({ ok: false, code: "NO_WALLET" });
    expect(createEscrow).not.toHaveBeenCalled();
  });
});

describe("settleInvoiceEscrow", () => {
  beforeEach(() => {
    db.gig_invoice_escrows = [{ coinpay_escrow_id: "esc-1", release_token: "esc_tok", status: "pending", release_requested_at: null }];
  });

  it("releases a funded escrow once, with its token", async () => {
    const getStatus = vi.fn(async () => ({ escrow: { status: "funded" } }) as any);
    const release = vi.fn(async () => ({}) as any);

    const first = await settleInvoiceEscrow(fakeDb, "esc-1", { getStatus, release });
    const second = await settleInvoiceEscrow(fakeDb, "esc-1", { getStatus, release });

    expect(first).toMatchObject({ paid: true, released: true });
    expect(second.paid).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith("esc-1", "esc_tok");
  });

  it("still counts a funded escrow as paid when the release call fails (auto-release covers it)", async () => {
    const out = await settleInvoiceEscrow(fakeDb, "esc-1", {
      getStatus: vi.fn(async () => ({ escrow: { status: "funded" } }) as any),
      release: vi.fn(async () => {
        throw new Error("CoinPay 500");
      }),
    });
    expect(out).toMatchObject({ paid: true, released: false, release_error: "CoinPay 500" });
    expect(db.gig_invoice_escrows[0].release_error).toBe("CoinPay 500");
    expect(db.gig_invoice_escrows[0].release_requested_at).toBeNull();
  });

  it("reports an unfunded expired escrow as expired, not paid", async () => {
    const out = await settleInvoiceEscrow(fakeDb, "esc-1", {
      getStatus: vi.fn(async () => ({ escrow: { status: "expired" } }) as any),
      release: vi.fn(),
    });
    expect(out).toMatchObject({ paid: false, expired: true });
  });
});

describe("syncGigInvoicePaymentStatus on an escrow invoice", () => {
  beforeEach(() => {
    db.gig_invoice_escrows = [{ coinpay_escrow_id: "esc-1", release_token: "esc_tok", status: "pending", release_requested_at: null }];
    db.gig_invoices = [
      invoice({ coinpay_invoice_id: "esc-1", metadata: { ...invoice().metadata, payment_kind: "escrow", payment_address: "EscrowAddr111" } }),
    ];
    db.gigs = [{ id: "gig-1", title: "Logo" }];
  });

  it("releases, marks the invoice paid and tells the worker the net after the fee", async () => {
    (getEscrowStatus as any).mockResolvedValue({ escrow: { status: "funded" } });
    (releaseEscrow as any).mockResolvedValue({});

    const res = await syncGigInvoicePaymentStatus(fakeDb as any, "esc-1");

    expect(res).toMatchObject({ local_status: "paid", changed: true });
    expect(releaseEscrow).toHaveBeenCalledWith("esc-1", "esc_tok");
    expect(db.gig_invoices[0].status).toBe("paid");
    const workerNote = db.notifications.find((n) => n.user_id === "worker-1")!;
    expect(workerNote.body).toContain("$19.00");
    expect(workerNote.body).toContain("$1.00 ugig fee");
  });

  it("reopens the invoice for a fresh quote when its current escrow expired unfunded", async () => {
    (getEscrowStatus as any).mockResolvedValue({ escrow: { status: "expired" } });

    const res = await syncGigInvoicePaymentStatus(fakeDb as any, "esc-1");

    expect(res.changed).toBe(true);
    expect(db.gig_invoices[0]).toMatchObject({ status: "sent", coinpay_invoice_id: null });
    expect(db.gig_invoices[0].metadata.payment_address).toBeNull();
    expect(releaseEscrow).not.toHaveBeenCalled();
  });
});
