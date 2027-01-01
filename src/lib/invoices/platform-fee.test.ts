import { describe, expect, it } from "vitest";
import {
  INVOICE_ESCROW_CURRENCIES,
  INVOICE_PLATFORM_FEE_BPS,
  formatFeeBps,
  invoiceFeeBps,
  invoiceFeeSplit,
  isInvoiceEscrowCurrency,
} from "./platform-fee";
import { BUY_NOW_CURRENCIES } from "@/lib/orders/buy-now";

describe("invoice platform fee", () => {
  it("is 5% for new invoices", () => {
    expect(INVOICE_PLATFORM_FEE_BPS).toBe(500);
    expect(formatFeeBps(INVOICE_PLATFORM_FEE_BPS)).toBe("5%");
  });

  it("splits the total: payer pays it all, the fee comes out of the worker's share", () => {
    expect(invoiceFeeSplit(100, 500)).toEqual({ feeUsd: 5, workerUsd: 95 });
    expect(invoiceFeeSplit(5, 500)).toEqual({ feeUsd: 0.25, workerUsd: 4.75 });
    expect(invoiceFeeSplit(0.25, 500)).toEqual({ feeUsd: 0.01, workerUsd: 0.24 });
    expect(invoiceFeeSplit(19.99, 500)).toEqual({ feeUsd: 1, workerUsd: 18.99 });
  });

  it("charges nothing on invoices sent before the fee (0 bps)", () => {
    expect(invoiceFeeSplit(42.5, 0)).toEqual({ feeUsd: 0, workerUsd: 42.5 });
  });

  it("reads the row's fee, treating missing or junk as none", () => {
    expect(invoiceFeeBps({ platform_fee_bps: 500 })).toBe(500);
    expect(invoiceFeeBps({ platform_fee_bps: 0 })).toBe(0);
    expect(invoiceFeeBps({})).toBe(0);
    expect(invoiceFeeBps({ platform_fee_bps: "x" })).toBe(0);
    expect(invoiceFeeBps(null)).toBe(0);
  });

  it("pays fee invoices only in coins CoinPay escrow settles with a fee leg", () => {
    expect([...INVOICE_ESCROW_CURRENCIES].sort()).toEqual([...BUY_NOW_CURRENCIES].sort());
    expect(isInvoiceEscrowCurrency("USDC_SOL")).toBe(true);
    expect(isInvoiceEscrowCurrency("usdt_pol")).toBe(false);
    expect(isInvoiceEscrowCurrency("nano")).toBe(false);
    expect(isInvoiceEscrowCurrency(null)).toBe(false);
  });
});
