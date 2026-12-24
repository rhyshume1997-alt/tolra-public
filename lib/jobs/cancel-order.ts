/**
 * BOUNDARY (module 2, Jobs; also used by module 3, Sales Orders): cancelling a customer's order and its job, and putting them back.
 * Inputs: the signed-in person's own database client, an order or job id, the reason. Outputs: what cancelling would touch and leave alone
 * (loadCancelCheck), and plain answers from cancelOrder and putBackOrder (never a throw). No screen writes these states itself.
 *
 * Nothing is deleted except machine bookings nobody has worked on. A cancelled job is jobs.status "cancelled" plus the Archived mark (so an
 * older open tab and the customer portal leave it out too); a cancelled order is sales_orders.status "closed".
 *
 * Must not change:
 * - the reason is saved first, and nothing changes when it can't be;
 * - a finished job, one being worked on, or one out at a supplier is refused, on opening and again on confirming; a read that failed refuses;
 * - what a person may not see is said ("You can't see Invoices"), never shown as none;
 * - purchase orders, invoices, delivery notes, costs and recorded time are only listed here, never written; nothing is e-mailed;
 * - every step can be repeated: after a dropped connection the same button finishes the rest.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { setArchiveMany } from "@/lib/archive";
import { auditEvent } from "@/lib/audit";
import { friendlyError } from "@/lib/friendly-error";
import { REASON_MIN } from "@/lib/job-flow";
import { isCancelledJob } from "@/lib/job-status";
import { noteJobsBoardChange } from "@/lib/jobs/board-cache";
import { isNotAvailableYet } from "@/lib/jobs/outsourced-state";
import { bookingFromRow, deleteBooking, saveBooking } from "@/lib/machine-schedule";
import { isNetworkError } from "@/lib/offline/store";
import { clearSalesCache } from "@/lib/quotes/sales-cache";
import { scheduleChange } from "@/lib/schedule-cache";
import { toSalesOrder } from "@/lib/sales-orders/sales-order-row";
import { ValidationError } from "@/lib/validation/schemas";

export type CancelClient = Pick<SupabaseClient, "from" | "rpc">;
/** What was pressed: an order (Sales Orders) or a job (Job Board). The other half is found from it. */
export type CancelTarget = { orderId?: string; jobId?: string };

export const CANCEL_REASON_MAX = 500;
export const NEEDS_CONNECTION = "Needs a connection.";
export const CHECK_FAILED = "Couldn't check this. Try again.";
export const REASON_NOT_SAVED = "The reason couldn't be saved, so nothing was changed.";
export const ORDER_CHANGED = "The order changed while you were looking. Refresh and press Cancel order again.";
export const ORDER_DESPATCHED = "This order is already marked despatched.";
export const ORDER_HIDDEN = "Ask someone who can see Sales Orders to cancel this.";
export const ORDER_HIDDEN_PUT_BACK = "Ask someone who can see Sales Orders to put this back.";
export const PUT_BACK_FIRST = "This job was cancelled. Ask the office to press Put back first.";
export const QUOTE_HIDDEN = "You can't see the quote this came from, so check for invoices made with its number.";
export const ALREADY_CANCELLED = "This is already cancelled. Refresh to see it.";
export const ALREADY_BACK = "This is not cancelled any more. Refresh to see it.";

export const finishedRefusal = (jobNo: string) => `${jobNo} is already finished, so the work was done. Inspect it, then deliver, invoice or archive it as normal.`;
export const workingRefusal = (jobNo: string) => `Someone is working on ${jobNo} now. Pause or stop it first, then cancel.`;
export const outsourcedRefusal = (jobNo: string, supplier: string) => `${jobNo} is out at ${supplier}. Press Back in first, then cancel.`;
export const bookingLeftWarning = (jobNo: string) => `Cancelled, but a machine booking for ${jobNo} is still on the schedule. Remove it there.`;

// ---- which button is offered (the database's roles are the real gate; the screens show these to admin and office only) ----------------

