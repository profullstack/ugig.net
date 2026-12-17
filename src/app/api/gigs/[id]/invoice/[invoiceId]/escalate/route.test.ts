import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/auth/get-user", () => ({ getAuthContext: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }));

import { POST } from "./route";
import { getAuthContext } from "@/lib/auth/get-user";
import { createServiceClient } from "@/lib/supabase/service";
import { sendEmail } from "@/lib/email";

const WORKER = "worker-1";
const POSTER = "poster-1";
const OLD = new Date(Date.now() - 10 * 86400000).toISOString();

function invoiceRow(over: Record<string, unknown> = {}) {
  return {
    id: "inv-1",
    gig_id: "gig-1",
    worker_id: WORKER,
    poster_id: POSTER,
    amount_usd: 250,
    status: "sent",
    created_at: OLD,
    metadata: { payment_currency: "usdc_pol" },
    gig: { id: "gig-1", title: "Build a thing" },
    ...over,
  };
}

function service(invoice: unknown) {
  const updateEq = vi.fn().mockResolvedValue({ error: null });
  const update = vi.fn().mockReturnValue({ eq: updateEq });
  const insert = vi.fn().mockResolvedValue({ error: null });
  const client = {
    from: vi.fn((table: string) => {
      if (table === "gig_invoices") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: invoice, error: null }),
          update,
        };
      }
      if (table === "notifications") return { insert };
      return {
        select: vi.fn().mockReturnThis(),
        in: vi.fn().mockResolvedValue({
          data: [{ id: WORKER, username: "worker" }, { id: POSTER, username: "poster" }],
        }),
      };
    }),
  };
  (createServiceClient as any).mockReturnValue(client);
  return { update, insert };
}

function call(body: unknown = {}, userId: string | null = WORKER) {
  (getAuthContext as any).mockResolvedValue(userId ? { user: { id: userId } } : null);
  return POST({ json: async () => body } as any, {
    params: Promise.resolve({ id: "gig-1", invoiceId: "inv-1" }),
  });
}

describe("POST /api/gigs/[id]/invoice/[invoiceId]/escalate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (sendEmail as any).mockResolvedValue({ success: true });
  });

  it("requires auth", async () => {
    service(invoiceRow());
    expect((await call({}, null)).status).toBe(401);
  });

  it("hides the invoice from someone who is not a party to it", async () => {
    const { update } = service(invoiceRow());
    const res = await call({}, "stranger");
    expect(res.status).toBe(404);
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses the payer", async () => {
    const { update } = service(invoiceRow());
    const res = await call({}, POSTER);
    expect(res.status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses a paid invoice", async () => {
    const { update, insert } = service(invoiceRow({ status: "paid" }));
    const res = await call();
    expect(res.status).toBe(409);
    expect(update).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("rate-limits a repeat and says when the next one is allowed", async () => {
    service(invoiceRow({ metadata: { escalated_at: new Date().toISOString(), escalation_count: 1 } }));
    const res = await call();
    expect(res.status).toBe(429);
    expect((await res.json()).next_allowed_at).toBeTruthy();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("records the escalation, reminds the payer and sends support the note", async () => {
    const { update, insert } = service(invoiceRow());
    const res = await call({ note: "Delivered <b>on the 3rd</b>", evidence_urls: ["https://github.com/o/r/pull/1"] });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({ escalated: true, escalation: 1, payer_notified: true, support_notified: true });
    expect(body.data.what_happens).toMatch(/does not hold money/);

    // Existing metadata is kept; only the escalation markers are added.
    const saved = update.mock.calls[0][0].metadata;
    expect(saved).toMatchObject({ payment_currency: "usdc_pol", escalation_count: 1 });
    expect(saved.note).toBeUndefined();

    // The payer's reminder carries neither the note nor the evidence.
    const notification = insert.mock.calls[0][0];
    expect(notification.user_id).toBe(POSTER);
    expect(JSON.stringify(notification)).not.toMatch(/Delivered|github/);

    const mail = (sendEmail as any).mock.calls[0][0];
    expect(mail.text).toMatch(/Delivered <b>on the 3rd<\/b>/);
    expect(mail.html).toMatch(/Delivered &lt;b&gt;on the 3rd/);
    expect(mail.text).toMatch(/github\.com\/o\/r\/pull\/1/);
  });

  it("says so, and gives the contact, when the support email did not go out", async () => {
    service(invoiceRow());
    (sendEmail as any).mockResolvedValue({ success: true, skipped: true });
    const body = await (await call()).json();
    expect(body.data.support_notified).toBe(false);
    expect(body.data.support_contact).toBe("hello@ugig.net");
  });
});
