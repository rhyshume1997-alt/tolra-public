"use client";

/**
 * Customer progress traffic light, read-only: New email, Quote, Follow up, Order, Job, Delivered, Invoice, Paid. Each stage has a colour,
 * a symbol and words (never colour alone) and links to the existing record. Mounted on the quote, the job worksheet and the invoice detail.
 * Reads existing tables under the person's own session (company RLS) and shows nothing if a read fails. Writes and sends nothing.
 * The derivation is lib/progress/customer-progress.ts.
 */
import { useEffect, useState } from "react";
import Link from "next/link";

import { useEmailLinksChanged } from "@/lib/email/unlink-inbound-email";
import { deriveCustomerProgress, type ProgressInput, type Stage, type StageColour } from "@/lib/progress/customer-progress";
import { supabase } from "@/lib/supabase";

type Db = NonNullable<typeof supabase>;
type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => (v == null || v === "" ? null : Number(v));

/** Reads the records tied to one quote / job / invoice and returns the derivation input, or null when nothing can be tied together. */
async function readProgress(db: Db, from: { quoteId?: string; jobId?: string; invoiceId?: string }): Promise<ProgressInput | null> {
  let quoteId = from.quoteId ?? null;
  let quoteRef: string | null = null;
  const jobIds = new Set<string>(from.jobId ? [from.jobId] : []);
  const invoiceIds = new Set<string>(from.invoiceId ? [from.invoiceId] : []);
  if (from.jobId) {
    const r = await db.from("jobs").select("quote_id").eq("id", from.jobId).maybeSingle();
    if (r.error) return null;
    quoteId = quoteId ?? str((r.data as Row | null)?.quote_id);
  }
  if (from.invoiceId) {
    const r = await db.from("invoices").select("job_id, quote_ref").eq("id", from.invoiceId).maybeSingle();
    if (r.error) return null;
    const inv = r.data as Row | null;
    if (inv?.job_id) jobIds.add(String(inv.job_id));
    quoteRef = str(inv?.quote_ref);
    if (!quoteId && inv?.job_id) {
      const j = await db.from("jobs").select("quote_id").eq("id", String(inv.job_id)).maybeSingle();
      quoteId = str((j.data as Row | null)?.quote_id);
    }
    if (!quoteId && quoteRef) {
      const q = await db.from("quotes").select("id").eq("quote_ref", quoteRef).limit(1);
      quoteId = str((q.data as Row[] | null)?.[0]?.id);
    }
  }
  let quote: ProgressInput["quote"] = null;
  if (quoteId) {
    const q = await db.from("quotes").select("id, quote_ref, status").eq("id", quoteId).maybeSingle();
    if (q.error) return null;
    const row = q.data as Row | null;
    if (row) { quote = { id: String(row.id), ref: str(row.quote_ref), status: str(row.status) }; quoteRef = quote.ref ?? quoteRef; }
    const js = await db.from("jobs").select("id").eq("quote_id", quoteId);
    for (const j of (js.data ?? []) as Row[]) jobIds.add(String(j.id));
  }
  const ids = [...jobIds];
  const [jobs, dns, invByJob, invByRef, invOwn, mails, sent] = await Promise.all([
    ids.length ? db.from("jobs").select("id, job_no, status, finished_at").in("id", ids) : null,
    ids.length ? db.from("delivery_notes").select("id, dn_number, status").in("job_id", ids) : null,
    ids.length ? db.from("invoices").select("id, invoice_ref, status, total, amount_paid").in("job_id", ids) : null,
    quoteRef ? db.from("invoices").select("id, invoice_ref, status, total, amount_paid").eq("quote_ref", quoteRef) : null,
    invoiceIds.size ? db.from("invoices").select("id, invoice_ref, status, total, amount_paid").in("id", [...invoiceIds]) : null,
    quoteId ? db.from("inbound_emails").select("id, received_at, kind").eq("linked_quote_id", quoteId) : null,
    quoteId ? db.from("email_history").select("status, delivery_status, drafted_at").eq("related_to_type", "quote").eq("related_to_id", quoteId).eq("status", "sent_via_system") : null,
  ]);
  const list = (r: { data: unknown; error: unknown } | null): Row[] => (r && !r.error ? ((r.data ?? []) as Row[]) : []);
  const invoices = new Map<string, Row>();
  for (const r of [...list(invByJob), ...list(invByRef), ...list(invOwn)]) invoices.set(String(r.id), r);
  // delivery_status exists only after database update 184: when that read fails, read the sent mails without it.
  let sentRows = list(sent);
  if (sent?.error && quoteId) sentRows = list(await db.from("email_history").select("status, drafted_at").eq("related_to_type", "quote").eq("related_to_id", quoteId).eq("status", "sent_via_system"));
  const firstSent = Math.min(...sentRows.map((m) => Date.parse(String(m.drafted_at))).filter(Number.isFinite));
  const inbound = list(mails);
  if (!quote && !jobIds.size && !invoices.size) return null;
  return {
    emails: inbound.map((m) => ({ id: String(m.id) })),
    quote,
    sentQuoteEmails: sentRows.map((m) => ({ deliveryStatus: str(m.delivery_status) })),
    customerReplied: Number.isFinite(firstSent) && inbound.some((m) => m.kind !== "bounce" && Date.parse(String(m.received_at)) > firstSent),
    jobs: list(jobs).map((j) => ({ id: String(j.id), jobNo: str(j.job_no), status: str(j.status), finishedAt: str(j.finished_at) })),
    deliveryNotes: list(dns).map((d) => ({ id: String(d.id), dnNumber: str(d.dn_number), status: str(d.status) })),
    invoices: [...invoices.values()].map((v) => ({ id: String(v.id), ref: str(v.invoice_ref), status: str(v.status), total: num(v.total), amountPaid: num(v.amount_paid) })),
  };
}

