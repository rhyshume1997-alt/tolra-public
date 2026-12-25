/**
 * Reads the rows behind the dashboard's "Needs attention" list (rules: lib/attention-items). It uses the signed-in person's own
 * client, so row level security scopes every read to their company and role; nothing here widens access. Each read fails on its
 * own: a failed read gives null for that input, which shows "couldn't load" for those sections only, never a blank dashboard.
 * Only the tables the role's rules need are read (workshop and viewer never touch quotes, invoices, purchase orders).
 * Records archived by hand (record_archive_state): draft invoices and quotes so archived are left out of their rules. If that list can't be
 * read, those sections fail; a count that might include archived records is never shown. Must not change: read only, the records keep their status.
 * `shared`: reads the dashboard has already asked for (the jobs still in play, the archived ids), so they are not asked for twice. The rules pick
 * the rows they count, so a wider list of jobs gives the same sections. Left out, this file asks for them itself.
 * Lists are asked for newest first, then by id: the database answers that from its index. The rules sort what they show, so the order changes nothing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { type AttentionInput, type AttentionRole, buildAttention, rulesForRole } from "@/lib/attention-items";
import { loadActiveJobs } from "@/lib/dashboard/active-jobs";
import { loadArchivedIds } from "@/lib/dashboard/archived-ids";
import { toDateInput } from "@/lib/dates";
import { missingDbObject } from "@/lib/db-features";
import { fetchAll } from "@/lib/fetch-all";
import { isOpenDraft } from "@/lib/open-drafts";
import { invoiceStatus } from "@/lib/receivables";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Page = (from: number, to: number) => PromiseLike<{ data: any; error: unknown }>;

/** All rows of one read, or null when it failed or was cut short (a partial list must not pass as complete). */
async function rowsOf(page: Page): Promise<Record<string, unknown>[] | null> {
  try {
    const { rows, truncated } = await fetchAll(page);
    return truncated ? null : rows;
  } catch (err) {
    console.error(err);
    return null;
  }
}

/** Drafts archived by hand (record_archive_state) are not waiting to issue: Invoicing's drafts line leaves them out, so the dashboard does too. Other invoices are untouched. */
export function withoutArchivedDrafts(rows: Record<string, unknown>[], archivedIds: ReadonlySet<string>): Record<string, unknown>[] {
  return rows.filter((row) => invoiceStatus(row.status as string | null) !== "draft" || isOpenDraft(row.status as string | null, archivedIds.has(String(row.id))));
}

/** Quotes archived by hand, whatever their status, are not waiting for anyone: the Quotes page's Open tab leaves them out, so the two quote rules do too. */
export function withoutArchivedQuotes(rows: Record<string, unknown>[], archivedIds: ReadonlySet<string>): Record<string, unknown>[] {
  return rows.filter((row) => !archivedIds.has(String(row.id)));
}

/** 099's Complete jobs still to despatch or invoice; [] before 099 (the function is missing), null when the read failed. */
export async function unbilledJobsOf(db: SupabaseClient): Promise<Record<string, unknown>[] | null> {
  try {
    const { data, error } = await db.rpc("jobs_awaiting_despatch_or_invoice");
    if (error) {
      if (missingDbObject(error)) return [];
      console.error(error);
      return null;
    }
    return (data ?? []) as Record<string, unknown>[];
  } catch (err) {
    console.error(err);
    return null;
  }
}

/** 117's open Problems with their job; [] before 117 (the table is missing), null when the read failed or was cut short. Oldest reported first. */
export async function jobProblemsOf(db: SupabaseClient): Promise<Record<string, unknown>[] | null> {
  try {
    const { rows, truncated } = await fetchAll((from, to) => db.from("job_problems").select("id, job_id, reason, note, reported_at, jobs(job_no, customer, status, finished_at)").eq("status", "open").order("id").range(from, to));
    return truncated ? null : (rows as Record<string, unknown>[]);
  } catch (err) {
    if (missingDbObject(err as { code?: string | null; message?: string | null })) return [];
    console.error(err);
    return null;
  }
}

/** The delivery notes the two delivery note rules can list (lib/attention-items): still awaiting, or not on an invoice. */
export const DELIVERY_NOTES_FILTER = "invoice_id.is.null,status.eq.awaiting";

export type SharedAttentionReads = {
  jobs?: () => Promise<Record<string, unknown>[] | null>;
  archived?: (recordTable: "quotes" | "invoices") => Promise<ReadonlySet<string> | null>;
};

