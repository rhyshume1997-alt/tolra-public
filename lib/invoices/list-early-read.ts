/**
 * BOUNDARY (module 4, Invoices): what the Invoices list reads, and that read when it starts before its page is drawn: at the tap or the refresh that opens
 * it (lib/early-read.ts, lib/confirmed-reads.ts), or before any tap (lib/read-ahead.ts).
 * Inputs: the database client, the signed-in company. Outputs: `invoiceListOf`: the rows as the page uses them; `fetchAutoDrafted`: which drafts a
 * delivery note made; `askInvoices`: every invoice, with its guard begun at the same moment; `earlyRead`: the same for the menu, and the newest
 * invoices read ahead into the list's kept copy.
 * Must not change:
 * - the guard (beginModule4Read) begins with the request, wherever it is started, and `land()` is asked by the list alone (use-module4-list.ts);
 * - the newest invoices by themselves are marked `part` whenever there may be more: they are to look at, and no figure is made from them;
 * - what is read ahead goes into the kept copy only: never while the list keeps anything, never when something changed or the person left meanwhile;
 * - an amount is the database's own, never worked out here. A failed read is thrown, never an empty list.
 */
import { takePageRead } from "@/lib/confirmed-reads";
import { toDateInput } from "@/lib/dates";
import type { PageRead } from "@/lib/early-read";
import { fetchAll } from "@/lib/fetch-all";
import { optionalColumn } from "@/lib/invoice-fields";
import { draftKey } from "@/lib/invoice-ref";
import { beginModule4Read, type CachedInvoiceList, fetchInvoiceListRows, INVOICE_PAGE_SIZE, readModule4Cache, writeModule4Cache } from "@/lib/invoices/invoice-cache";
import type { InvoiceBase } from "@/lib/invoices/invoice-model";
import { sincePersonHere } from "@/lib/kept-lists";
import { invoiceStatus } from "@/lib/receivables";
import { supabase } from "@/lib/supabase";

export const INVOICES_PATH = "/invoices";
/** Every invoice of the company: what follows the address only narrows what is shown. */
export const INVOICES_QUESTION = "every invoice";
/** When nothing says how many there are: the second page is asked for with the first. */
const PERHAPS_MORE = 1_001;

type Row = Record<string, unknown>;
type Client = NonNullable<typeof supabase>;
type ListClient = Parameters<typeof fetchInvoiceListRows>[0];

export function invoiceFromRow(invoice: Row): InvoiceBase {
  return {
    id: invoice.id ? String(invoice.id) : undefined,
    date: invoice.invoice_date ? String(invoice.invoice_date).slice(0, 10) : invoice.created_at ? toDateInput(String(invoice.created_at)) : undefined,
    createdAt: invoice.created_at ? String(invoice.created_at) : undefined,
    updatedAt: invoice.updated_at ? String(invoice.updated_at) : undefined,
    dueDate: invoice.due_date ? String(invoice.due_date).slice(0, 10) : undefined,
    taxPoint: invoice.tax_point ? String(invoice.tax_point).slice(0, 10) : undefined,
    terms: invoice.terms ? String(invoice.terms) : undefined,
    quoteRef: invoice.quote_ref ? String(invoice.quote_ref) : undefined,
    customerPo: invoice.customer_po ? String(invoice.customer_po) : undefined,
    jobId: invoice.job_id ? String(invoice.job_id) : undefined,
    carriage: Number(invoice.carriage || 0),
    vatEnabled: invoice.vat_enabled !== false,
    carriageVat: invoice.carriage_vat === true,
    amountPaid: Number(invoice.amount_paid || 0),
    credited: Number(invoice.credited_amount || 0),
    refunded: Number(invoice.refunded_amount || 0),
    paidAt: invoice.paid_at ? String(invoice.paid_at) : undefined,
    // Drafts have no number until issued: a stable key from the id keeps them apart in the list (shown as "Draft, no number yet").
    reference: invoice.invoice_ref ? String(invoice.invoice_ref) : draftKey(String(invoice.id)),
    unnumbered: !invoice.invoice_ref,
    sentAt: invoice.sent_date ? String(invoice.sent_date) : undefined,
    paymentUnverified: invoice.payment_unverified === true,
    paymentClaimedAt: invoice.payment_claimed_at === undefined ? undefined : invoice.payment_claimed_at ? String(invoice.payment_claimed_at) : null,
    customer: String(invoice.customer || ""),
    amount: Number(invoice.total || 0),
    subtotal: invoice.subtotal === null || invoice.subtotal === undefined ? undefined : Number(invoice.subtotal),
    vatAmount: invoice.vat === null || invoice.vat === undefined ? undefined : Number(invoice.vat),
    rawStatus: invoiceStatus(invoice.status as string | null),
    headerLine: invoice.description ? { description: String(invoice.description), quantity: Number(invoice.quantity || 1), unitPrice: Number(invoice.unit_price || 0), vatPct: 20 } : undefined,
    issuerSnapshot: invoice.issuer_snapshot ?? undefined,
    customerSnapshot: invoice.customer_snapshot ?? undefined,
    invoiceNote: optionalColumn(invoice, "invoice_note"),
    deliveryAddress: optionalColumn(invoice, "delivery_address"),
  };
}

