"use client";

/**
 * BOUNDARY (module 5, Customers): customer directory reads, saves, archive filtering, and document-only name discovery.
 * Inputs: Supabase client / injected test readers and customer records.
 * Outputs: saved customer records, merged known customers, and picker options.
 * Must not change: customer pickers (`fetchPickerCustomers`) stay strictly on saved customers without scanning document tables;
 * optimistic concurrency on `updated_at` and fail-closed archive reads remain intact; pickers opened together share one read for the
 * page's company while it is on its way, and nothing is kept once it is in; one customer found by name (`resolveCustomer`, the address and
 * e-mail documents are printed and sent with) is always read fresh.
 */

import { databaseHas073, missingDbObject } from "@/lib/db-features";
import { DEMO_MODE } from "@/lib/demo";
import { invalidateDirectoryCache } from "@/lib/directory-cache";
import { countIfUnsure, fetchAll } from "@/lib/fetch-all";
import { keptList } from "@/lib/kept-lists";
import { currentPageCompany } from "@/lib/page-company";
import { supabase } from "@/lib/supabase";
import { getCurrentOrganizationId } from "@/lib/supabase-business";
import { ValidationError, customerSchema, parseOrThrow } from "@/lib/validation/schemas";

export type CustomerRecord = {
  id?: string;
  name: string;
  contactName: string;
  email: string;
  phone: string;
  address: string;
  notes: string;
  /** Mobile number (migration 073). undefined: not read (the database has no such column yet), so it is never sent on save. */
  mobile?: string;
  /**
   * New jobs for this customer are traceable (ISO 9001 8.5.2, migration 082: material cert no. and heat/cast no. before an inspection
   * pass). undefined: not read (the database has no such column yet), so it is never sent on save.
   */
  traceableDefault?: boolean;
  /**
   * The row's version as read (customers.updated_at, moved by the database on every change, 037). A save of a record read with it
   * changes the row only if nobody has changed it since (optimistic concurrency); undefined (a new customer): no check.
   */
  updatedAt?: string;
};

type CustomerDbRow = {
  id: string;
  name: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  mobile?: string | null;
  updated_at?: string | null;
  traceable_default?: boolean | null;
};

const CUSTOMER_COLUMNS = "id, name, contact_name, email, phone, address, notes, updated_at";
/** With migration 073's mobile. Before 073 a read with it fails as a missing column, and the customers are read without it. */
const CUSTOMER_COLUMNS_073 = `${CUSTOMER_COLUMNS}, mobile`;
/** With migration 082's traceable default too: everything a customer record holds, in one read. */
const CUSTOMER_COLUMNS_082 = `${CUSTOMER_COLUMNS_073}, traceable_default`;

export const TRACEABLE_NEEDS_UPDATE = "Traceable can't be saved yet: the database update that adds it hasn't been applied. Nothing was changed.";

/** A save of a customer someone else changed after it was read (E6): nothing is written; the form reloads the list. */
export const CUSTOMER_CHANGED = "Someone else changed this customer while you were editing, so nothing was saved. The list has been reloaded: open the customer again and make your change.";

export const MOBILE_NEEDS_UPDATE = "The mobile number can't be saved yet: the database update that adds it hasn't been applied. Nothing was changed.";

// Generic placeholder customers for demo mode only. JNR's real test customers live in the demo data module and are
// loaded lazily by loadDemoCustomers() so they never ship in the production bundle.
export const DEMO_CUSTOMERS: CustomerRecord[] = [
  "Aerospace Components Ltd",
  "Defence Manufacturing Co",
  "Precision Engineering Group",
  "Industrial Systems Ltd",
  "Marine Engineering Co",
  "Construction Services Ltd",
].map((name) => ({ name, contactName: "", email: "", phone: "", address: "", notes: "" }));

/** Demo mode only: JNR's real test customers followed by the placeholder ones. Returns [] outside demo mode. */
export async function loadDemoCustomers(): Promise<CustomerRecord[]> {
  if (!DEMO_MODE) return [];
  const m = await import("@/lib/jnr-test-data");
  return [...m.JNR_TEST_CUSTOMERS, ...DEMO_CUSTOMERS];
}

