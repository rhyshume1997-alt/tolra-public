/**
 * BOUNDARY (Module 2 — Jobs): reads what the admin-only "Live job margin" card needs for ONE job. SELECTs only, under the signed-in
 * person's own session (RLS applies; never the service role). Never writes.
 * Inputs: a read client, the job id, the person's active role and hidden sections, `plannedVsActual` (the company's planned-vs-actual switch;
 * OFF by default), `now`.
 * Output: JobMargin (lib/jobs/job-margin.ts), or null — WITHOUT a single query — for any role but admin.
 * Hidden sections are never queried: invoices, purchase-orders, sales-orders and quotes each become "not available" (null input),
 * never an empty list. A failed read THROWS (the card shows an error with Retry); every list is paged with fetchAll and a list that hits
 * its safety cap sets `truncated` (the card says "may be incomplete").
 * `opening` (lib/jobs/job-opening): the reads this opening of the job already makes; the job, its invoices, orders and quote lines are then
 * taken from it instead of being asked for again. A section that is hidden is not asked of it either.
 * Once the job's row is in, the parts that don't need each other are asked for together; only credits wait for their invoices, and rework values for
 * their entries. One part that fails fails all of it, and `truncated` is looked at only when every part is in.
 * Needs migration 124 (purchase_orders.job_id / linked_net): the card checks that before calling this.
 * Actual hours reuse the planned-vs-actual reader, so they are read ONLY when that switch is on; with it off nothing planned-vs-actual reads
 * (jobs.finished_at, machine_runs, operator_sessions) is made and hours are null ("Unavailable").
 * Must not change: it must stay read-only and admin-only, and must not read planned-vs-actual data while that switch is off.
 */
import { fetchAll } from "@/lib/fetch-all";
import { isCancelledJob } from "@/lib/job-status";
import { type JobMargin, type MarginPo, type MarginSalesOrder, jobMargin } from "@/lib/jobs/job-margin";
import { loadPlannedVsActual } from "@/lib/jobs/load-planned-vs-actual";
import type { JobOpening } from "@/lib/jobs/job-opening";
import type { SellCredit, SellInvoice, SellLine } from "@/lib/purchase-order-link";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ReadClient = { from: (table: string) => any };
type Row = Record<string, unknown>;
type Page = (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: unknown }>;

const CHUNK = 100;
const chunks = <T,>(items: T[]) => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, i * CHUNK + CHUNK));

/** Only admin sees the card (not office, workshop, viewer or a missing role). */
export const canSeeJobMargin = (role?: string | null) => role === "admin";

