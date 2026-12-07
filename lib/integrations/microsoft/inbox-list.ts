// The Inbox page's data (plan "email to invoice", Track A, A1; module 6). Every e-mail the inbox check stored, with its label (p184's kind),
// filed by sort status, and the one-click actions a person may take on it. Reads under the signed-in person's own session (031's policy: admin
// and office of the company only); the writes are p184's sort_inbound_email (Make RFQ, Ignore, Back to sort) and clear_not_delivered (a
// bounce's "Clear: it was delivered", review #772 M5), which check the role, the second step, support access (and the switch) themselves.
// Each view is read from the database on its own (review #775 M1): To sort is its own query with a high cap (every e-mail is kept, so a
// busy inbox passes any fixed "newest N" within days, and an unsorted PO must never drop off); the other views are read a page at a time
// (newest first, "Show older" reads the next page by a received_at/id cursor); each chip's count is the database's own count.
// Inputs: a Supabase client (the browser's), the stored rows. Outputs: InboxRow list, filter counts, actions per row, a sort result.
// Must not change: nothing here sends e-mail, sets a price or records money; every action is one a person clicks; NO e-mail is hidden
// (machine mail is listed under its label: Rhys, 7 Dec 2026, "it should still read all emails"); a database message is never shown as is.
import type { SupabaseClient } from "@supabase/supabase-js";

