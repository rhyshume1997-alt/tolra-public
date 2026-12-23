/**
 * BOUNDARY (module 7, Shell: quick search, the Ctrl+K palette). The categories, who gets each, and the reads.
 * Inputs: what was typed, the company this page works in (the session's, a support session's included), which pages open for this person
 * (`canOpen`: lib/use-destinations, the same rule as the menu, Page access and Settings > Menu included), and the signed-in browser client.
 * Outputs: at most RESULTS_PER_CATEGORY results a category, each with the page it opens, and the names of the categories that could not be read.
 * Must not change: a category whose page the person can't open is never queried; every read names the company as well as relying on row level
 * security; no column holding a price, a value or a total is ever asked for; what was typed only ever goes in through `anyColumnLike` and
 * `anyColumnIs`; a record whose number is exactly what was typed is always found and comes first, however many newer ones contain it.
 * It reads only, keeps nothing in memory, and one category failing never hides the others.
 */
import { MIN_QUERY, normaliseQuery } from "@/lib/global-search";
import { invoiceHref } from "@/lib/invoice-link";
import { jobHref } from "@/lib/job-link";
import { customerHref, deliveryNoteHref, purchaseOrderHref, quoteHref, salesOrderHref } from "@/lib/record-link";

export { MIN_QUERY, normaliseQuery };
export const RESULTS_PER_CATEGORY = 6;
export const QUICK_SEARCH_DEBOUNCE_MS = 250;
/** A category that takes longer than this is reported as not loaded, not waited for. */
export const CATEGORY_TIMEOUT_MS = 6000;

export type CategoryKey = "invoices" | "quotes" | "jobs" | "sales_orders" | "purchase_orders" | "delivery_notes" | "customers" | "suppliers";
type Row = Record<string, unknown>;
export type QuickCategory = {
  /** Also the table's name. */
  key: CategoryKey;
  label: string;
  /** The page the results open: the category exists for a person only while this page does. */
  page: string;
  /** Asked for. Never a price, a value or a total. */
  columns: string;
  /** Looked in. */
  matches: readonly string[];
  /** Those of them that hold the record's own number: an exact one comes first. Absent: these records have no number. */
  numbers?: readonly string[];
  order: { column: string; ascending: boolean };
  title: (row: Row) => string;
  detail: (row: Row) => string;
  /** The record's own link. Absent: that page can't open one record from its address, so the result opens the page (`opensList`). */
  record?: (row: Row) => string;
};

const text = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const clip = (value: string, max = 80) => (value.length > max ? `${value.slice(0, max - 1)}\u2026` : value);
const joined = (...parts: string[]) => parts.filter(Boolean).join(" \u00b7 ");
const id = (row: Row) => text(row.id);
const customer = (row: Row) => text(row.customer);
const NEWEST = { column: "created_at", ascending: false };
const BY_NAME = { column: "name", ascending: true };

export const QUICK_CATEGORIES: readonly QuickCategory[] = [
  { key: "invoices", label: "Invoices", page: "/invoices", columns: "id, invoice_ref, customer", matches: ["invoice_ref", "customer"], numbers: ["invoice_ref"], order: NEWEST, title: (row) => text(row.invoice_ref) || "Draft invoice", detail: customer, record: (row) => invoiceHref(id(row)) },
  { key: "quotes", label: "Quotes", page: "/quotes", columns: "id, quote_ref, customer", matches: ["quote_ref", "customer"], numbers: ["quote_ref"], order: NEWEST, title: (row) => text(row.quote_ref) || "Quote", detail: customer, record: (row) => quoteHref(id(row)) },
  { key: "jobs", label: "Jobs", page: "/jobs", columns: "id, job_no, customer, description", matches: ["job_no", "customer", "description"], numbers: ["job_no"], order: NEWEST, title: (row) => text(row.job_no) || "Job", detail: (row) => joined(customer(row), clip(text(row.description))), record: (row) => jobHref({ id: id(row), job_no: text(row.job_no) }) },
  { key: "sales_orders", label: "Sales Orders", page: "/sales-orders", columns: "id, so_number, customer", matches: ["so_number", "customer"], numbers: ["so_number"], order: NEWEST, title: (row) => text(row.so_number) || "Sales order", detail: customer, record: (row) => salesOrderHref(id(row)) },
  { key: "purchase_orders", label: "Purchase Orders", page: "/purchase-orders", columns: "id, po_ref, po_number, supplier", matches: ["po_ref", "po_number", "supplier"], numbers: ["po_ref", "po_number"], order: NEWEST, title: (row) => text(row.po_ref) || text(row.po_number) || "Purchase order", detail: (row) => text(row.supplier), record: (row) => purchaseOrderHref(id(row)) },
  { key: "delivery_notes", label: "Delivery Notes", page: "/delivery-notes", columns: "id, dn_number, customer", matches: ["dn_number", "customer"], numbers: ["dn_number"], order: NEWEST, title: (row) => text(row.dn_number) || "Delivery note", detail: customer, record: (row) => deliveryNoteHref(id(row)) },
  { key: "customers", label: "Customers", page: "/customers", columns: "id, name", matches: ["name"], order: BY_NAME, title: (row) => text(row.name) || "Customer", detail: () => "", record: (row) => customerHref(id(row)) },
  { key: "suppliers", label: "Suppliers", page: "/suppliers", columns: "id, name", matches: ["name"], order: BY_NAME, title: (row) => text(row.name) || "Supplier", detail: () => "" },
];