type JobRow = { finished_at?: string | null; inspected_at?: string | null; stage?: string | null; status?: string | null; cancelled?: boolean | null };

/** Work that was finished, passed, or put back for rework is real work: never cancelled. */
const workDone = (job: JobRow) => Boolean(job.finished_at || job.inspected_at || job.stage === "rework");
/** The stored mark, whatever happened since (a Finish made with no signal can arrive after the cancel). */
export const hasCancelMark = (job: JobRow) => job.cancelled === true || (job.status ?? "").toLowerCase() === "cancelled";

export const canCancelJob = (job: JobRow): boolean => !workDone(job) && !hasCancelMark(job);
/** Also on a job finished after it was cancelled: putting it back clears the mark, the archive choice and the closed order. */
export const canPutBackJob = (job: JobRow): boolean => hasCancelMark(job);

export type OrderJobState = "cancelled" | "open" | "complete";
export const orderJobState = (job: JobRow): OrderJobState => (isCancelledJob(job) ? "cancelled" : job.inspected_at && !hasCancelMark(job) ? "complete" : "open");

type OrderRow = { id?: string; status: string; convertedJob?: string; jobState?: OrderJobState };
export function canCancelOrder(order: OrderRow): boolean {
  if (!order.id) return false;
  if (order.status === "converted") return Boolean(order.convertedJob) && order.jobState !== "complete";
  return ["open", "confirmed", "in_production"].includes(order.status);
}
/** A closed order whose job is Complete was closed because it was done (an imported one, say): nothing to put back. */
export function canPutBackOrder(order: OrderRow): boolean {
  if (!order.id || order.status !== "closed") return false;
  return !order.convertedJob || order.jobState === "cancelled" || order.jobState === "open";
}

/** The reason as it is saved, or why it can't be. */
export function checkCancelReason(reason: string): { ok: true; reason: string } | { ok: false; error: string } {
  const text = reason.trim();
  if (text.length < REASON_MIN) return { ok: false, error: `Say why it is cancelled (at least ${REASON_MIN} characters).` };
  if (text.length > CANCEL_REASON_MAX) return { ok: false, error: `Keep the reason to ${CANCEL_REASON_MAX} characters.` };
  return { ok: true, reason: text };
}

// ---- reading ---------------------------------------------------------------------------------------------------------------------------

export type CancelOrder = { id: string; ref: string; soNumber: string; status: string; quoteId: string | null; quoteRef?: string | null };
export type CancelJob = { id: string; jobNo: string; quoteId: string | null; quoteRef?: string | null } & JobRow;
type Pair = { order: CancelOrder | null; job: CancelJob | null };

const ORDER_COLUMNS = "id, so_number, customer_po, status, quote_id, quote_ref, converted_to_job_id";
const JOB_COLUMNS = "id, job_no, status, stage, finished_at, inspected_at, quote_id, quote_ref, converted_from_sales_order_id";

type Raw = Record<string, unknown>;
type Answer = { data: unknown; error: unknown };
class HiddenOrder extends Error {}

