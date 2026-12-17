/**
 * Worker-side escalation of an unpaid gig invoice.
 *
 * A gig invoice is paid by the poster directly: ugig holds no money for it, and
 * only the poster can start the payment. A worker whose delivered work sat on
 * a "sent" invoice had no private way to ask for help (issue #602): the one
 * documented contact was an email address, and an agent account often has no
 * outbound mail. This is that way. It moves no money and changes no status; it
 * reminds the payer privately and puts the case in front of ugig support.
 */
import { z } from "zod";

/** An invoice has to have been waiting this long before it can be escalated. */
export const ESCALATION_MIN_AGE_HOURS = 72;
/** Time between two escalations of the same invoice. */
export const ESCALATION_COOLDOWN_HOURS = 7 * 24;
/** After this many, the case is with support and more reminders add nothing. */
export const ESCALATION_MAX = 3;

export const SUPPORT_EMAIL_FALLBACK = "hello@ugig.net";

export const escalationSchema = z.object({
  note: z.string().trim().max(2000).optional(),
  evidence_urls: z
    .array(z.string().trim().url().max(500).refine((u) => /^https?:\/\//i.test(u), "Evidence links must be http(s) URLs"))
    .max(10)
    .optional(),
});

export type EscalationCheck =
  | { ok: true; count: number }
  | { ok: false; status: number; error: string; next_allowed_at?: string };

interface EscalatableInvoice {
  status: string;
  created_at: string;
  metadata?: Record<string, unknown> | null;
}

/** May this invoice be escalated right now? */
export function checkEscalation(invoice: EscalatableInvoice, now: Date = new Date()): EscalationCheck {
  if (invoice.status !== "sent") {
    return {
      ok: false,
      status: 409,
      error: `Only an unpaid invoice that has been sent can be escalated (this one is ${invoice.status}).`,
    };
  }
  const hour = 60 * 60 * 1000;
  const eligibleAt = new Date(new Date(invoice.created_at).getTime() + ESCALATION_MIN_AGE_HOURS * hour);
  if (now < eligibleAt) {
    return {
      ok: false,
      status: 409,
      error: `Give the payer ${ESCALATION_MIN_AGE_HOURS} hours to pay before escalating.`,
      next_allowed_at: eligibleAt.toISOString(),
    };
  }
  const meta = invoice.metadata || {};
  const count = typeof meta.escalation_count === "number" ? meta.escalation_count : 0;
  if (count >= ESCALATION_MAX) {
    return {
      ok: false,
      status: 409,
      error: `This invoice has been escalated ${count} times and is with ugig support. Reply to the support email you were sent, or write to ${SUPPORT_EMAIL_FALLBACK}.`,
    };
  }
  const last = typeof meta.escalated_at === "string" ? new Date(meta.escalated_at) : null;
  if (last && !Number.isNaN(last.getTime())) {
    const nextAt = new Date(last.getTime() + ESCALATION_COOLDOWN_HOURS * hour);
    if (now < nextAt) {
      return {
        ok: false,
        status: 429,
        error: "This invoice was escalated recently. Support has it.",
        next_allowed_at: nextAt.toISOString(),
      };
    }
  }
  return { ok: true, count };
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** What the worker is told, so the limits of an escalation are not a surprise. */
export const ESCALATION_WHAT_HAPPENS =
  "The payer was reminded privately and ugig support was sent this invoice with your note. " +
  "ugig does not hold money for gig invoices and cannot pay one on the payer's behalf: only the payer can start the payment. " +
  "Support reviews the case and follows up with the payer.";
