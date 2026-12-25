"use client";

/**
 * Customer progress traffic light, read-only: New email, Quote, Follow up, Order, Job, Delivered, Invoice, Paid. Each stage has a colour,
 * a symbol and words (never colour alone) and links to the existing record. Mounted on the quote, the job worksheet and the invoice detail.
 * Reads existing tables under the person's own session (company RLS) and shows nothing if a read fails. Writes and sends nothing.
 * While it is being read its room is kept, with no stage or colour in it, so what is under it doesn't move when it arrives.
 * The derivation is lib/progress/customer-progress.ts.
 */
import { useEffect, useState } from "react";

import { useJobOpening } from "@/components/jobs/job-opening-context";
import { ReadyLink } from "@/components/ui/ready-link";
import { useEmailLinksChanged } from "@/lib/email/unlink-inbound-email";
import type { JobOpening } from "@/lib/jobs/job-opening";
import { deriveCustomerProgress, type ProgressInput, type Stage, type StageColour } from "@/lib/progress/customer-progress";
import { supabase } from "@/lib/supabase";

type Db = NonNullable<typeof supabase>;
type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => (v == null || v === "" ? null : Number(v));

const JOB = "id, quote_id, job_no, status, finished_at";
const INVOICE = "id, invoice_ref, status, total, amount_paid";

type From = { quoteId?: string; jobId?: string; invoiceId?: string; invoiceJobId?: string | null };

/**
 * Reads the records tied to one quote / job / invoice and returns the derivation input, or null when nothing can be tied together. Reads that
 * don't need each other's answer are asked for together. `invoiceJobId` (the job the open invoice was for when it was listed) only lets its
 * job be asked for early: what the invoice says now decides. `opening`: on a job's worksheet, the reads its panels share (lib/jobs/job-opening).
 */
