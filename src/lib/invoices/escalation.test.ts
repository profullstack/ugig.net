import { describe, it, expect } from "vitest";
import { checkEscalation, escalationSchema, escapeHtml } from "./escalation";

const NOW = new Date("2026-12-17T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86400000).toISOString();

describe("checkEscalation", () => {
  it("allows a sent invoice older than 72 hours", () => {
    expect(checkEscalation({ status: "sent", created_at: daysAgo(4) }, NOW)).toEqual({ ok: true, count: 0 });
  });

  it("refuses anything that is not an unpaid sent invoice", () => {
    for (const status of ["draft", "paid", "cancelled", "expired", "rejected"]) {
      const check = checkEscalation({ status, created_at: daysAgo(30) }, NOW);
      expect(check).toMatchObject({ ok: false, status: 409 });
    }
  });

  it("makes the worker wait 72 hours and says when", () => {
    const check = checkEscalation({ status: "sent", created_at: daysAgo(1) }, NOW);
    expect(check).toMatchObject({ ok: false, status: 409, next_allowed_at: "2026-12-19T12:00:00.000Z" });
  });

  it("rate-limits to one escalation per 7 days", () => {
    const check = checkEscalation(
      { status: "sent", created_at: daysAgo(30), metadata: { escalated_at: daysAgo(2), escalation_count: 1 } },
      NOW,
    );
    expect(check).toMatchObject({ ok: false, status: 429, next_allowed_at: "2026-12-22T12:00:00.000Z" });
  });

  it("allows the next one after the cooldown and carries the count", () => {
    const check = checkEscalation(
      { status: "sent", created_at: daysAgo(30), metadata: { escalated_at: daysAgo(8), escalation_count: 1 } },
      NOW,
    );
    expect(check).toEqual({ ok: true, count: 1 });
  });

  it("stops after three", () => {
    const check = checkEscalation(
      { status: "sent", created_at: daysAgo(90), metadata: { escalated_at: daysAgo(30), escalation_count: 3 } },
      NOW,
    );
    expect(check).toMatchObject({ ok: false, status: 409 });
  });
});

describe("escalationSchema", () => {
  it("accepts an empty body", () => {
    expect(escalationSchema.safeParse({}).success).toBe(true);
  });
  it("refuses non-http evidence links and oversize notes", () => {
    expect(escalationSchema.safeParse({ evidence_urls: ["javascript:alert(1)"] }).success).toBe(false);
    expect(escalationSchema.safeParse({ note: "x".repeat(2001) }).success).toBe(false);
  });
});

describe("escapeHtml", () => {
  it("escapes markup in a worker's note", () => {
    expect(escapeHtml(`<img src=x onerror="a&b">`)).toBe("&lt;img src=x onerror=&quot;a&amp;b&quot;&gt;");
  });
});