export async function loadJobMargin(
  client: ReadClient,
  args: { jobId: string; role: string | null | undefined; hiddenSections?: readonly string[] | null; plannedVsActual?: boolean },
  now: Date = new Date(),
  opening?: JobOpening | null,
): Promise<JobMargin | null> {
  if (!canSeeJobMargin(args.role)) return null;
  const hidden = new Set(args.hiddenSections ?? []);
  const { jobId } = args;
  let truncated = false;
  const taken = async (read: PromiseLike<{ rows: Row[]; truncated: boolean }>) => {
    const result = await read;
    if (result.truncated) truncated = true;
    return result.rows;
  };
  const all = (page: Page) => taken(fetchAll<Row>(page));

  const job = opening ? await opening.row() : await client.from("jobs").select("id, quote_id, converted_from_sales_order_id, status, finished_at").eq("id", jobId).maybeSingle();
  if (job.error) throw job.error;
  if (!job.data) throw new Error("Job not found");
  const quoteId = job.data.quote_id ? String(job.data.quote_id) : null;
  const salesOrderId = job.data.converted_from_sales_order_id ? String(job.data.converted_from_sales_order_id) : null;

  // Invoices of this job and their credit notes (revenue, issued only — the rule is lib/purchase-order-link's).
  const readInvoices = async (): Promise<{ invoices: SellInvoice[] | null; credits: SellCredit[] | null }> => {
    if (hidden.has("invoices")) return { invoices: null, credits: null };
    const rows = opening ? await taken(opening.invoices()) : await all((from, to) => client.from("invoices").select("id, status, subtotal").eq("job_id", jobId).order("id").range(from, to));
    const invoices = rows.map((row) => ({ id: String(row.id), status: row.status as string | null, subtotal: row.subtotal as number | string | null }));
    const credits: SellCredit[] = [];
    const invoiceIds = invoices.map((inv) => inv.id);
    for (const ids of opening ? (invoiceIds.length ? [invoiceIds] : []) : chunks(invoiceIds)) {
      const part = opening ? await taken(opening.credits(ids)) : await all((from, to) => client.from("credit_notes").select("id, invoice_id, status, subtotal").in("invoice_id", ids).order("id").range(from, to));
      credits.push(...part.map((row) => ({ invoice_id: row.invoice_id ? String(row.invoice_id) : null, status: row.status as string | null, subtotal: row.subtotal as number | string | null })));
    }
    return { invoices, credits };
  };

  // The sales order the job was converted from, and how many jobs share it.
  const readSalesOrder = async (): Promise<{ salesOrder: MarginSalesOrder | null | undefined; salesOrderJobCount: number }> => {
    if (!salesOrderId) return { salesOrder: undefined, salesOrderJobCount: 1 };
    if (hidden.has("sales-orders")) return { salesOrder: null, salesOrderJobCount: 1 };
    const [so, sharing] = await Promise.all([
      client.from("sales_orders").select("id, so_number, total_value").eq("id", salesOrderId).maybeSingle(),
      all((from, to) => client.from("jobs").select("id").eq("converted_from_sales_order_id", salesOrderId).order("id").range(from, to)),
    ]);
    if (so.error) throw so.error;
    const salesOrder = so.data ? { id: String(so.data.id), so_number: so.data.so_number ?? null, total_value: so.data.total_value ?? null } : null;
    return { salesOrder, salesOrderJobCount: Math.max(1, sharing.length) };
  };

  // The job's quote lines (ordered lines only count; the rule is lib/purchase-order-link's quoteSellPence).
  const readQuoteLines = async (): Promise<SellLine[] | null | undefined> => {
    if (!quoteId) return undefined;
    if (hidden.has("quotes")) return null;
    const rows = opening ? await taken(opening.quoteLines(quoteId)) : await all((from, to) => client.from("quote_line_items").select("id, quantity, unit_price, declined").eq("quote_id", quoteId).order("id").range(from, to));
    return rows.map((row) => ({ quantity: row.quantity as number | string | null, unit_price: row.unit_price as number | string | null, declined: Boolean(row.declined) }));
  };

  // Supplier purchase orders linked to the job, or to its quote (each counted once), as the "Bought in" line counts them.
  const readOrders = async (): Promise<MarginPo[] | null> => {
    if (hidden.has("purchase-orders")) return null;
    const columns = "id, po_ref, po_number, supplier, status, total_value, linked_net, expected_delivery";
    const linked = opening ? await taken(opening.orders(quoteId)) : null;
    const [byJob, byQuote] = linked
      ? [linked.filter((row) => String(row.job_id ?? "") === jobId), linked.filter((row) => String(row.job_id ?? "") !== jobId)]
      : await Promise.all([
        all((from, to) => client.from("purchase_orders").select(columns).eq("job_id", jobId).order("id").range(from, to)),
        quoteId ? all((from, to) => client.from("purchase_orders").select(columns).eq("quote_id", quoteId).order("id").range(from, to)) : [],
      ]);
    return [...new Map([...byJob, ...byQuote].map((row) => [String(row.id), { ...row, id: String(row.id) } as MarginPo])).values()];
  };

  // Rework material booked against the job.
  const readReworkCosts = async () => {
    const entries = await all((from, to) => client.from("job_rework_entries").select("id").eq("job_id", jobId).order("id").range(from, to));
    const costs: (number | string | null)[] = [];
    for (const ids of chunks(entries.map((row) => String(row.id)))) {
      const values = await all((from, to) => client.from("job_rework_entry_values").select("entry_id, material_cost").in("entry_id", ids).order("entry_id").range(from, to));
      costs.push(...values.map((row) => row.material_cost as number | string | null));
    }
    return costs;
  };

  // Actual hours: the same reader and rules as the planned-vs-actual panel (machine runs; operator sessions, voided excluded).
  // Read only when the company has switched planned vs actual on; otherwise nothing of it is read and hours stay null.
  const readHours = async () => {
    if (args.plannedVsActual !== true) return null;
    const pva = await loadPlannedVsActual(client, jobId, now);
    if (pva.truncated) truncated = true;
    return { machine: pva.machineActualHours, bench: pva.benchActualHours, labour: pva.labourActualHours };
  };

  const [{ invoices, credits }, { salesOrder, salesOrderJobCount }, quoteLines, pos, reworkCosts, hours] = await Promise.all([
    readInvoices(), readSalesOrder(), readQuoteLines(), readOrders(), readReworkCosts(), readHours(),
  ]);
  return jobMargin({ cancelled: isCancelledJob(job.data), invoices, credits, salesOrder, salesOrderJobCount, quoteLines, pos, reworkCosts, hours, truncated });
}