export type QuickResult = { id: string; title: string; detail: string; href: string; opensList: boolean };
export type QuickGroup = { key: CategoryKey; label: string; results: QuickResult[] };
export type QuickAnswer = {
  /** Only categories with something found, in the order above. */
  groups: QuickGroup[];
  /** The categories that could not be read, by the name on screen. */
  failed: string[];
  /** Nothing at all could be read. */
  allFailed: boolean;
};

/** The categories this person gets: those whose page opens for them, in the view they are working in. */
export function openCategories(canOpen: (href: string) => boolean): QuickCategory[] {
  return QUICK_CATEGORIES.filter((category) => canOpen(category.page));
}

/**
 * What was typed, as the value of a PostgREST `ilike` inside `or(...)`. Two layers: backslash, % and _ mean something to ILIKE, so each is
 * escaped and matched as itself; then the value is quoted, so a comma, a bracket, a full stop or a colon is only text, with the quote mark and
 * the backslash escaped inside the quotes. PostgREST reads * as % and has no escape for it, so a * matches any one character.
 */
export function quotedContains(term: string): string {
  return quoted(`%${literal(term)}%`);
}
const literal = (term: string) => term.replace(/[\\%_]/g, "\\$&").replace(/\*/g, "_");
const quoted = (pattern: string) => `"${pattern.replace(/[\\"]/g, "\\$&")}"`;

/** The `or(...)` filter: any of these columns holds what was typed. */
export function anyColumnLike(columns: readonly string[], term: string): string {
  const value = quotedContains(term);
  return columns.map((column) => `${column}.ilike.${value}`).join(",");
}

/** The same, but the column holds nothing else: capitals or not, exactly what was typed. */
export function anyColumnIs(columns: readonly string[], term: string): string {
  const value = quoted(literal(term));
  return columns.map((column) => `${column}.ilike.${value}`).join(",");
}

type Reply = { data: unknown; error: unknown };
/** The part of the Supabase client used here (a test stands in for it). */
export type QuickQuery = PromiseLike<Reply> & {
  select(columns: string): QuickQuery;
  eq(column: string, value: string): QuickQuery;
  or(filter: string): QuickQuery;
  order(column: string, options: { ascending: boolean }): QuickQuery;
  limit(count: number): QuickQuery;
  abortSignal(signal: AbortSignal): QuickQuery;
};
export type QuickClient = { from(table: string): QuickQuery };

async function readCategory(client: QuickClient, organizationId: string, term: string, category: QuickCategory, signal: AbortSignal): Promise<QuickResult[]> {
  const read = async (filter: string): Promise<Row[]> => {
    const { data, error } = await client.from(category.key).select(category.columns)
      .eq("organization_id", organizationId)
      .or(filter)
      .order(category.order.column, { ascending: category.order.ascending })
      .limit(RESULTS_PER_CATEGORY)
      .abortSignal(signal);
    if (error) throw error;
    return (Array.isArray(data) ? (data as Row[]) : []).filter((row) => id(row));
  };
  const { numbers = [] } = category;
  const containing = await read(anyColumnLike(category.matches, term));
  // Fewer than the limit: these are all there are, an exact number among them. A full page may have left it out, so it is asked for by itself.
  const exact = numbers.length && containing.length >= RESULTS_PER_CATEGORY ? await read(anyColumnIs(numbers, term)) : [];
  const rows = [...new Map([...exact, ...containing].map((row) => [id(row), row])).values()];
  const isExact = (row: Row) => numbers.some((column) => text(row[column]).toLowerCase() === term.toLowerCase());
  return [...rows.filter(isExact), ...rows.filter((row) => !isExact(row))].slice(0, RESULTS_PER_CATEGORY).map((row) => ({
    id: id(row), title: category.title(row), detail: category.detail(row), href: category.record?.(row) ?? category.page, opensList: !category.record,
  }));
}

function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("quick search timed out")), CATEGORY_TIMEOUT_MS); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Looks in every category given, side by side. Under MIN_QUERY characters, or with no company or no category, nothing is read. */
export async function runQuickSearch(client: QuickClient, organizationId: string | null | undefined, typed: string, categories: readonly QuickCategory[], signal: AbortSignal): Promise<QuickAnswer> {
  const term = normaliseQuery(typed);
  const answer: QuickAnswer = { groups: [], failed: [], allFailed: false };
  if (term.length < MIN_QUERY || !organizationId || !categories.length) return answer;
  const settled = await Promise.allSettled(categories.map((category) => inTime(readCategory(client, organizationId, term, category, signal))));
  settled.forEach((outcome, index) => {
    const { key, label } = categories[index];
    if (outcome.status === "rejected") answer.failed.push(label);
    else if (outcome.value.length) answer.groups.push({ key, label, results: outcome.value });
  });
  answer.allFailed = answer.failed.length === categories.length;
  return answer;
}