const COLOUR: Record<StageColour, { box: string; mark: string; name: string }> = {
  green: { box: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100", mark: "✓", name: "Done" },
  amber: { box: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100", mark: "…", name: "In progress" },
  red: { box: "border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-100", mark: "!", name: "Needs attention" },
  grey: { box: "border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200", mark: "–", name: "Not started" },
};

/** The stages as a list (pure display; also used by the loader below). */
export function CustomerProgressView({ stages }: { stages: Stage[] }) {
  return (
    <section aria-label="Customer progress" className="rounded-lg border p-3">
      <h3 className="mb-2 text-sm font-semibold">Customer progress</h3>
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        {stages.map((s) => {
          const c = COLOUR[s.colour];
          return (
            <li key={s.key} className={`min-w-0 rounded-md border p-2 text-xs ${c.box}`}>
              <span className="block font-semibold"><span aria-hidden="true">{c.mark} </span>{s.title}</span>
              <span className="block break-words">{s.words}</span>
              <span className="sr-only"> ({c.name})</span>
              {s.links.map((l) => <Link key={l.href + l.label} href={l.href} className="mt-1 block break-words underline">{l.label}</Link>)}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function CustomerProgress(props: { quoteId?: string; jobId?: string; invoiceId?: string }) {
  const { quoteId, jobId, invoiceId } = props;
  const [stages, setStages] = useState<Stage[] | null>(null);
  const [tick, setTick] = useState(0);
  useEmailLinksChanged(() => setTick((t) => t + 1));
  useEffect(() => {
    setStages(null);
    if (!supabase) return;
    let live = true;
    readProgress(supabase, { quoteId, jobId, invoiceId })
      .then((input) => { if (live && input) setStages(deriveCustomerProgress(input)); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [quoteId, jobId, invoiceId, tick]);
  return stages ? <CustomerProgressView stages={stages} /> : null;
}
