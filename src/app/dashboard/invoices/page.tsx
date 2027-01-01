import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { InvoicePaymentActions } from "./InvoicePaymentActions";
import { InvoiceCharges } from "./InvoiceCharges";
import { SentInvoiceActions } from "./SentInvoiceActions";
import { PaymentTransactionDetails } from "@/components/payments/PaymentTransactionDetails";
import { BulkPayAccepted } from "./BulkPayAccepted";
import { CoinpayReconnectNotice } from "@/components/gigs/CoinpayReconnectNotice";
import { getStoredCoinpayLinkStates, type CoinpayLinkState } from "@/lib/coinpay-oauth";
import {
  UNPAYABLE_LABEL,
  invoiceUnpayableReason,
  type UnpayableReason,
} from "@/lib/invoices/payability";
import {
  ArrowLeft,
  ExternalLink,
  CheckCircle2,
  Clock,
  Send,
  FileText,
  DollarSign,
} from "lucide-react";

export const metadata = {
  title: "Invoices | ugig.net",
  description: "Send and pay invoices for gigs",
};

type TabKey = "received" | "sent";

type StatusFilter = "all" | "pending" | "accepted" | "paid";

const STATUS_FILTERS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "accepted", label: "Accepted" },
  { key: "paid", label: "Paid" },
];

// Pending = billed and awaiting payment, not yet accepted.
function matchesStatusFilter(inv: InvoiceRow, filter: StatusFilter): boolean {
  switch (filter) {
    case "pending":
      return isAwaitingPayment(inv.status) && !inv.metadata?.accepted_at;
    case "accepted":
      return isAcceptedUnpaid(inv);
    case "paid":
      return inv.status === "paid";
    case "all":
    default:
      return true;
  }
}

interface Counterparty {
  id: string;
  username: string | null;
  full_name: string | null;
  avatar_url: string | null;
}

interface InvoiceRow {
  id: string;
  gig_id: string;
  application_id: string;
  worker_id: string;
  poster_id: string;
  amount_usd: number;
  /** ugig's fee in basis points; 0 on invoices sent before 2027-01-01. */
  platform_fee_bps?: number | null;
  currency: string;
  status: "draft" | "sent" | "paid" | "cancelled" | "expired" | "rejected";
  pay_url: string | null;
  notes: string | null;
  due_date: string | null;
  rejection_reason: string | null;
  coinpay_invoice_id: string | null;
  metadata: {
    payment_address?: string | null;
    amount_crypto?: string | number | null;
    payment_currency?: string | null;
    checkout_url?: string | null;
    expires_at?: string | null;
    replacement_requested_at?: string | null;
    accepted_at?: string | null;
    pr_links?: string[] | null;
    tx_hash?: string | null;
    merchant_tx_hash?: string | null;
    payer_tx_hash?: string | null;
    payer_tx_explorer_url?: string | null;
    paid_at?: string | null;
    merchant_wallet_address?: string | null;
    receiver_payment_currency?: string | null;
  } | null;
  created_at: string;
  gig: { id: string; title: string } | null;
  worker: Counterparty | null;
  poster: Counterparty | null;
  items:
    | {
        id: string;
        description: string | null;
        quantity: number | null;
        unit_price_usd: number | null;
        amount_usd: number;
        link: string | null;
        position: number;
      }[]
    | null;
}

function statusBadge(status: InvoiceRow["status"]) {
  switch (status) {
    case "sent":
      return (
        <Badge className="gap-1 bg-blue-500/10 text-blue-600 border-blue-500/20">
          <Send className="h-3 w-3" /> Awaiting payment
        </Badge>
      );
    case "paid":
      return (
        <Badge className="gap-1 bg-green-500/10 text-green-600 border-green-500/20">
          <CheckCircle2 className="h-3 w-3" /> Paid
        </Badge>
      );
    case "draft":
      return (
        <Badge variant="secondary" className="gap-1">
          <Clock className="h-3 w-3" /> Draft
        </Badge>
      );
    case "cancelled":
      return <Badge variant="secondary">Cancelled</Badge>;
    case "rejected":
      return (
        <Badge className="gap-1 bg-red-500/10 text-red-600 border-red-500/20">
          Rejected
        </Badge>
      );
    case "expired":
      return (
        <Badge className="gap-1 bg-blue-500/10 text-blue-600 border-blue-500/20">
          <Send className="h-3 w-3" /> Awaiting payment
        </Badge>
      );
  }
}

function counterpartyName(c: Counterparty | null): string {
  if (!c) return "Unknown";
  return c.full_name || c.username || "Unknown";
}

function isAwaitingPayment(status: InvoiceRow["status"]) {
  return status === "sent" || status === "expired";
}