function toCustomerRecord(row: CustomerDbRow): CustomerRecord {
  return {
    id: row.id,
    name: row.name,
    contactName: row.contact_name || "",
    email: row.email || "",
    phone: row.phone || "",
    address: row.address || "",
    notes: row.notes || "",
    ...(Object.prototype.hasOwnProperty.call(row, "mobile") ? { mobile: row.mobile || "" } : {}),
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
    ...(Object.prototype.hasOwnProperty.call(row, "traceable_default") ? { traceableDefault: Boolean(row.traceable_default) } : {}),
  };
}

type CustomerRows = { data: unknown[] | null; error: { code?: string; message?: string } | null };
type CustomerPage = PromiseLike<{ data: Record<string, unknown>[] | null; error: unknown }>;
type CustomerOrder = { order: (column: string) => PromiseLike<CustomerRows> & { order?: (column: string) => { range: (from: number, to: number) => CustomerPage } } };
/** The reads the customer list needs (an injected client keeps it testable). With `order().order().range()`, the list is read in pages. */
export type CustomerReader = {
  from: (table: "customers") => { select: (columns: string, options?: { count: "exact" }) => CustomerOrder & { ilike?: (column: string, pattern: string) => CustomerOrder } };
};

/** Every row (or every row whose name is like `pattern`), past the API's 1,000-row cap (lib/fetch-all, ordered by name then id), when the client can page; else one read. */
async function readAllCustomerRows(client: CustomerReader, columns: string, pattern?: string): Promise<CustomerRows> {
  const from = (count?: { count: "exact" }): CustomerOrder => {
    const all = client.from("customers").select(columns, count);
    return pattern === undefined ? all : all.ilike!("name", pattern);
  };
  const query = from().order("name");
  if (typeof query.order !== "function") return await query;
  try {
    const { rows } = await fetchAll((start, end) => from(countIfUnsure(start)).order("name").order!("id").range(start, end));
    return { data: rows, error: null };
  } catch (err) {
    return { data: null, error: (err ?? { message: "error" }) as CustomerRows["error"] };
  }
}

/**
 * Every customer, with the mobile when the database has it (`has073`, from the cached databaseHas073 probe): before 073 the list is
 * read without it, so no request fails. If the column is missing anyway (the probe was wrong, or the update was rolled back) the
 * list is read again without it, never an error for that.
 */
export async function readCustomers(client: CustomerReader, has073 = true, pattern?: string): Promise<CustomerRecord[]> {
  if (!has073) {
    const { data, error } = await readAllCustomerRows(client, CUSTOMER_COLUMNS, pattern);
    if (error) throw error;
    return (data || []).map((row) => toCustomerRecord(row as CustomerDbRow));
  }
  const withMobile = await readAllCustomerRows(client, CUSTOMER_COLUMNS_073, pattern);
  if (!withMobile.error) return (withMobile.data || []).map((row) => toCustomerRecord(row as CustomerDbRow));
  if (!missingDbObject(withMobile.error)) throw withMobile.error;
  const without = await readAllCustomerRows(client, CUSTOMER_COLUMNS, pattern);
  if (without.error) throw without.error;
  return (without.data || []).map((row) => toCustomerRecord(row as CustomerDbRow));
}

/** The row written on save. The mobile is included only when it was read (or the form offered it): never a blank over a real one. */
export function customerPayload(customer: CustomerRecord, organizationId: string | null) {
  return {
    organization_id: organizationId,
    name: customer.name.trim(),
    contact_name: customer.contactName.trim() || null,
    email: customer.email.trim() || null,
    phone: customer.phone.trim() || null,
    address: customer.address.trim() || null,
    notes: customer.notes.trim() || null,
    ...(customer.mobile === undefined ? {} : { mobile: customer.mobile.trim() || null }),
    ...(customer.traceableDefault === undefined ? {} : { traceable_default: customer.traceableDefault }),
  };
}

/** The reads the traceable defaults need (an injected client keeps it testable). */
export type TraceableReader = {
  from: (table: "customers") => { select: (columns: string) => PromiseLike<{ data: unknown[] | null; error: { code?: string; message?: string } | null }> };
};

async function readTraceableDefaultsMap(client: TraceableReader): Promise<Map<string, boolean> | null> {
  const { data, error } = await client.from("customers").select("id, traceable_default");
  if (error) {
    if (missingDbObject(error)) return null;
    throw error;
  }
  return new Map((data ?? []).map((row) => [String((row as { id: unknown }).id), Boolean((row as { traceable_default?: unknown }).traceable_default)]));
}