async function rowsOf(query: PromiseLike<Answer>): Promise<Raw[]> {
  const { data, error } = await query;
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("Unexpected answer");
  return data as Raw[];
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const toOrder = (row: Raw): CancelOrder => ({ id: String(row.id), ref: toSalesOrder(row).ref, soNumber: text(row.so_number), status: text(row.status) || "open", quoteId: text(row.quote_id) || null, quoteRef: text(row.quote_ref).trim() || null });
const toJob = (row: Raw): CancelJob => ({
  id: String(row.id), jobNo: text(row.job_no) || "The job", quoteId: text(row.quote_id) || null, quoteRef: text(row.quote_ref).trim() || null, status: text(row.status) || null, stage: text(row.stage) || null,
  finished_at: text(row.finished_at) || null, inspected_at: text(row.inspected_at) || null,
});

/** Whether the person may see a section. The database answers no rows for a hidden one, which must never pass for "there are none". */
async function mayRead(client: CancelClient, section: "sales-orders" | "purchase-orders" | "invoices"): Promise<boolean> {
  const { data, error } = await client.rpc("section_allowed", { p_section: section });
  if (error || typeof data !== "boolean") throw error ?? new Error("Unexpected answer");
  return data;
}

/** The order and its job, found from either one (the link is stored on both). Throws when either is there but can't be read. */
async function loadPair(client: CancelClient, target: CancelTarget): Promise<Pair> {
  let orderRow: Raw | undefined;
  let jobRow: Raw | undefined;
  if (target.jobId) {
    [jobRow] = await rowsOf(client.from("jobs").select(JOB_COLUMNS).eq("id", target.jobId));
    if (!jobRow) throw new Error("Job not found");
    const from = text(jobRow.converted_from_sales_order_id);
    if (!(await mayRead(client, "sales-orders"))) {
      if (from) throw new HiddenOrder();
      return { order: null, job: toJob(jobRow) };
    }
    [orderRow] = await rowsOf(from ? client.from("sales_orders").select(ORDER_COLUMNS).eq("id", from) : client.from("sales_orders").select(ORDER_COLUMNS).eq("converted_to_job_id", target.jobId));
    if (from && !orderRow) throw new HiddenOrder(); // The link is cleared when an order is deleted, so this one is there and can't be seen.
  } else if (target.orderId) {
    if (!(await mayRead(client, "sales-orders"))) throw new HiddenOrder();
    [orderRow] = await rowsOf(client.from("sales_orders").select(ORDER_COLUMNS).eq("id", target.orderId));
    if (!orderRow) throw new Error("Order not found");
    const to = text(orderRow.converted_to_job_id);
    [jobRow] = await rowsOf(to ? client.from("jobs").select(JOB_COLUMNS).eq("id", to) : client.from("jobs").select(JOB_COLUMNS).eq("converted_from_sales_order_id", target.orderId));
    if (!jobRow && (to || orderRow.status === "converted")) throw new Error("Job not found");
  } else {
    throw new Error("Nothing to cancel");
  }
  return { order: orderRow ? toOrder(orderRow) : null, job: jobRow ? toJob(jobRow) : null };
}

/** Someone is on the job (a machine or bench run, or their own time), or it is out at a supplier: the sentence to show, else null. */
async function busyRefusal(client: CancelClient, job: CancelJob): Promise<string | null> {
  const [runs, sessions, out] = await Promise.all([
    rowsOf(client.from("machine_runs").select("id").eq("job_id", job.id).is("ended_at", null).limit(1)),
    rowsOf(client.from("operator_sessions").select("id").eq("job_id", job.id).is("ended_at", null).is("voided_at", null).limit(1)),
    client.from("job_outsourcing").select("state, supplier_name").eq("job_id", job.id).eq("state", "in_progress").limit(1) as PromiseLike<Answer>,
  ]);
  if (runs.length || sessions.length) return workingRefusal(job.jobNo);
  // Only a table that isn't there yet means "not switched on"; any other failure refuses.
  if (out.error && !isNotAvailableYet(out.error as { code?: string; message?: string })) throw out.error;
  const away = !out.error && Array.isArray(out.data) ? (out.data as Raw[])[0] : undefined;
  return away ? outsourcedRefusal(job.jobNo, text(away.supplier_name) || "a supplier") : null;
}

/**
 * The invoices for the job, and those made with only the quote's number on them (an invoice typed on the Invoices page has no job). Each once,
 * oldest first. `quoteHidden`: there is a quote whose number can't be read, so there may be more.
 */
async function loadInvoices(client: CancelClient, { order, job }: Pair, quoteId: string | null): Promise<{ rows: Raw[]; quoteHidden: boolean }> {
  const [quote] = quoteId ? await rowsOf(client.from("quotes").select("quote_ref").eq("id", quoteId)) : [];
  const refs = [...new Set([text(quote?.quote_ref).trim(), job?.quoteRef, order?.quoteRef].filter((ref): ref is string => Boolean(ref)))];
  const read = () => client.from("invoices").select("id, invoice_ref, status, created_at");
  const found = (await Promise.all([job ? rowsOf(read().eq("job_id", job.id)) : [], refs.length ? rowsOf(read().in("quote_ref", refs)) : []])).flat();
  const rows = [...new Map(found.map((row) => [String(row.id), row])).values()].sort((a, b) => text(a.created_at).localeCompare(text(b.created_at)));
  return { rows, quoteHidden: Boolean(quoteId) && !refs.length };
}

const GONE_OUT = ["despatched", "delivered", "signed"];

/** What cancelling leaves as it is, one line each. */
async function loadLeftAlone(client: CancelClient, { order, job }: Pair): Promise<string[]> {
  const quoteId = job?.quoteId ?? order?.quoteId ?? null;
  const poLinks = [job ? `job_id.eq.${job.id}` : "", quoteId ? `quote_id.eq.${quoteId}` : ""].filter(Boolean).join(",");
  const noteLinks = [job ? `job_id.eq.${job.id}` : "", order ? `sales_order_id.eq.${order.id}` : ""].filter(Boolean).join(",");
  const [posOk, invoicesOk] = await Promise.all([mayRead(client, "purchase-orders"), mayRead(client, "invoices")]);
  const [pos, invoices, notes] = await Promise.all([
    posOk && poLinks ? rowsOf(client.from("purchase_orders").select("id, po_ref, po_number, supplier, status").or(poLinks).order("created_at")) : [],
    invoicesOk ? loadInvoices(client, { order, job }, quoteId) : { rows: [], quoteHidden: false },
    rowsOf(client.from("delivery_notes").select("id, dn_number, status").or(noteLinks).order("created_at")),
  ]);
  const word = (row: Raw) => text(row.status).toLowerCase();
  return [
    ...(posOk ? [] : ["You can't see Purchase Orders, so check with someone who can."]),
    ...pos.filter((row) => !["", "draft", "received", "cancelled"].includes(word(row)))
      .map((row) => `${text(row.po_ref) || text(row.po_number) || "Purchase order"} to ${text(row.supplier) || "a supplier"}: tell the supplier. It still counts as cost.`),
    ...(invoicesOk ? [] : ["You can't see Invoices, so check with someone who can."]),
    ...(invoices.quoteHidden ? [QUOTE_HIDDEN] : []),
    ...invoices.rows.filter((row) => word(row) !== "void").map((row) => `${text(row.invoice_ref) || "Draft invoice"}: still there. Void, credit or delete it if it is not owed.`),
    ...notes.map((row) => {
      const ref = text(row.dn_number) || "Delivery note";
      return GONE_OUT.includes(word(row)) ? `${ref}: already sent, still needs invoicing if it has not been.` : `${ref}: not sent out yet, still open.`;
    }),
  ];
}

export type CancelCheck =
  | { status: "ready"; order: CancelOrder | null; job: CancelJob | null; leftAlone: string[] }
  | { status: "refused"; message: string }
  | { status: "failed"; message: string };

/** What a failed read says. Never cancels on a guess. */
function failedCheck(error: unknown): CancelCheck {
  if (error instanceof HiddenOrder) return { status: "refused", message: ORDER_HIDDEN };
  return { status: "failed", message: isNetworkError(error) ? NEEDS_CONNECTION : CHECK_FAILED };
}

/** May this be cancelled now, and what would stay behind. Read when the box opens, and again when it is confirmed. */
export async function loadCancelCheck(client: CancelClient, target: CancelTarget): Promise<CancelCheck> {
  try {
    const { order, job } = await loadPair(client, target);
    if (job && workDone(job)) return { status: "refused", message: finishedRefusal(job.jobNo) };
    if (order?.status === "despatched") return { status: "refused", message: ORDER_DESPATCHED };
    if ((!job || hasCancelMark(job)) && (!order || order.status === "closed")) return { status: "refused", message: ALREADY_CANCELLED };
    const busy = job ? await busyRefusal(client, job) : null;
    if (busy) return { status: "refused", message: busy };
    return { status: "ready", order, job, leftAlone: await loadLeftAlone(client, { order, job }) };
  } catch (error) {
    return failedCheck(error);
  }
}

// ---- writing ---------------------------------------------------------------------------------------------------------------------------

export type CancelDeps = {
  client: CancelClient;
  orgId: string | null | undefined;
  /** Saves one history entry and says whether it was kept (lib/audit.ts). */
  audit?: typeof auditEvent;
};
export type CancelResult = { ok: true; message: string; warning?: string } | { ok: false; message: string };

/** The lists kept in this tab may show the state from before: forget them, also when a step failed or its answer was lost. */
function forgetLists(orgId: string | null | undefined): void {
  clearSalesCache(orgId);
  noteJobsBoardChange(orgId);
}

async function saveArchive(client: CancelClient, orgId: string | null | undefined, jobId: string, state: "archived" | "auto"): Promise<void> {
  const saved = await setArchiveMany({ client: client as never, orgId, table: "jobs", changes: [{ id: jobId, state }] });
  if (saved.failed.length) throw saved.firstError;
}

async function saveHistory(audit: typeof auditEvent, action: "REJECT" | "ACCEPT", { order, job }: Pair, metadata: Raw): Promise<boolean> {
  if (order && !(await audit({ action, entityTable: "sales_orders", entityId: order.id, metadata: { ...metadata, so_number: order.soNumber || order.ref } }))) return false;
  if (job && !(await audit({ action, entityTable: "jobs", entityId: job.id, metadata: { ...metadata, job_no: job.jobNo } }))) return false;
  return true;
}

/** Takes the job's unfinished bookings off the schedule. One with recorded machine time is kept and marked complete. True when none is left. */
async function clearBookings(client: CancelClient, jobId: string): Promise<boolean> {
  try {
    const rows = await rowsOf(client.from("machine_bookings").select("*").eq("job_id", jobId).neq("status", "complete"));
    let clear = true;
    for (const row of rows) {
      const booking = bookingFromRow(row);
      try {
        await scheduleChange(() => deleteBooking(booking.id));
      } catch (error) {
        if ((error as { hint?: string } | null)?.hint !== "booking_has_runs") { clear = false; continue; }
        try {
          await scheduleChange(() => saveBooking({ ...booking, status: "complete" }));
        } catch {
          clear = false;
        }
      }
    }
    return clear;
  } catch {
    return false;
  }
}

/** "Order 4500 closed and J-0001 taken off the board." */
function cancelledMessage({ order, job }: Pair): string {
  if (order && job) return `Order ${order.ref} closed and ${job.jobNo} taken off the board.`;
  return order ? `Order ${order.ref} closed.` : `${job?.jobNo} taken off the board.`;
}

const stopped = (error: unknown, button: string): CancelResult => ({ ok: false, message: `${isNetworkError(error) ? "The connection dropped." : friendlyError(error, "It stopped part way.")} Press ${button} again to finish it.` });

export async function cancelOrder({ client, orgId, audit = auditEvent }: CancelDeps, target: CancelTarget, typedReason: string): Promise<CancelResult> {
  const reason = checkCancelReason(typedReason);
  if (!reason.ok) return { ok: false, message: reason.error };
  const check = await loadCancelCheck(client, target);
  if (check.status !== "ready") return { ok: false, message: check.message };
  const { order, job } = check;
  if (!(await saveHistory(audit, "REJECT", check, { cancelled: true, reason: reason.reason }))) return { ok: false, message: REASON_NOT_SAVED };
  try {
    if (job) {
      const changed = await rowsOf(client.from("jobs").update({ status: "cancelled" }).eq("id", job.id).is("finished_at", null).select("id"));
      if (!changed.length) {
        const now = await loadCancelCheck(client, target);
        return { ok: false, message: now.status === "ready" ? CHECK_FAILED : now.message };
      }
      await saveArchive(client, orgId, job.id, "archived");
    }
    if (order && order.status !== "closed") {
      const closed = await rowsOf(client.from("sales_orders").update({ status: "closed" }).eq("id", order.id).eq("status", order.status).select("id"));
      if (!closed.length) return { ok: false, message: ORDER_CHANGED };
    }
    const clear = job ? await clearBookings(client, job.id) : true;
    return { ok: true, message: cancelledMessage(check), warning: clear ? undefined : bookingLeftWarning(job!.jobNo) };
  } catch (error) {
    return stopped(error, order ? "Cancel order" : "Cancel job");
  } finally {
    forgetLists(orgId);
  }
}

/** The order opens again: "converted" when it has a job, else "open" (never "confirmed", which would record who confirmed it afresh). False when no row changed. */
async function reopenOrder(client: CancelClient, orderId: string, hasJob: boolean): Promise<boolean> {
  const opened = await rowsOf(client.from("sales_orders").update({ status: hasJob ? "converted" : "open" }).eq("id", orderId).eq("status", "closed").select("id"));
  return opened.length > 0;
}

export async function putBackOrder({ client, orgId, audit = auditEvent }: CancelDeps, target: CancelTarget): Promise<CancelResult> {
  let pair: Pair;
  try {
    pair = await loadPair(client, target);
  } catch (error) {
    const failed = failedCheck(error);
    return { ok: false, message: failed.status === "refused" ? ORDER_HIDDEN_PUT_BACK : failed.status === "failed" ? failed.message : CHECK_FAILED };
  }
  const { order, job } = pair;
  const jobBack = Boolean(job && hasCancelMark(job));
  const orderBack = order?.status === "closed";
  if (!jobBack && !orderBack) return { ok: false, message: ALREADY_BACK };
  if (!(await saveHistory(audit, "ACCEPT", { order: orderBack ? order : null, job: jobBack ? job : null }, { put_back: true }))) return { ok: false, message: "This couldn't be recorded, so nothing was changed." };
  try {
    if (job && jobBack) {
      // The order and the archive choice first, the job's own mark last: while the mark is there, Put back stays on offer to finish the rest.
      await saveArchive(client, orgId, job.id, "auto");
      if (order && orderBack) await reopenOrder(client, order.id, true);
      const back = await rowsOf(client.from("jobs").update({ status: "on_track" }).eq("id", job.id).eq("status", "cancelled").select("id"));
      if (!back.length) return { ok: false, message: ALREADY_BACK };
    } else if (order) {
      await reopenOrder(client, order.id, Boolean(job));
    }
    const names = [order && orderBack ? `Order ${order.ref}` : "", job && jobBack ? job.jobNo : ""].filter(Boolean).join(" and ");
    return { ok: true, message: `${names} put back.` };
  } catch (error) {
    return stopped(error, "Put back");
  } finally {
    forgetLists(orgId);
  }
}

/**
 * Before a finished job is reopened. A job finished with no signal after it was cancelled still carries the mark, and Reopen clears the
 * finish time that kept it showing, so the mark goes first or the reopened work would vanish from the board. As in Put back, the archive
 * choice and the closed order come before the job's own mark, so Put back stays on offer until all of it is done. Throws, and the reopen
 * stops, when any of it can't be done: someone who may not change those two (the workshop) is told to ask the office.
 */
export async function clearCancelMark(client: CancelClient, orgId: string | null | undefined, jobId: string): Promise<void> {
  const [marked] = await rowsOf(client.from("jobs").select("id, status").eq("id", jobId));
  if (!marked || !hasCancelMark(marked as JobRow)) return;
  try {
    const { order } = await loadPair(client, { jobId });
    await saveArchive(client, orgId, jobId, "auto");
    if (order?.status === "closed" && !(await reopenOrder(client, order.id, true))) throw new HiddenOrder();
    await rowsOf(client.from("jobs").update({ status: "on_track" }).eq("id", jobId).eq("status", "cancelled").select("id"));
  } catch (error) {
    if (error instanceof HiddenOrder || (error as { code?: string } | null)?.code === "42501") throw new ValidationError(PUT_BACK_FIRST);
    throw error;
  } finally {
    forgetLists(orgId);
  }
}