/** Invoices drafted when a delivery note went out (059), by invoice id. Never throws: without it a draft only lacks that line. */
export function fetchAutoDrafted(client: Client, signal?: AbortSignal): Promise<Row[]> {
  return fetchAll((from, to) => {
    const page = client.from("invoice_queue_events").select("id, invoice_id, delivery_notes(dn_number)").eq("outcome", "drafted").not("invoice_id", "is", null).order("id").range(from, to);
    return signal ? page.abortSignal(signal) : page;
  }).then(({ rows }) => rows as Row[], () => []);
}

export function invoiceListOf(invoices: Row[], drafted: Row[]): CachedInvoiceList {
  return {
    rows: invoices.map(invoiceFromRow),
    autoDrafted: new Map(drafted.map((row) => {
      const note = row.delivery_notes as { dn_number?: string } | Array<{ dn_number?: string }> | null;
      const ref = Array.isArray(note) ? note[0]?.dn_number : note?.dn_number;
      return [String(row.invoice_id), String(ref ?? "a delivery note")] as const;
    })),
  };
}

/** The newest invoices, one page of the list. */
async function newestInvoices(client: Client, signal: AbortSignal): Promise<CachedInvoiceList> {
  const { rows, truncated } = await fetchInvoiceListRows(client as unknown as ListClient, { signal, pageSize: INVOICE_PAGE_SIZE, maxRows: INVOICE_PAGE_SIZE });
  const list = invoiceListOf(rows, []);
  return truncated ? { ...list, part: true } : list;
}

export function askInvoices(client: Client, orgId: string | null, signal: AbortSignal) {
  const kept = readModule4Cache<CachedInvoiceList>(orgId, "invoices");
  const { land } = beginModule4Read();
  // Starting a request takes a phone a moment too, so they start in the order they are waited for.
  /** With nothing to show yet, the newest ones first: a small answer, on the screen while the rest is on its way. Never settles when there are no more. */
  const first = kept ? undefined : new Promise<CachedInvoiceList>((resolve) => {
    newestInvoices(client, signal).then((list) => { if (list.part) resolve(list); }, () => {});
  });
  const every = fetchInvoiceListRows(client as unknown as ListClient, { signal, expect: kept && !kept.part ? kept.rows.length : PERHAPS_MORE });
  const answer = Promise.all([every, fetchAutoDrafted(client, signal)]).then(([{ rows, truncated }, drafted]) => ({ ...invoiceListOf(rows, drafted), truncated }));
  return { land, first, answer };
}
export type InvoicesAsk = ReturnType<typeof askInvoices>;

/** The read begun by the tap or the refresh that opened the page, or null: the page then asks itself. */
export const takeInvoices = (owner: string | null): InvoicesAsk | null => takePageRead<InvoicesAsk>(INVOICES_PATH, owner, INVOICES_QUESTION);

const sameRow = (one: InvoiceBase, two: InvoiceBase) => (Object.keys(two) as Array<keyof InvoiceBase>).every((key) => one[key] === two[key] || JSON.stringify(one[key]) === JSON.stringify(two[key]));

/** `shown` itself when the fresh list says exactly the same: nothing is then worked out or drawn again. */
export function sameInvoices(shown: CachedInvoiceList, fresh: CachedInvoiceList): CachedInvoiceList {
  const same = !shown.part && !fresh.part && shown.rows.length === fresh.rows.length && shown.autoDrafted.size === fresh.autoDrafted.size
    && [...fresh.autoDrafted].every(([id, note]) => shown.autoDrafted.get(id) === note)
    && fresh.rows.every((row, i) => sameRow(shown.rows[i], row));
  return same ? shown : fresh;
}

/** The page is for these two views only (components/role-gate). */
const mayOpen = (role: string | null) => role === "admin" || role === "office";

export const earlyRead: PageRead<InvoicesAsk> = {
  question: ({ role }) => (supabase && mayOpen(role) ? INVOICES_QUESTION : null),
  ask: ({ orgId }, signal) => askInvoices(supabase!, orgId, signal),
  ahead: {
    needed: ({ orgId, role }) => supabase !== null && mayOpen(role) && readModule4Cache(orgId, "invoices") === null,
    read: async ({ orgId }, signal) => {
      if (!supabase) return;
      const { land } = beginModule4Read();
      const stillHere = sincePersonHere();
      const list = await newestInvoices(supabase, signal);
      if (signal.aborted || !stillHere() || !land() || readModule4Cache(orgId, "invoices") !== null) return;
      writeModule4Cache(orgId, "invoices", list);
    },
  },
};