function applyTraceableDefaults(customers: CustomerRecord[], byId: Map<string, boolean> | null): CustomerRecord[] {
  if (!byId) return customers;
  return customers.map((customer) => (customer.id && byId.has(customer.id) ? { ...customer, traceableDefault: byId.get(customer.id) } : customer));
}

/**
 * Each customer's traceable default (migration 082) added to the records. Before 082 (a missing column) the records are returned as
 * they were, without it; any other failure is thrown.
 */
export async function withTraceableDefaults(client: TraceableReader, customers: CustomerRecord[]): Promise<CustomerRecord[]> {
  return applyTraceableDefaults(customers, await readTraceableDefaultsMap(client));
}

/**
 * Every customer (or those whose name is like `pattern`) with everything a record holds. A database without 073 or 082 refuses the full
 * column list: the customers are then read as they were before each, the traceable defaults on their own. Any other failure is thrown.
 */
async function readCustomerRecords(pattern?: string, client = supabase): Promise<CustomerRecord[]> {
  if (!client) throw new Error("Supabase is not configured.");
  const everything = await readAllCustomerRows(client as unknown as CustomerReader, CUSTOMER_COLUMNS_082, pattern);
  if (!everything.error) return (everything.data || []).map((row) => toCustomerRecord(row as CustomerDbRow));
  if (!missingDbObject(everything.error)) throw everything.error;
  const has073 = await databaseHas073();
  const [customers, traceable] = await Promise.all([
    readCustomers(client as unknown as CustomerReader, has073, pattern),
    readTraceableDefaultsMap(client as unknown as TraceableReader),
  ]);
  return applyTraceableDefaults(customers, traceable);
}

/** Throws when Supabase is unavailable so callers can show the demo-data banner. */
export async function fetchCustomers(): Promise<CustomerRecord[]> {
  return readCustomerRecords();
}

/** The same with a client that may be stopped (lib/customers/early-read.ts). */
export const readAllCustomers = (client: NonNullable<typeof supabase>): Promise<CustomerRecord[]> => readCustomerRecords(undefined, client);

/** The reads the archived customers need (an injected client keeps it testable). */
export type ArchivedCustomerReader = {
  from: (table: "record_archive_state") => { select: (columns: string) => { eq: (column: string, value: string) => { eq: (column: string, value: string) => { order: (column: string) => { range: (from: number, to: number) => PromiseLike<{ data: Record<string, unknown>[] | null; error: unknown }> } } } } };
};

/**
 * The ids of the customers archived by hand (migration 100: record_archive_state, Archive on the Customers page), every row page by
 * page. Before 100 there are none (the table holds no customers' rows), so this reads an empty set. Fails closed: an error, or no
 * data with no error, throws; only a real empty answer means nothing is archived (never an unfiltered list for the pickers).
 */
export async function readArchivedCustomerIds(client: ArchivedCustomerReader): Promise<Set<string>> {
  const { rows } = await fetchAll(async (from, to) => {
    const { data, error } = await client.from("record_archive_state").select("record_id").eq("record_table", "customers").eq("state", "archived").order("record_id").range(from, to);
    if (error) throw error;
    if (data === null || data === undefined) throw new Error("The archived customers could not be read (no data returned).");
    return { data, error: null };
  }, { maxRows: Number.MAX_SAFE_INTEGER });
  return new Set(rows.map((row) => String(row.record_id)));
}

/** The customers a new document may pick: every saved customer that isn't archived. Pure. */
export function withoutArchived<C extends { id?: string }>(customers: C[], archived: ReadonlySet<string>): C[] {
  return customers.filter((customer) => !customer.id || !archived.has(customer.id));
}

async function readPickerCustomers(): Promise<CustomerRecord[]> {
  const [customers, archived] = await Promise.all([fetchCustomers(), readArchivedCustomerIds(supabase as unknown as ArchivedCustomerReader)]);
  return withoutArchived(customers, archived);
}

/** The pickers' read that is on its way, and the company this page was opened for when it began. */
let pickerRead: { company: string; read: Promise<CustomerRecord[]> } | null = null;
keptList(() => { pickerRead = null; });