import { missingDbObject, NEEDS_DATABASE_UPDATE } from "@/lib/db-missing";
import { INBOX_KIND_LABELS, isInboxKind, type InboxKind, INBOX_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";
import { invoiceHref } from "@/lib/invoice-link";
import { purchaseOrderHref, quoteHref, rfqHref } from "@/lib/record-link";

export const INBOX_COLUMNS = "id, received_at, from_address, from_name, subject, body_preview, kind, sort_status, rfq_id, linked_quote_id, linked_purchase_order_id, linked_invoice_id, has_attachments, answers_history_id";
/** One page of All, Ignored or a label; "Show older" reads the next. */
export const INBOX_PAGE = 100;
/** To sort is read up to this many at once (oldest waiting mail is never cut off silently: past it, "Show older" reads on). */
export const TO_SORT_CAP = 2000;
/**
 * The most rows one request asks for (review #775 RM1). PostgREST caps every response at max_rows (1000 in supabase/config.toml and on
 * hosted projects) WITHOUT an error, so a view read in one request past that would look complete and drop its oldest mail. Asking for
 * at most DB_PAGE rows a request keeps every request under the cap, so a short page really is the end. DB_PAGE must stay below
 * max_rows: tests/unit/inbox-page.test.ts reads supabase/config.toml and fails if it does not (review #775 N4).
 */
export const DB_PAGE = 500;
/** How many sent-e-mail ids one "Not delivered" lookup sends (keeps the request's URL short). */
const MARK_BATCH = 100;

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

/** Whether one row belongs in a view (after a sort, a row that left the view is taken off the screen). */
export function inFilter(row: InboxRow, filter: InboxFilter): boolean {
  if (filter === "all") return true;
  if (filter === "to_sort") return row.sortStatus === "to_sort";
  if (filter === "ignored") return row.sortStatus === "ignored";
  return row.kind === filter;
}

export function filterInbox(rows: readonly InboxRow[], filter: InboxFilter): InboxRow[] {
  return rows.filter((r) => inFilter(r, filter));
}

/** The database's count for each view; a count that could not be read is missing (its chip shows no number). */
export type InboxCounts = Partial<Record<InboxFilter, number>>;

/**
 * The filter chips: To sort, All, then every label that has e-mails (in the fixed kinds order), then Ignored; each with the database's
 * count. A label whose count could not be read is still offered (nothing is hidden for want of a count); one counted at 0 is left out.
 */
export function inboxFilterOptions(counts: InboxCounts): Array<{ value: InboxFilter; label: string; count: number | null }> {
  const n = (f: InboxFilter) => (typeof counts[f] === "number" ? counts[f]! : null);
  const out: Array<{ value: InboxFilter; label: string; count: number | null }> = [
    { value: "to_sort", label: "To sort", count: n("to_sort") },
    { value: "all", label: "All", count: n("all") },
  ];
  for (const kind of INBOX_KINDS) if (n(kind) !== 0) out.push({ value: kind, label: inboxLabel(kind), count: n(kind) });
  out.push({ value: "ignored", label: "Ignored", count: n("ignored") });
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
  if (row.rfqId) out.push({ type: "open", label: "Open RFQ", href: rfqHref(row.rfqId) });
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

/** Where the next page starts: the last row shown (newest first, ties by id). */
export type InboxCursor = { receivedAt: string; id: string };
export type InboxLoad = { ok: true; rows: InboxRow[]; more: boolean; cursor: InboxCursor | null } | { ok: false; reason: "needs_update" | "failed" };

type Query = {
  eq: (c: string, v: string) => Query; or: (f: string) => Query; order: (c: string, o?: { ascending: boolean }) => Query;
  limit: (n: number) => PromiseLike<{ data: unknown; error: unknown }>;
};

type Head = { eq: (c: string, v: string) => Head } & PromiseLike<{ count: number | null; error: unknown }>;

/** The filter a view puts on inbound_emails (All: none). */
function withFilter<Q extends { eq: (c: string, v: string) => Q }>(q: Q, filter: InboxFilter): Q {
  if (filter === "all") return q;
  if (filter === "to_sort" || filter === "ignored") return q.eq("sort_status", filter);
  return q.eq("kind", filter);
}

/** PostgREST's "after this row" for newest-first, ties by id. Quoted, so a timestamp's ':' '.' '+' are read as one value; a cursor with a quote is refused. */
export function olderThan(c: InboxCursor): string | null {
  if (/["\\,()]/.test(c.receivedAt) || !/^[0-9a-f-]{1,64}$/i.test(c.id)) return null;
  return `received_at.lt."${c.receivedAt}",and(received_at.eq."${c.receivedAt}",id.gt.${c.id})`;
}

/**
 * One view of the signed-in person's company's stored e-mails (RLS decides), newest first: To sort up to TO_SORT_CAP at once, the others
 * INBOX_PAGE at a time; `before` reads the page after that row. `more` says there are older ones. Read DB_PAGE rows a request by the
 * same received_at/id cursor (review #775 RM1), so the server's row cap can never cut a view short silently. Never throws.
 */
export async function loadInbox(db: SupabaseClient, filter: InboxFilter = "to_sort", opts: { before?: InboxCursor | null; limit?: number } = {}): Promise<InboxLoad> {
  const limit = opts.limit ?? (filter === "to_sort" ? TO_SORT_CAP : INBOX_PAGE);
  try {
    const want = limit + 1; // one more than shown: says whether there are older ones
    const raw: Array<Record<string, unknown>> = [];
    let from: InboxCursor | null = opts.before ?? null;
    while (raw.length < want) {
      let q = withFilter(db.from("inbound_emails").select(INBOX_COLUMNS) as unknown as Query, filter);
      if (from) {
        const after = olderThan(from);
        if (!after) return { ok: false, reason: "failed" };
        q = q.or(after);
      }
      const ask = Math.min(DB_PAGE, want - raw.length);
      const { data, error } = await q.order("received_at", { ascending: false }).order("id").limit(ask);
      if (error) return { ok: false, reason: missingDbObject(error as { code?: string; message?: string }) ? "needs_update" : "failed" };
      const page = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
      raw.push(...page);
      if (page.length < ask) break; // the end of the view
      const last = page[page.length - 1];
      if (typeof last.received_at !== "string" || typeof last.id !== "string") return { ok: false, reason: "failed" };
      from = { receivedAt: last.received_at, id: last.id };
    }
    const rows = raw.map(toInboxRow).filter((r): r is InboxRow => r !== null);
    const shown = await withNotDeliveredMarks(db, rows.slice(0, limit));
    const last = shown[shown.length - 1];
    return { ok: true, rows: shown, more: rows.length > limit, cursor: last ? { receivedAt: last.receivedAt, id: last.id } : null };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/** The database's count for every chip (To sort, All, Ignored, each label), read in parallel. A failed count is left out. Never throws. */
export async function countInbox(db: SupabaseClient): Promise<InboxCounts> {
  const filters: InboxFilter[] = ["to_sort", "all", "ignored", ...INBOX_KINDS];
  const counts: InboxCounts = {};
  await Promise.all(filters.map(async (f) => {
    try {
      const head = db.from("inbound_emails").select("id", { count: "exact", head: true }) as unknown as Head;
      const { count, error } = await withFilter(head, f);
      if (!error && typeof count === "number") counts[f] = count;
    } catch {
      // left out: the chip shows no number
    }
  }));
  return counts;
}

/** Which bounces still hold their sent e-mail's "Not delivered" mark (that e-mail's bounce_email_id is the bounce). A failed read: none. */
async function withNotDeliveredMarks(db: SupabaseClient, rows: InboxRow[]): Promise<InboxRow[]> {
  const ids = [...new Set(rows.filter((r) => r.kind === "bounce" && r.answersHistoryId).map((r) => r.answersHistoryId!))];
  if (!ids.length) return rows;
  try {
    const found: Array<Record<string, unknown>> = [];
    for (let i = 0; i < ids.length; i += MARK_BATCH) {
      const { data, error } = await db.from("email_history").select("id, delivery_status, bounce_email_id").in("id", ids.slice(i, i + MARK_BATCH));
      if (error || !Array.isArray(data)) return rows;
      found.push(...(data as Array<Record<string, unknown>>));
    }
    const marked = new Map(found.filter((h) => h.delivery_status === "not_delivered").map((h) => [String(h.id), h.bounce_email_id]));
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
