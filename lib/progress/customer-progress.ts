/**
 * Customer progress traffic light (read-only). Pure derivation: the records already linked to one customer's work in, the eight stages out:
 * New email, Quote, Follow up, Order, Job, Delivered, Invoice, Paid. Every stage has a colour AND words (and a symbol in the UI).
 * Derived only from existing links: inbound_emails.linked_quote_id, quotes, jobs.quote_id, delivery notes (job_id / job_ref), invoices
 * (job_id / quote_ref), invoices.status / amount_paid, and the quote's outgoing email_history rows. It writes nothing and decides nothing.
 */
import { isCancelledJob } from "@/lib/job-status";

export type StageKey = "email" | "quote" | "followup" | "order" | "job" | "delivered" | "invoice" | "paid";
export type StageColour = "green" | "amber" | "red" | "grey";
export type StageLink = { label: string; href: string };
export type Stage = { key: StageKey; title: string; colour: StageColour; words: string; links: StageLink[] };

export type ProgressInput = {
  emails?: Array<{ id: string }>;
  quote?: { id: string; ref: string | null; status: string | null } | null;
  /** The quote's e-mails Tolra sent (email_history rows), and whether the customer wrote back after the first. */
  sentQuoteEmails?: Array<{ deliveryStatus: string | null }>;
  customerReplied?: boolean;
  jobs?: Array<{ id: string; jobNo: string | null; status: string | null; finishedAt?: string | null }>;
  deliveryNotes?: Array<{ id: string; dnNumber: string | null; status: string | null }>;
  invoices?: Array<{ id: string; ref: string | null; status: string | null; total: number | null; amountPaid: number | null }>;
};

const JOB_DONE = new Set(["complete", "completed", "closed", "despatched", "delivered"]);
const DN_DONE = new Set(["delivered", "signed"]);
const VOID = new Set(["void", "cancelled", "canceled"]);
const low = (v: string | null | undefined) => String(v ?? "").trim().toLowerCase();

export function deriveCustomerProgress(i: ProgressInput): Stage[] {
  const emails = i.emails ?? [];
  const jobs = i.jobs ?? [];
  const dns = i.deliveryNotes ?? [];
  const invoices = (i.invoices ?? []).filter((v) => !VOID.has(low(v.status)));
  const q = i.quote ?? null;
  const sent = i.sentQuoteEmails ?? [];
  const qStatus = low(q?.status);
  const ordered = jobs.length > 0 || qStatus === "accepted" || qStatus === "won";
  const quoteLink: StageLink[] = q ? [{ label: `Quote ${q.ref ?? ""}`.trim(), href: `/quotes?quote=${encodeURIComponent(q.id)}` }] : [];

  const stages: Stage[] = [];
  stages.push(emails.length
    ? { key: "email", title: "New email", colour: "green", words: `${emails.length} e-mail${emails.length === 1 ? "" : "s"} linked`, links: [] }
    : { key: "email", title: "New email", colour: "grey", words: "No e-mail linked", links: [] });

  if (!q) stages.push({ key: "quote", title: "Quote", colour: "grey", words: "No quote yet", links: [] });
  else if (sent.length || ["sent", "accepted", "won"].includes(qStatus)) stages.push({ key: "quote", title: "Quote", colour: "green", words: "Quote sent", links: quoteLink });
  else stages.push({ key: "quote", title: "Quote", colour: "amber", words: "Quote not sent yet", links: quoteLink });

  if (sent.some((m) => m.deliveryStatus === "not_delivered") && !ordered) stages.push({ key: "followup", title: "Follow up", colour: "red", words: "Quote e-mail not delivered", links: quoteLink });
  else if (ordered) stages.push({ key: "followup", title: "Follow up", colour: "grey", words: "Not needed, order received", links: [] });
  else if (i.customerReplied || sent.length > 1) stages.push({ key: "followup", title: "Follow up", colour: "green", words: i.customerReplied ? "Customer replied" : "Follow-up sent", links: quoteLink });
  else if (sent.length === 1) stages.push({ key: "followup", title: "Follow up", colour: "amber", words: "Waiting for a reply", links: quoteLink });
  else stages.push({ key: "followup", title: "Follow up", colour: "grey", words: "Nothing to follow up", links: [] });

  stages.push(ordered
    ? { key: "order", title: "Order", colour: "green", words: "Order received", links: [] }
    : { key: "order", title: "Order", colour: "grey", words: "No order yet", links: [] });

  if (!jobs.length) stages.push({ key: "job", title: "Job", colour: "grey", words: "No job yet", links: [] });
  else {
    // A cancelled job says nothing about the others; when every job is cancelled, that is the state.
    const live = jobs.filter((j) => !isCancelledJob({ status: j.status, finished_at: j.finishedAt }));
    const done = live.length > 0 && live.every((j) => JOB_DONE.has(low(j.status)));
    stages.push({ key: "job", title: "Job", colour: !live.length ? "grey" : done ? "green" : "amber", words: !live.length ? "Job cancelled" : done ? "Job complete" : "Job in progress",
      links: jobs.map((j) => ({ label: `Job ${j.jobNo ?? ""}`.trim(), href: `/jobs/${encodeURIComponent(j.id)}/print` })) });
  }

  if (!dns.length) stages.push({ key: "delivered", title: "Delivered", colour: "grey", words: "Not delivered yet", links: [] });
  else {
    const done = dns.every((d) => DN_DONE.has(low(d.status)));
    stages.push({ key: "delivered", title: "Delivered", colour: done ? "green" : "amber", words: done ? "Delivered" : "Delivery note raised, not yet delivered",
      links: dns.map((d) => ({ label: `Delivery note ${d.dnNumber ?? ""}`.trim(), href: `/delivery-notes/${encodeURIComponent(d.id)}/print` })) });
  }

  const invLinks = invoices.map((v) => ({ label: `Invoice ${v.ref ?? ""}`.trim(), href: "/invoices" }));
  if (!invoices.length) stages.push({ key: "invoice", title: "Invoice", colour: "grey", words: "Not invoiced yet", links: [] });
  else if (invoices.every((v) => low(v.status) === "draft" || low(v.status) === "")) stages.push({ key: "invoice", title: "Invoice", colour: "amber", words: "Invoice drafted, not issued", links: invLinks });
  else stages.push({ key: "invoice", title: "Invoice", colour: "green", words: "Invoice issued", links: invLinks });

  const issued = invoices.filter((v) => low(v.status) !== "draft" && low(v.status) !== "");
  const paid = issued.filter((v) => low(v.status) === "paid");
  const part = issued.some((v) => low(v.status) === "partial" || (Number(v.amountPaid) || 0) > 0);
  if (!issued.length) stages.push({ key: "paid", title: "Paid", colour: "grey", words: "Nothing to pay yet", links: [] });
  else if (paid.length === issued.length) stages.push({ key: "paid", title: "Paid", colour: "green", words: "Paid in full", links: invLinks });
  else if (part || paid.length) stages.push({ key: "paid", title: "Paid", colour: "amber", words: "Part paid", links: invLinks });
  else {
    const overdue = issued.some((v) => low(v.status) === "overdue");
    stages.push({ key: "paid", title: "Paid", colour: overdue ? "red" : "amber", words: overdue ? "Overdue, not paid" : "Awaiting payment", links: invLinks });
  }
  return stages;
}