/**
 * The customer pickers' list (new documents): saved customers less the archived ones. Fails closed: if the archive choices can't
 * be read this throws (the picker then offers no customer, says so and offers Retry), never the whole saved list. Pickers that open while
 * one read is on its way wait for that one; it is let go the moment it settles, and by a saved customer, so the next picker reads afresh.
 */
export async function fetchPickerCustomers(): Promise<CustomerRecord[]> {
  const company = currentPageCompany();
  if (!company) return readPickerCustomers(); // not known whose list it is: never shared
  if (pickerRead?.company === company) return pickerRead.read;
  const mine = { company, read: readPickerCustomers() };
  pickerRead = mine;
  try {
    return await mine.read;
  } finally {
    if (pickerRead === mine) pickerRead = null;
  }
}

/** The picker's names: what `load` returns, or none and `failed` when it throws (fail closed: never a list it couldn't check). */
export async function loadPickerNames(load: () => Promise<CustomerRecord[]>): Promise<{ names: string[]; failed: boolean }> {
  try {
    return { names: (await load()).map((customer) => customer.name), failed: false };
  } catch (err) {
    console.error(err);
    return { names: [], failed: true };
  }
}

/** The picker's options: the names, with the document's own customer first when it isn't among them (an archived one stays shown). */
export function pickerOptions(names: string[], current: string): string[] {
  return current && !names.includes(current) ? [current, ...names] : names;
}

/** A customer shown in the Customers page and the pickers: a saved record, or a name that exists only on documents (`notSaved`). */
export type KnownCustomer = CustomerRecord & { notSaved?: true };

/** The Add customer form's starting values for a customer that has none yet: the name prefilled, the mobile offered once the database has it. */
export function newCustomerDraft(name = "", has073 = false): CustomerRecord {
  return { name, contactName: "", email: "", phone: "", address: "", notes: "", ...(has073 ? { mobile: "" } : {}) };
}

/**
 * Inputs: DocumentNameReader client reading customer-bearing document tables.
 * Outputs: discovered customer names, truncation indicator, and explicit list of any failed document sources.
 * Boundary: Module 5 (Customers) only; pickers continue using fetchCustomers() without reading document tables.
 */
/** The tables that hold the customer as text. Admin and office read all of them (the same access as the customers table). */
export const DOCUMENT_TABLES = ["rfqs", "quotes", "sales_orders", "invoices", "jobs", "delivery_notes", "credit_notes"] as const;
export type DocumentCustomerTable = (typeof DOCUMENT_TABLES)[number];

const DOCUMENT_SOURCE_LABELS: Record<DocumentCustomerTable, string> = {
  rfqs: "RFQs",
  quotes: "quotes",
  sales_orders: "sales orders",
  invoices: "invoices",
  jobs: "jobs",
  delivery_notes: "delivery notes",
  credit_notes: "credit notes",
};

/** Formats a user-facing warning when one or more document sources could not be read during customer discovery. */
export function formatFailedCustomerSources(failedSources: readonly string[]): string | undefined {
  if (!failedSources.length) return undefined;
  const labels = failedSources.map((table) =>
    Object.prototype.hasOwnProperty.call(DOCUMENT_SOURCE_LABELS, table)
      ? DOCUMENT_SOURCE_LABELS[table as DocumentCustomerTable]
      : table,
  );
  return `Could not read customer names from ${labels.join(", ")}. Some document-only customers may be missing until you retry.`;
}

type NamePage = PromiseLike<{ data: Record<string, unknown>[] | null; error: unknown }>;
/** The reads the document names need (an injected client keeps it testable). */
export type DocumentNameReader = {
  from: (table: string) => { select: (columns: string) => NameOrder };
};
type NameOrder = { order: (column: string, options?: { ascending: boolean }) => NameOrder & { range: (from: number, to: number) => NamePage } };

/** The large tables' newest-first column: asked for by id alone, the database reads far more than this company's rows. The others are small. */
const NEWEST_BY: Partial<Record<DocumentCustomerTable, string>> = { quotes: "created_at", invoices: "created_at", jobs: "created_at", delivery_notes: "delivery_date" };
const byId = (a: Record<string, unknown>, b: Record<string, unknown>) => (String(a.id) < String(b.id) ? -1 : 1);

/**
 * Saved customers first (as read), then each name found only on documents, once, marked `notSaved`, in name order. Names match as
 * findCustomer does: exact, ignoring case and surrounding spaces. Pure; writes nothing.
 */