// Paid invoices always get a receipt block (even legacy ones with no hash, so
// the payment reference is still reachable). Unpaid ones only get it once a
// transaction has actually been broadcast.
function hasTransactionReceipt(inv: InvoiceRow): boolean {
  if (inv.status === "paid") return true;
  return Boolean(
    inv.metadata?.tx_hash || inv.metadata?.merchant_tx_hash || inv.metadata?.payer_tx_hash
  );
}

// An invoice the payer accepted but hasn't paid yet — the "Accepted" queue.
function isAcceptedUnpaid(inv: InvoiceRow) {
  return Boolean(inv.metadata?.accepted_at) && isAwaitingPayment(inv.status);
}

export default async function InvoicesDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; status?: string }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?redirect=/dashboard/invoices");
  }

  const sp = await searchParams;
  const tab: TabKey = sp.tab === "sent" ? "sent" : "received";
  const statusFilter: StatusFilter = STATUS_FILTERS.some(
    (f) => f.key === sp.status
  )
    ? (sp.status as StatusFilter)
    : "all";

  const { data: invoiceData } = await (supabase as any)
    .from("gig_invoices")
    .select(
      `
      *,
      gig:gigs (id, title),
      worker:profiles!worker_id (id, username, full_name, avatar_url),
      poster:profiles!poster_id (id, username, full_name, avatar_url),
      items:gig_invoice_items (id, description, quantity, unit_price_usd, amount_usd, link, position)
    `
    )
    .or(`worker_id.eq.${user.id},poster_id.eq.${user.id}`)
    .order("created_at", { ascending: false });

  const invoices = (invoiceData || []) as InvoiceRow[];
  const sent = invoices.filter((i) => i.worker_id === user.id);
  const received = invoices.filter((i) => i.poster_id === user.id);
  const accepted = received.filter(isAcceptedUnpaid);

  const totalOwed = received
    .filter((i) => isAwaitingPayment(i.status))
    .reduce((s, i) => s + Number(i.amount_usd || 0), 0);
  const totalAccepted = accepted.reduce(
    (s, i) => s + Number(i.amount_usd || 0),
    0
  );
  const totalEarned = sent
    .filter((i) => i.status === "paid")
    .reduce((s, i) => s + Number(i.amount_usd || 0), 0);
  const totalPendingForMe = sent
    .filter((i) => isAwaitingPayment(i.status))
    .reduce((s, i) => s + Number(i.amount_usd || 0), 0);

  // Which open invoices cannot be paid as things stand, and why. Read from
  // the stored CoinPay links (no provider calls), so a page of 100 invoices is
  // one extra query. A lookup failure just hides the hint.
  let linkStates = new Map<string, CoinpayLinkState>();
  try {
    linkStates = await getStoredCoinpayLinkStates(
      invoices.filter((i) => isAwaitingPayment(i.status)).map((i) => i.worker_id)
    );
  } catch (err) {
    console.error("[invoices dashboard] CoinPay link lookup failed:", err);
  }
  const unpayable = new Map<string, UnpayableReason>();
  for (const inv of invoices) {
    const reason = invoiceUnpayableReason(
      { status: inv.status, metadata: inv.metadata as Record<string, unknown> | null },
      linkStates.get(inv.worker_id) ?? null
    );
    if (reason) unpayable.set(inv.id, reason);
  }
  const myLinkState = linkStates.get(user.id) ?? null;

  const base = tab === "sent" ? sent : received;
  const list = base.filter((i) => matchesStatusFilter(i, statusFilter));

  return (
    <main className="container mx-auto px-4 py-8">
      <div className="max-w-5xl mx-auto">
        <Link
          href="/dashboard"
          className="inline-flex items-center gap-2 text-muted-foreground hover:text-foreground mb-6"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to dashboard
        </Link>

        <div className="mb-6">
          <h1 className="text-3xl font-bold mb-2">Invoices</h1>
          <p className="text-muted-foreground">
            Pay accepted applicants, and track invoices you&apos;ve sent for gigs you worked on.
          </p>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
          <div className="p-5 bg-card rounded-lg border border-border shadow-sm">
            <p className="text-2xl font-bold text-blue-600">${totalOwed.toFixed(2)}</p>
            <p className="text-sm text-muted-foreground mt-1">You owe (unpaid received)</p>
          </div>
          <div className="p-5 bg-card rounded-lg border border-border shadow-sm">
            <p className="text-2xl font-bold text-emerald-600">${totalAccepted.toFixed(2)}</p>
            <p className="text-sm text-muted-foreground mt-1">Accepted — ready to pay</p>
          </div>
          <div className="p-5 bg-card rounded-lg border border-border shadow-sm">
            <p className="text-2xl font-bold text-yellow-600">${totalPendingForMe.toFixed(2)}</p>
            <p className="text-sm text-muted-foreground mt-1">Awaiting payment to you</p>
          </div>
          <div className="p-5 bg-card rounded-lg border border-border shadow-sm">
            <p className="text-2xl font-bold text-green-600">${totalEarned.toFixed(2)}</p>
            <p className="text-sm text-muted-foreground mt-1">Earned (paid invoices)</p>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-border mb-4">
          <Link
            href="/dashboard/invoices?tab=received"
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
              tab === "received"
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            Invoices Received ({received.length})
          </Link>
          <Link
            href="/dashboard/invoices?tab=sent"
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
              tab === "sent"
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            Invoices Sent ({sent.length})
          </Link>
        </div>

        {/* Status filter */}
        <div className="flex flex-wrap gap-2 mb-6">
          {STATUS_FILTERS.map((f) => {
            const count = base.filter((i) => matchesStatusFilter(i, f.key)).length;
            const active = statusFilter === f.key;
            return (
              <Link
                key={f.key}
                href={`/dashboard/invoices?tab=${tab}${f.key === "all" ? "" : `&status=${f.key}`}`}
                className={`rounded-full px-3 py-1 text-sm border transition-colors ${
                  active
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-card text-muted-foreground border-border hover:text-foreground hover:border-foreground/30"
                }`}
              >
                {f.label} ({count})
              </Link>
            );
          })}
        </div>

        {/* Bulk pay — only on the received side, where you're the payer. */}
        {tab === "received" && (
          <BulkPayAccepted
            invoices={accepted.map((i) => ({
              id: i.id,
              label: i.gig?.title
                ? `${counterpartyName(i.worker)} — ${i.gig.title}`
                : counterpartyName(i.worker),
              amountUsd: Number(i.amount_usd || 0),
              payeeId: i.worker?.id ?? "unknown",
              payeeName: counterpartyName(i.worker),
              currency: i.metadata?.payment_currency ?? null,
              amountCrypto: i.metadata?.amount_crypto ?? null,
            }))}
            totalUsd={totalAccepted}
          />
        )}

        {/* Invoice list */}
        <div>
          <h2 className="text-lg font-semibold mb-4">
            {tab === "sent" ? "Invoices you've sent" : "Invoices from workers"}
            {statusFilter !== "all" && (
              <span className="text-muted-foreground font-normal">
                {" · "}
                {STATUS_FILTERS.find((f) => f.key === statusFilter)?.label}
              </span>
            )}
          </h2>

          {list.length === 0 ? (
            <div className="text-center py-12 bg-card rounded-lg border border-border">
              <FileText className="h-10 w-10 mx-auto text-muted-foreground/50 mb-3" />
              <p className="text-muted-foreground mb-1">
                {statusFilter !== "all"
                  ? `No ${STATUS_FILTERS.find((f) => f.key === statusFilter)?.label.toLowerCase()} invoices`
                  : tab === "sent"
                    ? "No invoices sent yet"
                    : "No invoices received yet"}
              </p>
              <p className="text-sm text-muted-foreground">
                {tab === "sent"
                  ? "Once you're accepted on a gig, you can send an invoice from the gig page."
                  : "When a worker bills you (or you initiate a payment), it will appear here."}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {list.map((inv) => {
                const counterparty =
                  tab === "sent" ? inv.poster : inv.worker;
                return (
                  <div
                    key={inv.id}
                    className="p-4 bg-card rounded-lg border border-border shadow-sm hover:shadow-md transition-shadow"
                  >
                    <div className="flex items-start justify-between gap-4 mb-3">
                      <div>
                        <div className="flex items-center gap-2 mb-1">
                          <DollarSign className="h-4 w-4 text-muted-foreground" />
                          <span className="text-lg font-semibold">
                            ${Number(inv.amount_usd).toFixed(2)}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {inv.currency}
                          </span>
                        </div>
                        <p className="text-sm text-muted-foreground">
                          {tab === "sent" ? "To " : "From "}
                          <span className="font-medium text-foreground">
                            {counterpartyName(counterparty)}
                          </span>
                          {inv.gig && (
                            <>
                              {" · "}
                              <Link
                                href={`/gigs/${inv.gig.id}`}
                                className="hover:text-primary inline-flex items-center gap-1"
                              >
                                {inv.gig.title}
                                <ExternalLink className="h-3 w-3" />
                              </Link>
                            </>
                          )}
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        {statusBadge(inv.status)}
                        {isAcceptedUnpaid(inv) && (
                          <span className="rounded bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-600 border border-emerald-500/20">
                            Accepted · will be paid soon
                          </span>
                        )}
                        {unpayable.has(inv.id) && (
                          <span
                            data-testid="unpayable-badge"
                            className="rounded bg-red-500/10 px-2 py-0.5 text-xs text-red-600 border border-red-500/20"
                          >
                            {UNPAYABLE_LABEL[unpayable.get(inv.id)!]}
                          </span>
                        )}
                        {inv.metadata?.replacement_requested_at &&
                          isAwaitingPayment(inv.status) && (
                            <span className="rounded bg-amber-500/10 px-2 py-0.5 text-xs text-amber-600 border border-amber-500/20">
                              New invoice requested
                            </span>
                          )}
                      </div>
                    </div>

                    {inv.notes && (
                      <p className="text-sm text-muted-foreground mb-3">{inv.notes}</p>
                    )}

                    <div className="mb-3">
                      <InvoiceCharges
                        amountUsd={Number(inv.amount_usd)}
                        currency={inv.currency}
                        gigTitle={inv.gig?.title ?? null}
                        items={inv.items}
                        metadata={inv.metadata}
                        platformFeeBps={inv.platform_fee_bps ?? 0}
                        viewer={tab === "sent" ? "worker" : "payer"}
                      />
                    </div>

                    {/* Settlement proof — rendered on both tabs so the client
                        and the worker see the same transaction ids. */}
                    {hasTransactionReceipt(inv) && (
                      <div className="mb-3">
                        <PaymentTransactionDetails
                          metadata={inv.metadata}
                          coinpayInvoiceId={inv.coinpay_invoice_id}
                          paidAt={inv.metadata?.paid_at ?? null}
                        />
                      </div>
                    )}

                    {inv.metadata?.pr_links && inv.metadata.pr_links.length > 0 && (
                      <div className="mb-3 space-y-1">
                        <p className="text-xs font-medium text-muted-foreground">
                          Merged PRs
                        </p>
                        <ul className="space-y-0.5">
                          {inv.metadata.pr_links.map((url) => (
                            <li key={url}>
                              <a
                                href={url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-sm text-primary hover:underline break-all"
                              >
                                <ExternalLink className="h-3 w-3 shrink-0" />
                                {url}
                              </a>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {tab === "sent" && inv.status === "rejected" && (
                      <div className="mb-3 rounded-lg border border-red-500/20 bg-red-500/5 p-3 text-sm text-red-600">
                        <p className="font-medium">The client rejected this invoice.</p>
                        {inv.rejection_reason && (
                          <p className="mt-0.5 text-red-600/80">
                            Reason: {inv.rejection_reason}
                          </p>
                        )}
                      </div>
                    )}

                    {tab === "sent" && unpayable.get(inv.id) === "worker_reconnect" && (
                      <div className="mb-3 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3">
                        <CoinpayReconnectNotice
                          state={myLinkState === "none" ? "none" : "needs_reconnect"}
                          canFix
                        />
                      </div>
                    )}

                    {tab === "sent" && unpayable.get(inv.id) === "missing_wallet" && (
                      <div className="mb-3 rounded-lg border border-red-500/20 bg-red-500/5 p-3 text-sm text-red-600">
                        This invoice has no CoinPay receiving wallet, so the client cannot pay it.
                        Revoke it and send a new one from the gig.
                      </div>
                    )}

                    {tab === "sent" && inv.status === "cancelled" && (
                      <div className="mb-3 rounded-lg border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
                        You revoked this invoice. Resend a corrected one from the gig.
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span>
                        Created {new Date(inv.created_at).toLocaleDateString()}
                        {inv.due_date && (
                          <> · Due {new Date(inv.due_date).toLocaleDateString()}</>
                        )}
                      </span>
                      {tab === "sent" && inv.status === "sent" && inv.pay_url && (
                        <a
                          href={inv.pay_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
                        >
                          <ExternalLink className="h-3 w-3" />
                          View payment link
                        </a>
                      )}
                    </div>

                    {tab !== "sent" && (
                      <div className="mt-3">
                        <InvoicePaymentActions
                          invoiceId={inv.id}
                          gigId={inv.gig_id}
                          applicationId={inv.application_id}
                          amountUsd={Number(inv.amount_usd)}
                          currency={inv.currency}
                          status={inv.status}
                          payUrl={inv.pay_url}
                          notes={inv.notes}
                          dueDate={inv.due_date}
                          metadata={inv.metadata}
                          rejectionReason={inv.rejection_reason}
                          unpayableReason={unpayable.get(inv.id) ?? null}
                        />
                      </div>
                    )}

                    {tab === "sent" && (
                      <SentInvoiceActions
                        invoiceId={inv.id}
                        gigId={inv.gig_id}
                        status={inv.status}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="mt-8 text-center">
          <Link href="/gigs">
            <Button variant="outline">Browse gigs</Button>
          </Link>
        </div>
      </div>
    </main>
  );
}
