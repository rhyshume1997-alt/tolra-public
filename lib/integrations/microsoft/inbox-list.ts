// The Inbox page's data (plan "email to invoice", Track A, A1; module 6). Every e-mail the inbox check stored, with its label (p184's kind),
// filed by sort status, and the one-click actions a person may take on it. Reads under the signed-in person's own session (031's policy: admin
// and office of the company only); the writes are p184's sort_inbound_email (Make RFQ, Ignore, Back to sort) and clear_not_delivered (a
// bounce's "Clear: it was delivered", review #772 M5), which check the role, the second step, support access (and the switch) themselves.
// Inputs: a Supabase client (the browser's), the stored rows. Outputs: InboxRow list, filter options, actions per row, a sort result.
// Must not change: nothing here sends e-mail, sets a price or records money; every action is one a person clicks; NO e-mail is hidden
// (machine mail is listed under its label: Rhys, 7 Dec 2026, "it should still read all emails"); a database message is never shown as is.
import type { SupabaseClient } from "@supabase/supabase-js";

import { missingDbObject, NEEDS_DATABASE_UPDATE } from "@/lib/db-missing";
import { INBOX_KIND_LABELS, isInboxKind, type InboxKind, INBOX_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";
import { invoiceHref } from "@/lib/invoice-link";
import { purchaseOrderHref, quoteHref } from "@/lib/record-link";

export const INBOX_COLUMNS = "id, received_at, from_address, from_name, subject, body_preview, kind, sort_status, rfq_id, linked_quote_id, linked_purchase_order_id, linked_invoice_id, has_attachments, answers_history_id";
/** The newest this many are read; more is said plainly ("showing the newest 500"). */
export const INBOX_LIMIT = 500;

export type SortStatus = "to_sort" | "sorted" | "ignored";
export type SortAction = "make_rfq" | "ignore" | "to_sort";

export type InboxRow = {
  id: string;
  receivedAt: string;
  from: string;
  fromName: string;
  subject: string;
  preview: string;
  /** null for an e-mail stored before p184 (or with the switch off): shown as "Not labelled". */
  kind: InboxKind | null;
  label: string;
  /** null for an e-mail stored before p184: treated as sorted (it already went through 127). */
  sortStatus: SortStatus | null;
  rfqId: string | null;
  quoteId: string | null;
  purchaseOrderId: string | null;
  invoiceId: string | null;
  hasAttachments: boolean;
  /** The sent e-mail this answers (p184), e.g. the invoice e-mail a bounce reports on. */
  answersHistoryId: string | null;
  /** A bounce whose sent e-mail is still marked "Not delivered" by this very bounce: the "Clear: it was delivered" button shows. */
  notDeliveredMark: boolean;
};

/** The label as this page shows it. "unsure" reads "Unsure" here, because "To sort" is already the page's status and its first filter. */
export function inboxLabel(kind: InboxKind): string {
  return kind === "unsure" ? "Unsure" : INBOX_KIND_LABELS[kind];
}

const text = (v: unknown) => (typeof v === "string" ? v : "");
const id = (v: unknown) => (typeof v === "string" && v ? v : null);

/** One stored row, whitelisted. Null when it has no id or date. */
export function toInboxRow(r: Record<string, unknown>): InboxRow | null {
  if (typeof r.id !== "string" || typeof r.received_at !== "string") return null;
  const kind = isInboxKind(r.kind) ? r.kind : null;
  const sort = r.sort_status === "to_sort" || r.sort_status === "sorted" || r.sort_status === "ignored" ? r.sort_status : null;
  return {
    id: r.id, receivedAt: r.received_at, from: text(r.from_address), fromName: text(r.from_name), subject: text(r.subject) || "(no subject)",
    preview: text(r.body_preview).slice(0, 300), kind, label: kind ? inboxLabel(kind) : "Not labelled", sortStatus: sort,
    rfqId: id(r.rfq_id), quoteId: id(r.linked_quote_id), purchaseOrderId: id(r.linked_purchase_order_id), invoiceId: id(r.linked_invoice_id),
    hasAttachments: r.has_attachments === true, answersHistoryId: id(r.answers_history_id), notDeliveredMark: false,
  };
}

/** "to_sort" (the default view), "all", "ignored", or one label. */
export type InboxFilter = "to_sort" | "all" | "ignored" | InboxKind;

export function filterInbox(rows: readonly InboxRow[], filter: InboxFilter): InboxRow[] {
  if (filter === "all") return [...rows];
  if (filter === "to_sort") return rows.filter((r) => r.sortStatus === "to_sort");
  if (filter === "ignored") return rows.filter((r) => r.sortStatus === "ignored");
  return rows.filter((r) => r.kind === filter);
}

/** The filter chips: To sort, All, then every label that has e-mails (in the fixed kinds order), then Ignored; each with its count. */
export function inboxFilterOptions(rows: readonly InboxRow[]): Array<{ value: InboxFilter; label: string; count: number }> {
  const out: Array<{ value: InboxFilter; label: string; count: number }> = [
    { value: "to_sort", label: "To sort", count: filterInbox(rows, "to_sort").length },
    { value: "all", label: "All", count: rows.length },
  ];
  for (const kind of INBOX_KINDS) {
    const count = rows.filter((r) => r.kind === kind).length;
    if (count) out.push({ value: kind, label: inboxLabel(kind), count });
  }
  out.push({ value: "ignored", label: "Ignored", count: filterInbox(rows, "ignored").length });
  return out;
}

export type InboxAction =
  | { type: "open"; label: string; href: string }
  | { type: "sort"; label: string; action: SortAction }
  | { type: "clear_not_delivered"; label: string; historyId: string };

/**
 * What a person can do with one e-mail, in one click. Open the record it is linked to; Make RFQ (any e-mail with no RFQ yet, machine mail
 * included: a person may decide); Ignore (not already ignored); Back to sort (sorted or ignored). Track D and F add their label actions
 * (accept a quote, record a payment, file a supplier invoice) beside these; none acts by itself.
 */
export function inboxActions(row: InboxRow): InboxAction[] {
  const out: InboxAction[] = [];
  if (row.quoteId) out.push({ type: "open", label: "Open quote", href: quoteHref(row.quoteId) });
  if (row.invoiceId) out.push({ type: "open", label: "Open invoice", href: invoiceHref(row.invoiceId) });
  if (row.purchaseOrderId) out.push({ type: "open", label: "Open purchase order", href: purchaseOrderHref(row.purchaseOrderId) });
  if (row.rfqId) out.push({ type: "open", label: "Open RFQ", href: `/rfq?email=${encodeURIComponent(row.id)}` });
  // The one automatic flag (p184): a bounce marked its sent e-mail "Not delivered". A person undoes it in one click.
  if (row.kind === "bounce" && row.notDeliveredMark && row.answersHistoryId) {
    out.push({ type: "clear_not_delivered", label: "Clear: it was delivered", historyId: row.answersHistoryId });
  }
  if (row.sortStatus === null) return out; // stored before p184: nothing to sort
  if (!row.rfqId) out.push({ type: "sort", label: "Make RFQ", action: "make_rfq" });
  if (row.sortStatus !== "ignored") out.push({ type: "sort", label: "Ignore", action: "ignore" });
  if (row.sortStatus !== "to_sort") out.push({ type: "sort", label: "Back to sort", action: "to_sort" });
  return out;
}

export type InboxLoad = { ok: true; rows: InboxRow[]; truncated: boolean } | { ok: false; reason: "needs_update" | "failed" };

/** The newest stored e-mails for the signed-in person's company (RLS decides). Never throws. */
export async function loadInbox(db: SupabaseClient, limit = INBOX_LIMIT): Promise<InboxLoad> {
  try {
    const { data, error } = await db.from("inbound_emails").select(INBOX_COLUMNS).order("received_at", { ascending: false }).order("id").limit(limit + 1);
    if (error) return { ok: false, reason: missingDbObject(error) ? "needs_update" : "failed" };
    const rows = ((data ?? []) as Array<Record<string, unknown>>).map(toInboxRow).filter((r): r is InboxRow => r !== null).slice(0, limit + 1);
    const shown = await withNotDeliveredMarks(db, rows.slice(0, limit));
    return { ok: true, rows: shown, truncated: rows.length > limit };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/** Which bounces still hold their sent e-mail's "Not delivered" mark (that e-mail's bounce_email_id is the bounce). A failed read: none. */
async function withNotDeliveredMarks(db: SupabaseClient, rows: InboxRow[]): Promise<InboxRow[]> {
  const ids = [...new Set(rows.filter((r) => r.kind === "bounce" && r.answersHistoryId).map((r) => r.answersHistoryId!))];
  if (!ids.length) return rows;
  try {
    const { data, error } = await db.from("email_history").select("id, delivery_status, bounce_email_id").in("id", ids);
    if (error || !Array.isArray(data)) return rows;
    const marked = new Map((data as Array<Record<string, unknown>>).filter((h) => h.delivery_status === "not_delivered").map((h) => [String(h.id), h.bounce_email_id]));
    return rows.map((r) => (r.kind === "bounce" && r.answersHistoryId && marked.get(r.answersHistoryId) === r.id ? { ...r, notDeliveredMark: true } : r));
  } catch {
    return rows;
  }
}

export type ClearResult = { ok: true; changed: boolean } | { ok: false; message: string };

/** A person's "Clear: it was delivered" on a sent e-mail a bounce marked (p184's clear_not_delivered). Fixed wording. Never throws. */
export async function clearNotDelivered(db: SupabaseClient, historyId: string): Promise<ClearResult> {
  try {
    const { data, error } = await db.rpc("clear_not_delivered", { p_history: historyId });
    if (error) {
      const e = error as { code?: string; hint?: string; message?: string };
      if (missingDbObject(e)) return { ok: false, message: NEEDS_DATABASE_UPDATE };
      if (e.hint === "support_refused") return { ok: false, message: "Support access can't change e-mails." };
      if (e.code === "42501") return { ok: false, message: "You can't change this. Check your role and your second sign-in step." };
      if (e.code === "P0002") return { ok: false, message: "That sent e-mail is no longer there." };
      return { ok: false, message: "Couldn't clear the mark. Try again." };
    }
    return { ok: true, changed: (data as { changed?: unknown } | null)?.changed === true };
  } catch {
    return { ok: false, message: "Couldn't clear the mark. Try again." };
  }
}

export type SortResult = { ok: true; sortStatus: SortStatus; rfqId: string | null } | { ok: false; message: string };

/** A person's Make RFQ / Ignore / Back to sort (p184's sort_inbound_email). Fixed wording for every refusal. Never throws. */
export async function sortInboxEmail(db: SupabaseClient, emailId: string, action: SortAction): Promise<SortResult> {
  try {
    const { data, error } = await db.rpc("sort_inbound_email", { p_email: emailId, p_action: action });
    if (error) {
      const e = error as { code?: string; hint?: string; message?: string };
      if (missingDbObject(e)) return { ok: false, message: NEEDS_DATABASE_UPDATE };
      if (e.hint === "switch_off") return { ok: false, message: "The inbox is switched off for your company." };
      if (e.hint === "support_refused") return { ok: false, message: "Support access can't sort e-mails." };
      if (e.code === "42501") return { ok: false, message: "You can't sort e-mails. Check your role and your second sign-in step." };
      if (e.code === "P0002") return { ok: false, message: "That e-mail is no longer there." };
      return { ok: false, message: "Couldn't sort the e-mail. Try again." };
    }
    const r = (data ?? {}) as { sort_status?: unknown; rfq_id?: unknown };
    const sortStatus = r.sort_status === "to_sort" || r.sort_status === "sorted" || r.sort_status === "ignored" ? r.sort_status : action === "ignore" ? "ignored" : action === "to_sort" ? "to_sort" : "sorted";
    return { ok: true, sortStatus, rfqId: typeof r.rfq_id === "string" ? r.rfq_id : null };
  } catch {
    return { ok: false, message: "Couldn't sort the e-mail. Try again." };
  }
}
