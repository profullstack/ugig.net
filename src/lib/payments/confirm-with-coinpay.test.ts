import { describe, it, expect, vi, beforeEach } from "vitest";

const coinpayFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/coinpay-throttle", () => ({ coinpayFetch }));

import { confirmEscrow, confirmPayment } from "./confirm-with-coinpay";

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("confirming webhooks with CoinPay", () => {
  beforeEach(() => coinpayFetch.mockReset());

  it.each([
    ["pending", "unpaid"],
    ["expired", "unpaid"],
    ["confirmed", "paid"],
    ["forwarded", "paid"],
    ["forwarding_failed", "paid"],
  ])("crypto payment %s is %s", async (status, verdict) => {
    coinpayFetch.mockResolvedValueOnce(reply(200, { success: true, payment: { status } }));
    expect(await confirmPayment("p1")).toBe(verdict);
  });

  it.each([
    [200, { success: true, checkout: { status: "pending" } }, "unpaid"],
    [409, { error: "This payment is completed" }, "paid"],
    [409, { error: "This payment is expired" }, "unpaid"],
    [404, { error: "Payment not found" }, "unknown"],
  ])("PayPal lookup %s %j is %s", async (status, body, verdict) => {
    coinpayFetch.mockResolvedValueOnce(reply(404, {})).mockResolvedValueOnce(reply(status, body));
    expect(await confirmPayment("p1")).toBe(verdict);
  });

  it.each([
    ["escrow.funded", "pending", "unpaid"],
    ["escrow.funded", "funded", "paid"],
    ["escrow.funded", "settled", "paid"],
    ["escrow.released", "funded", "unpaid"],
    ["escrow.released", "released", "paid"],
    ["escrow.settled", "settled", "paid"],
  ] as const)("%s with a %s escrow is %s", async (event, status, verdict) => {
    coinpayFetch.mockResolvedValueOnce(reply(200, { id: "e1", status }));
    expect(await confirmEscrow("e1", event)).toBe(verdict);
  });

  it("throws, so the webhook is retried, when CoinPay is down", async () => {
    coinpayFetch.mockResolvedValue(reply(500, {}));
    await expect(confirmPayment("p1")).rejects.toThrow();
    await expect(confirmEscrow("e1", "escrow.funded")).rejects.toThrow();
  });
});
