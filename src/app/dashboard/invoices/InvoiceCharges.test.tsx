import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { InvoiceCharges } from "./InvoiceCharges";

const base = {
  amountUsd: 20,
  currency: "USD",
  gigTitle: "Logo",
  items: [{ id: "i1", description: "Logo design", quantity: 1, unit_price_usd: 20, amount_usd: 20, position: 0 }],
  metadata: null,
};

afterEach(cleanup);

describe("InvoiceCharges fee lines", () => {
  it("shows the payer the 5% ugig fee and what the worker receives", () => {
    render(<InvoiceCharges {...base} platformFeeBps={500} viewer="payer" />);
    const lines = screen.getByTestId("invoice-fee-lines");
    expect(lines.textContent).toContain("ugig fee (5%");
    expect(lines.textContent).toContain("-$1.00");
    expect(lines.textContent).toContain("Worker receives");
    expect(lines.textContent).toContain("$19.00");
    expect(lines.textContent).toContain("not on top");
  });

  it("tells the worker what they receive", () => {
    render(<InvoiceCharges {...base} platformFeeBps={500} viewer="worker" />);
    expect(screen.getByTestId("invoice-fee-lines").textContent).toContain("You receive$19.00");
  });

  it("shows no fee on an invoice sent before the fee (0 bps)", () => {
    render(<InvoiceCharges {...base} platformFeeBps={0} />);
    expect(screen.queryByTestId("invoice-fee-lines")).toBeNull();
  });
});
