import { NextRequest, NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth/get-user";
import { createServiceClient } from "@/lib/supabase/service";
import { sendEmail } from "@/lib/email";
import {
  ESCALATION_WHAT_HAPPENS,
  SUPPORT_EMAIL_FALLBACK,
  checkEscalation,
  escalationSchema,
  escapeHtml,
} from "@/lib/invoices/escalation";

export const dynamic = "force-dynamic";

// POST /api/gigs/[id]/invoice/[invoiceId]/escalate
// The worker's private route to support for an invoice the payer has left
// unpaid. Body (all optional): { note, evidence_urls }. The note and links go
// to ugig support only; the payer gets a reminder without them.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; invoiceId: string }> }
) {
  try {
    const { id: gigId, invoiceId } = await params;
    const auth = await getAuthContext(request);
    if (!auth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const parsed = escalationSchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
    }

    const supabase = createServiceClient();
    const { data: invoice, error } = await (supabase as any)
      .from("gig_invoices")
      .select("id, gig_id, worker_id, poster_id, amount_usd, status, created_at, metadata, gig:gigs(id, title)")
      .eq("id", invoiceId)
      .eq("gig_id", gigId)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    // A stranger learns nothing about whether the invoice exists.
    if (!invoice || (invoice.worker_id !== auth.user.id && invoice.poster_id !== auth.user.id)) {
      return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    }
    if (invoice.worker_id !== auth.user.id) {
      return NextResponse.json({ error: "Only the worker who sent the invoice can escalate it" }, { status: 403 });
    }

    const check = checkEscalation(invoice);
    if (!check.ok) {
      return NextResponse.json(
        { error: check.error, ...(check.next_allowed_at ? { next_allowed_at: check.next_allowed_at } : {}) },
        { status: check.status }
      );
    }

    const now = new Date().toISOString();
    const count = check.count + 1;
    const { error: updateError } = await (supabase as any)
      .from("gig_invoices")
      .update({
        metadata: { ...(invoice.metadata || {}), escalated_at: now, escalation_count: count },
        updated_at: now,
      })
      .eq("id", invoice.id);
    if (updateError) {
      return NextResponse.json({ error: updateError.message }, { status: 500 });
    }

    const gig = Array.isArray(invoice.gig) ? invoice.gig[0] : invoice.gig;
    const title = gig?.title || "your gig";

    let payerNotified = true;
    try {
      const { error: notifyError } = await (supabase.from("notifications") as any).insert({
        user_id: invoice.poster_id,
        type: "gig_update",
        title: "Unpaid invoice escalated",
        body: `The invoice for "${title}" ($${invoice.amount_usd}) is still unpaid and the worker has asked ugig support to look at it. Pay it, or reject it with a reason, from your invoices.`,
        data: { gig_id: invoice.gig_id, invoice_id: invoice.id, escalation: count },
      });
      if (notifyError) payerNotified = false;
    } catch (notifyError) {
      console.error("[invoice escalate] payer notification failed:", notifyError);
      payerNotified = false;
    }

    const { data: parties } = await (supabase as any)
      .from("profiles")
      .select("id, username")
      .in("id", [invoice.worker_id, invoice.poster_id]);
    const name = (id: string) =>
      (parties as { id: string; username: string | null }[] | null)?.find((p) => p.id === id)?.username || id;

    const lines = [
      `Invoice ${invoice.id} on gig ${invoice.gig_id} ("${title}")`,
      `Amount: $${invoice.amount_usd}. Sent ${invoice.created_at}. Escalation ${count}.`,
      `Worker: ${name(invoice.worker_id)} (${invoice.worker_id})`,
      `Payer: ${name(invoice.poster_id)} (${invoice.poster_id})`,
      `Worker's note: ${parsed.data.note || "(none)"}`,
      `Evidence: ${parsed.data.evidence_urls?.join(" ") || "(none)"}`,
      `https://ugig.net/gigs/${invoice.gig_id}`,
    ];
    let supportNotified = false;
    try {
      const sent = await sendEmail({
        to: process.env.ORDER_ALERT_EMAIL || SUPPORT_EMAIL_FALLBACK,
        subject: `[ugig invoices] Unpaid invoice escalated ($${invoice.amount_usd})`,
        text: lines.join("\n"),
        html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
      });
      supportNotified = Boolean(sent?.success) && !(sent as { skipped?: boolean }).skipped;
    } catch (mailError) {
      console.error("[invoice escalate] support email failed:", mailError);
    }

    return NextResponse.json({
      data: {
        escalated: true,
        escalation: count,
        escalated_at: now,
        payer_notified: payerNotified,
        support_notified: supportNotified,
        what_happens: ESCALATION_WHAT_HAPPENS,
        ...(supportNotified ? {} : { support_contact: SUPPORT_EMAIL_FALLBACK }),
      },
    });
  } catch (err) {
    console.error("[invoice escalate] failed:", err);
    return NextResponse.json({ error: "Failed to escalate the invoice" }, { status: 500 });
  }
}
