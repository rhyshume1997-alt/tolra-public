/**
 * BOUNDARY (module 4, Invoices): one customer's statement of account, read through the signed-in person's own session.
 * Inputs: the caller's database client, their company and a customer id. Outputs: customerStatement, the e-mail draft for Approvals (also re-read
 * when that draft is approved), and customerStatementDocument, the figures of the statement PDF with a version that changes when any of them does.
 * Must not change: another company's customer is "not found"; an invoice is the customer's by the app's same-name rule (nameKey: any capitals, any
 * spaces at the ends), and two customers with one such name are refused; anything that can't be read or checked stops the statement; the draft's
 * recordId make-up (drafts already waiting in Approvals are compared with it); a statement sent with its PDF has a recordId of its own
 * (STATEMENT_PDF_PREFIX, lib/email/statement-pdf-draft), which Approvals refuses, as a draft can't hold the PDF; nothing here writes or sends.
 */
import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/lib/fetch-all";
import { nameKey } from "@/lib/list-lookup";
import { fromPence, gbp, toPence } from "@/lib/money";
import { toDateInput } from "@/lib/dates";
import { cleanAddress } from "@/lib/email/send-company-email";
import { STATEMENT_PDF_PREFIX } from "@/lib/email/statement-pdf-draft";
import {
  STATEMENT_INVOICE_COLUMNS, StatementError, type StatementFigures, type StatementInvoice, type StatementInvoiceRow,
  statementFigures, statementFileName, statementInvoices, statementTotalPence,
} from "@/lib/invoices/customer-statement-figures";

export const STATEMENT_PREFIX = "customer_statement:";

type StatementCustomer = { id: string; name: string; email: string | null; address?: string | null };

async function readCustomer(db: SupabaseClient, org: string, customerId: string): Promise<StatementCustomer> {
  const { data: customer, error } = await db.from("customers").select("id, organization_id, name, email, address").eq("id", customerId).eq("organization_id", org).maybeSingle();
  if (error || !customer) throw new StatementError("Customer not found.", 404);
  return customer as StatementCustomer;
}

/**
 * An ilike pattern that finds every spelling of a name nameKey calls the same, and some it doesn't: the rows are narrowed with nameKey afterwards.
 * The name's own wildcards are escaped; anything but plain letters is left open, as the database and nameKey may fold its capitals differently.
 */
const namePattern = (name: string) => `%${name.trim().replace(/[\\%_]/g, "\\$&").replace(/[^\x20-\x7e]+/g, "%")}%`;

/** The customer's invoices still to be paid and their unallocated credit. Refuses a name two customers share: invoices are held by name. */
async function readAccount(db: SupabaseClient, org: string, customer: StatementCustomer): Promise<{ invoices: StatementInvoice[]; unconfirmed: number; creditPence: number }> {
  const key = nameKey(customer.name);
  const pattern = namePattern(String(customer.name ?? ""));
  const shared = "More than one customer has this name, or it could not be checked. Resolve it before making a statement.";
  const names = await fetchAll((from, to) => db.from("customers").select("id, name").eq("organization_id", org).ilike("name", pattern).order("id").range(from, to))
    .catch(() => { throw new StatementError(shared); });
  if (!key || names.truncated || names.rows.filter((row) => nameKey(row.name) === key).length !== 1) throw new StatementError(shared);
  const { rows: found, truncated } = await fetchAll((from, to) => db.from("invoices")
    .select(STATEMENT_INVOICE_COLUMNS)
    .eq("organization_id", org).ilike("customer", pattern).order("id").range(from, to));
  if (truncated) throw new StatementError("Too many invoices to make a complete statement. Nothing was drafted.");
  const rows = (found as Array<Record<string, unknown>>).filter((row) => nameKey(row.customer) === key);
  const { invoices, unconfirmed } = statementInvoices(rows as StatementInvoiceRow[]);
  const { data: credits, error: creditError } = await db.rpc("customer_credit");
  if (creditError || !Array.isArray(credits)) throw new StatementError("Customer credits could not be checked. Nothing was drafted.");
  // customer_credit answers once for each spelling on the invoices: they are all this customer's, as their invoices are.
  const available = credits.filter((r: { customer?: string }) => nameKey(r.customer) === key).map((r: { credit?: unknown }) => Number(r.credit ?? 0));
  if (available.some((credit) => !Number.isFinite(credit) || credit < 0)) throw new StatementError("Customer credit is invalid. Nothing was drafted.");
  return { invoices, unconfirmed, creditPence: available.reduce((sum, credit) => sum + toPence(credit), 0) };
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The e-mail history's name for this statement: how it goes (`prefix`), the customer and a digest of what is owed. */
function statementRecordId(prefix: string, org: string, customerId: string, to: string, invoices: StatementInvoice[], creditPence: number): string {
  const items = invoices.map((r) => ({ id: r.id, reference: r.reference, due: r.due || "No due date", pence: r.balancePence }));
  return `${prefix}${customerId}:${digest([org, customerId, to, items, creditPence])}`;
}

export async function customerStatement(db: SupabaseClient, org: string, customerId: string, today = toDateInput(new Date())) {
  const customer = await readCustomer(db, org, customerId);
  const to = cleanAddress(customer.email);
  if (!to) throw new StatementError("Set a valid email address for this customer first.");
  const { invoices, creditPence } = await readAccount(db, org, customer);
  const recordId = statementRecordId(STATEMENT_PREFIX, org, customer.id, to, invoices, creditPence);
  const text = [`Hello ${customer.name},`, "", `Customer statement as at ${today}`, "", ...invoices.map((r) => `${r.reference} | Due ${r.due || "No due date"} | Outstanding ${gbp(fromPence(r.balancePence), 2)}`),
    invoices.length ? "" : "No confirmed outstanding invoices.", `Total outstanding invoices: ${gbp(fromPence(statementTotalPence(invoices)), 2)}`, `Unallocated credit (shown separately): ${gbp(fromPence(creditPence), 2)}`, "",
    "Unconfirmed imported invoices are not included. Credits shown separately have not been allocated here.", "Please check this statement and contact us if anything is missing."].join("\n");
  if (text.length > 20_000) throw new StatementError("This statement is too long for an email draft. Nothing was drafted.");
  return { to, subject: `Customer statement — ${today}`, text, recordId };
}

export type StatementDocument = {
  figures: StatementFigures;
  filename: string;
  /** A digest of the company, the customer and every figure: printed into the PDF's own details, so a PDF of other figures or another customer is refused. */
  version: string;
};

/** The statement PDF's figures. A customer without an e-mail address can still be given one (it is downloaded, or sent to the team). */
export async function customerStatementDocument(db: SupabaseClient, org: string, customerId: string, today = toDateInput(new Date())): Promise<StatementDocument & { recordId: string }> {
  const customer = await readCustomer(db, org, customerId);
  const email = cleanAddress(customer.email) ?? "";
  const { invoices, unconfirmed, creditPence } = await readAccount(db, org, customer);
  const figures = statementFigures({ customerId: customer.id, customer: customer.name, address: customer.address ?? "", email, asAt: today, invoices, creditPence, unconfirmed });
  return { figures, filename: statementFileName(customer.name, today), version: digest([org, figures]), recordId: statementRecordId(STATEMENT_PDF_PREFIX, org, customer.id, email, invoices, creditPence) };
}