export function mergeKnownCustomers(saved: CustomerRecord[], documentNames: Array<string | null | undefined>): KnownCustomer[] {
  const seen = new Set(saved.map((customer) => customer.name.trim().toLowerCase()));
  const extra = new Map<string, string>();
  for (const raw of documentNames) {
    const name = (raw || "").trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key) || extra.has(key)) continue;
    extra.set(key, name);
  }
  const unsaved = [...extra.values()].sort((a, b) => a.localeCompare(b)).map((name): KnownCustomer => ({ name, contactName: "", email: "", phone: "", address: "", notes: "", notSaved: true }));
  return [...saved, ...unsaved];
}

/**
 * Customer names on RFQs, quotes, sales orders, invoices, jobs, delivery notes and credit notes: every row, page by page past the
 * API's 1,000-row cap (lib/fetch-all). A table that can't be read never fails the whole list, but is reported in `failedSources`
 * so the caller can warn that discovery is incomplete. `truncated`: a table reached fetchAll's upper bound (the newest are kept).
 * The names come back in id order whatever order they were read in: of two spellings of one name, mergeKnownCustomers shows the first.
 */
export async function readDocumentCustomerNames(
  client: DocumentNameReader,
): Promise<{ names: string[]; truncated: boolean; failedSources: DocumentCustomerTable[] }> {
  const results = await Promise.all(DOCUMENT_TABLES.map(async (table) => {
    try {
      const newestBy = NEWEST_BY[table];
      const read = () => { const all = client.from(table).select("id, customer"); return (newestBy ? all.order(newestBy, { ascending: false }) : all).order("id"); };
      const { rows, truncated } = await fetchAll((from, to) => read().range(from, to));
      return { table, names: rows.sort(byId).map((row) => String(row.customer ?? "")), truncated, failed: false as const };
    } catch {
      return { table, names: [] as string[], truncated: false, failed: true as const };
    }
  }));
  return {
    names: results.flatMap((result) => result.names),
    truncated: results.some((result) => result.truncated),
    failedSources: results.filter((result) => result.failed).map((result) => result.table),
  };
}

/**
 * The Customers page's list: saved customers plus names that exist only on documents. Only that page reads the documents; every
 * customer picker keeps the saved list (fetchCustomers).
 */
export async function fetchKnownCustomers(): Promise<{
  customers: KnownCustomer[];
  documentNamesTruncated: boolean;
  failedDocumentSources: DocumentCustomerTable[];
}> {
  const [saved, { names, truncated, failedSources }] = await Promise.all([
    fetchCustomers(),
    readDocumentCustomerNames(supabase as unknown as DocumentNameReader),
  ]);
  return {
    customers: mergeKnownCustomers(saved, names),
    documentNamesTruncated: truncated,
    failedDocumentSources: failedSources,
  };
}

/** The writes saveCustomer makes (an injected client keeps it testable). */
type CustomerQuery = PromiseLike<{ data: unknown; error: { code?: string; message?: string; hint?: string } | null }>;
type CustomerSelected = { single: () => CustomerQuery; maybeSingle: () => CustomerQuery };
export type CustomerWriter = {
  from: (table: "customers") => {
    insert: (row: Record<string, unknown>) => { select: (columns: string) => CustomerSelected };
    update: (row: Record<string, unknown>) => { eq: (column: string, value: string) => { eq: (column: string, value: string) => { select: (columns: string) => CustomerSelected }; select: (columns: string) => CustomerSelected } };
  };
};