export async function readProgress(db: Db, from: From, opening?: Pick<JobOpening, "row" | "invoices"> | null): Promise<ProgressInput | null> {
  let quoteId = from.quoteId ?? null;
  let quoteRef: string | null = null;
  const jobIds = new Set<string>(from.jobId ? [from.jobId] : []);
  /** What was read of each job on the way to its quote, and of the open invoice. */
  const jobRows = new Map<string, Row>();
  let own: Row | null = null;
  if (from.jobId) {
    const r = await (opening ? opening.row() : db.from("jobs").select(JOB).eq("id", from.jobId).maybeSingle());
    if (r.error) return null;
    const job = r.data as Row | null;
    if (job) jobRows.set(from.jobId, job);
    quoteId = quoteId ?? str(job?.quote_id);
  }
  if (from.invoiceId) {
    const quoteOfJob = (id: string) => db.from("jobs").select(JOB).eq("id", id).maybeSingle();
    const [r, early] = await Promise.all([
      db.from("invoices").select(`${INVOICE}, job_id, quote_ref`).eq("id", from.invoiceId).maybeSingle(),
      from.invoiceJobId ? quoteOfJob(from.invoiceJobId) : null,
    ]);
    if (r.error) return null;
    const inv = r.data as Row | null;
    own = inv;
    if (inv?.job_id) jobIds.add(String(inv.job_id));
    quoteRef = str(inv?.quote_ref);
    if (!quoteId && inv?.job_id) {
      const j = early && String(inv.job_id) === from.invoiceJobId ? early : await quoteOfJob(String(inv.job_id));
      const job = j.data as Row | null;
      if (job && !j.error) jobRows.set(String(inv.job_id), job);
      quoteId = str(job?.quote_id);
    }
    if (!quoteId && quoteRef) {
      const q = await db.from("quotes").select("id").eq("quote_ref", quoteRef).limit(1);
      quoteId = str((q.data as Row[] | null)?.[0]?.id);
    }
  }
  let quote: ProgressInput["quote"] = null;
  if (quoteId) {
    const [q, js] = await Promise.all([
      db.from("quotes").select("id, quote_ref, status").eq("id", quoteId).maybeSingle(),
      db.from("jobs").select(JOB).eq("quote_id", quoteId),
    ]);
    if (q.error) return null;
    const row = q.data as Row | null;
    if (row) { quote = { id: String(row.id), ref: str(row.quote_ref), status: str(row.status) }; quoteRef = quote.ref ?? quoteRef; }
    for (const j of (js.data ?? []) as Row[]) { jobIds.add(String(j.id)); jobRows.set(String(j.id), j); }
  }
  const ids = [...jobIds];
  const unread = ids.filter((id) => !jobRows.has(id));
  const [jobs, dns, invByJob, invByRef, mails, sent] = await Promise.all([
    unread.length ? db.from("jobs").select(JOB).in("id", unread) : null,
    ids.length ? db.from("delivery_notes").select("id, dn_number, status").in("job_id", ids) : null,
    opening && ids.length === 1 && ids[0] === from.jobId ? opening.invoices().then(({ rows }) => ({ data: rows, error: null }), (error: unknown) => ({ data: null, error }))
      : ids.length ? db.from("invoices").select(INVOICE).in("job_id", ids) : null,
    quoteRef ? db.from("invoices").select(INVOICE).eq("quote_ref", quoteRef) : null,
    quoteId ? db.from("inbound_emails").select("id, received_at, kind").eq("linked_quote_id", quoteId) : null,
    quoteId ? db.from("email_history").select("status, delivery_status, drafted_at").eq("related_to_type", "quote").eq("related_to_id", quoteId).eq("status", "sent_via_system") : null,
  ]);
  const list = (r: { data: unknown; error: unknown } | null): Row[] => (r && !r.error ? ((r.data ?? []) as Row[]) : []);
  const invoices = new Map<string, Row>();
  for (const r of [...list(invByJob), ...list(invByRef)]) invoices.set(String(r.id), r);
  if (own && !invoices.has(String(own.id))) invoices.set(String(own.id), own);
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
    jobs: [...ids.map((id) => jobRows.get(id)).filter((job): job is Row => Boolean(job)), ...list(jobs)].map((j) => ({ id: String(j.id), jobNo: str(j.job_no), status: str(j.status), finishedAt: str(j.finished_at) })),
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
              {s.links.map((l) => <ReadyLink key={l.href + l.label} href={l.href} className="mt-1 block break-words underline">{l.label}</ReadyLink>)}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The stages' usual height each: those that link to a record are a line taller. */
const ROOM: readonly boolean[] = [false, true, false, false, true, false, true, false];

function CustomerProgressRoom() {
  return (
    <div data-testid="customer-progress-room" className="rounded-lg border p-3">
      <p className="mb-2 text-sm font-semibold">Customer progress</p>
      <div aria-hidden className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        {ROOM.map((linked, i) => <div key={i} className={`rounded-md border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-900 ${linked ? "h-[4.375rem]" : "h-[3.125rem]"}`} />)}
      </div>
    </div>
  );
}

/** `wait`: something above it is read first; only its room shows, and nothing is asked for yet. */
export function CustomerProgress({ quoteId, jobId, invoiceId, invoiceJobId, wait = false }: From & { wait?: boolean }) {
  const [stages, setStages] = useState<Stage[] | "none" | null>(null);
  const [tick, setTick] = useState(0);
  const opening = useJobOpening(jobId);
  useEmailLinksChanged(() => setTick((t) => t + 1));
  useEffect(() => {
    setStages(null);
    if (wait) return;
    if (!supabase) { setStages("none"); return; }
    let live = true;
    readProgress(supabase, { quoteId, jobId, invoiceId, invoiceJobId }, opening)
      .then((input) => { if (live) setStages(input ? deriveCustomerProgress(input) : "none"); })
      .catch(() => { if (live) setStages("none"); });
    return () => { live = false; };
  }, [quoteId, jobId, invoiceId, invoiceJobId, tick, opening, wait]);
  if (stages === "none") return null;
  return stages ? <CustomerProgressView stages={stages} /> : <CustomerProgressRoom />;
}