export async function loadAttention(db: SupabaseClient, role: AttentionRole, shared: SharedAttentionReads = {}) {
  const wanted = new Set(rulesForRole(role).map((rule) => rule.id));
  const need = (...ids: Array<ReturnType<typeof rulesForRole>[number]["id"]>) => ids.some((id) => wanted.has(id));
  const archivedIds = shared.archived ?? ((recordTable: "quotes" | "invoices") => loadArchivedIds(db, recordTable));
  const readJobs = shared.jobs ?? (() => loadActiveJobs(db));
  // invoices.status is nullable and a missing status is a draft (lib/receivables invoiceStatus): .neq("status","paid") alone would drop
  // those rows in SQL (NULL <> 'paid' is not true), so a null-status draft never reached the dashboard.
  const none = Promise.resolve([] as Record<string, unknown>[] | null);
  const nothingArchived: Promise<ReadonlySet<string> | null> = Promise.resolve(new Set<string>());

  const [quotes, archivedQuotes, rfqs, purchaseOrders, jobs, invoices, archivedInvoices, deliveryNotes, unbilledJobs, jobProblems] = await Promise.all([
    need("quotes-expired", "quotes-no-decision")
      ? rowsOf((from, to) => db.from("quotes").select("id, quote_ref, customer, status, valid_until, sent_at").in("status", ["draft", "sent"]).order("created_at", { ascending: false }).order("id").range(from, to))
      : none,
    need("quotes-expired", "quotes-no-decision") ? archivedIds("quotes") : nothingArchived,
    // Each RFQ comes with the ids of the quotes made from it, so only the quotes of these few RFQs are read.
    need("rfqs-clarification")
      ? rowsOf((from, to) => db.from("rfqs").select("id, customer, description, status, created_at, quotes(id)").eq("status", "clarification").order("id").range(from, to))
      : none,
    need("pos-late")
      ? rowsOf((from, to) => db.from("purchase_orders").select("id, po_ref, po_number, supplier, status, expected_delivery, received_at").not("expected_delivery", "is", null).not("status", "in", "(draft,received,cancelled)").is("received_at", null).order("id").range(from, to))
      : none,
    // Both jobs rules pick their own rows out of the jobs still in play (lib/attention-items).
    need("jobs-late", "jobs-inspection") ? readJobs() : none,
    need("invoices-overdue", "invoices-draft")
      ? rowsOf((from, to) => db.from("invoices").select("id, invoice_ref, customer, total, vat, vat_enabled, status, amount_paid, credited_amount, refunded_amount, due_date, payment_unverified, created_at").or("status.is.null,status.neq.paid").order("created_at", { ascending: false }).order("id").range(from, to))
      : none,
    need("invoices-draft") ? archivedIds("invoices") : nothingArchived,
    // The two delivery note rules use only notes still awaiting and notes with no invoice, so notes sent out and already invoiced (nearly all of the
    // history) are not asked for (tests/unit/attention-load-delivery-notes.test.ts: the same sections as from every note).
    need("delivery-awaiting", "delivery-uninvoiced")
      ? rowsOf((from, to) => db.from("delivery_notes").select("id, dn_number, customer, status, invoice_id, delivery_date, created_at, updated_at").in("status", wanted.has("delivery-uninvoiced") ? ["awaiting", "despatched", "delivered", "signed"] : ["awaiting"]).or(DELIVERY_NOTES_FILTER).order("delivery_date", { ascending: false }).order("id").range(from, to))
      : none,
    need("jobs-unbilled") ? unbilledJobsOf(db) : none,
    need("jobs-problems") ? jobProblemsOf(db) : none,
  ]);
  // Either read failing gives null ("couldn't load"), never a list that might include archived invoices or quotes.
  const invoiceRows = invoices && archivedInvoices ? withoutArchivedDrafts(invoices, archivedInvoices) : null;
  const quoteRows = quotes && archivedQuotes ? withoutArchivedQuotes(quotes, archivedQuotes) : null;
  const input: AttentionInput = {
    quotes: quoteRows, rfqs, purchaseOrders, lateJobs: jobs, finishedJobs: jobs, invoices: invoiceRows, deliveryNotes, unbilledJobs, jobProblems,
    quotedRfqIds: rfqs ? rfqs.filter((row) => Array.isArray(row.quotes) && row.quotes.length > 0).map((row) => String(row.id)) : null,
  };
  return buildAttention(input, role, toDateInput(new Date()));
}