export async function saveCustomer(customer: CustomerRecord, client: CustomerWriter | null = supabase as unknown as CustomerWriter | null): Promise<CustomerRecord> {
  if (!client) throw new Error("Supabase is not configured.");
  parseOrThrow(customerSchema, { name: customer.name, email: customer.email.trim(), phone: customer.phone, mobile: customer.mobile });
  const organizationId = await getCurrentOrganizationId();
  const payload = customerPayload(customer, organizationId);
  const columns = customer.mobile === undefined ? CUSTOMER_COLUMNS : CUSTOMER_COLUMNS_073;
  // A record read with its version is changed only if the row still has that version (two people editing the same customer: the
  // second save is refused, never written over the first). No row back then means someone changed it in between.
  const byId = customer.id ? client.from("customers").update(payload).eq("id", customer.id) : null;
  const query = !byId
    ? client.from("customers").insert(payload).select(columns).single()
    : customer.updatedAt
      ? byId.eq("updated_at", customer.updatedAt).select(columns).maybeSingle()
      : byId.select(columns).single();
  const { data, error } = await query;
  // Whichever page saved it, the Customers page must not open on its cached copy. Also after an error: a lost reply may have saved.
  invalidateDirectoryCache(organizationId, "customers");
  pickerRead = null; // a picker's read that began before this save may not have the customer: the next picker doesn't wait for that one
  if (!error && !data && byId && customer.updatedAt) throw new ValidationError(CUSTOMER_CHANGED);
  if (error) {
    if (customer.traceableDefault !== undefined && missingDbObject(error) && /traceable/i.test(error.message ?? "")) throw new ValidationError(TRACEABLE_NEEDS_UPDATE);
    if (customer.mobile !== undefined && missingDbObject(error)) throw new ValidationError(MOBILE_NEEDS_UPDATE);
    throw error;
  }
  return toCustomerRecord(data as unknown as CustomerDbRow);
}

/** Finds a customer by exact name, ignoring case and surrounding spaces. No fuzzy or fallback matching. */
export function findCustomer(customers: CustomerRecord[], name: string) {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return undefined;
  return customers.find((customer) => customer.name.trim().toLowerCase() === wanted);
}

/**
 * Like findCustomer, but when several customers share the name the one that isn't archived wins, so a document printed for an active
 * customer never gets an archived namesake's address. With only archived ones (an old document of an archived customer) it is still found.
 */
export function findCustomerPreferActive(customers: CustomerRecord[], name: string, archived: ReadonlySet<string>) {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return undefined;
  const same = customers.filter((customer) => customer.name.trim().toLowerCase() === wanted);
  return same.find((customer) => !customer.id || !archived.has(customer.id)) ?? same[0];
}

/** Customer name followed by the lines of their address, ready for the Quote To / Invoice To / Deliver To blocks. */
export function customerAddressLines(name: string, customer?: CustomerRecord) {
  const address = (customer?.address || "").split(/\r?\n|,\s*/).map((line) => line.trim()).filter(Boolean);
  return [customer?.name || name, ...address].filter(Boolean);
}

/**
 * A database pattern that finds every customer findCustomer could match for this name, and usually no other: the name anywhere in the stored
 * one (a stored name can have spaces round it), its own %, _ and \ taken as they are. Undefined for a name with letters outside plain ASCII:
 * the database and the browser don't always agree on their small and capital forms, so for those the full list is read. Pure.
 */
export function customerNamePattern(name: string): string | undefined {
  const wanted = name.trim();
  return /^[\x20-\x7e]+$/.test(wanted) ? `%${wanted.replace(/[\\%_]/g, "\\$&")}%` : undefined;
}

/** Loads the signed-in organisation's customers this name could be, read fresh each time (demo list only in demo mode when the load fails). */
async function customersForLookup(name: string): Promise<CustomerRecord[]> {
  try {
    return await readCustomerRecords(customerNamePattern(name));
  } catch (err) {
    console.error(err);
    return DEMO_MODE ? loadDemoCustomers() : [];
  }
}

/**
 * Looks the customer up by exact name (case-insensitive). Never throws; undefined when not found. The database only narrows the read down;
 * which customer it is stays findCustomer's rule.
 */
export async function resolveCustomer(name: string): Promise<CustomerRecord | undefined> {
  if (!name.trim()) return undefined;
  const customers = await customersForLookup(name);
  const found = findCustomer(customers, name);
  if (!found || !supabase) return found;
  // Archive choices are read only when another customer has the same name (the one case where which one is used matters).
  const wanted = name.trim().toLowerCase();
  if (customers.filter((customer) => customer.name.trim().toLowerCase() === wanted).length < 2) return found;
  const archived = await readArchivedCustomerIds(supabase as unknown as ArchivedCustomerReader).catch(() => new Set<string>());
  return findCustomerPreferActive(customers, name, archived);
}

/** Returns the customer's printable address lines. Never throws; with no match it is just the name as typed. */
export async function resolveCustomerAddress(name: string): Promise<string[]> {
  return customerAddressLines(name, await resolveCustomer(name));
}
