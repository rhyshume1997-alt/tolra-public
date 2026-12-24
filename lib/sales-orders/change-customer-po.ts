/**
 * BOUNDARY (module 3, Sales Orders): correcting a customer PO already saved on a sales order, and carrying the new number to where it belongs.
 * Inputs: the signed-in person's own client, the order as the list shows it, the new number, and whether this person can see invoices.
 * Output: the order's new numbers, and what to say: where the number changed and what still needs a look. Throws, with nothing changed, when it is refused.
 * Must not change: a cancelled or closed order is refused, as it is now, not as the list shows it; an order that came from a quote is changed through its quote only (set_quote_customer_po), so the two never disagree; an order typed
 * by hand uses set_sales_order_customer_po. An issued invoice is never touched. A draft is only changed when it is this order's (its job's, or its
 * delivery notes' alone) and still has the old number, never because it happens to share a PO. When the answer to a save is lost, the order is read
 * again: if it has the new number, its drafts still follow; if that can't be told, the person is told so. Nothing is emailed.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { listWords } from "@/lib/invoices/invoice-bundle";
import { isClosedOrder } from "@/lib/sales-order-convert";
import type { SalesOrder } from "@/lib/sales-orders/sales-order-row";
import { ValidationError, userMessage } from "@/lib/validation/schemas";

type Client = Pick<SupabaseClient, "from" | "rpc">;
type Answer = { changed: boolean; so_number?: string | null; customer_po: string; job_id?: string | null; job_no?: string | null; job_updated?: boolean; draft_invoices?: number };

export type CustomerPoChange = {
  /** False when the order had this number already and nothing was left to change. */
  changed: boolean;
  /** As toSalesOrder would build them from the saved row. */
  now: Pick<SalesOrder, "ref" | "soNumber" | "customerPo">;
  said: string;
  /** What the person still has to look at. */
  warnings: string[];
};

/** Does this typed text hold the number? What a PO change can't reach: job specifications and lines already made. */
export const holdsNumber = (text: string | null | undefined, po: string): boolean => Boolean(po.trim()) && Boolean(text?.toLowerCase().includes(po.trim().toLowerCase()));

/** True when the order's own stored lines hold the old number (a delivery note made from it writes "Customer order ..." there). */
export async function linesHoldNumber(client: Pick<SupabaseClient, "from">, orderId: string, po: string): Promise<boolean> {
  const { data, error } = await client.from("sales_order_lines").select("description").eq("sales_order_id", orderId);
  if (error) throw error;
  return (data ?? []).some((line) => holdsNumber(line.description as string | null, po));
}

/** The same rule as set_quote_customer_po: the job's drafts, and those whose delivery notes are all from this order. Returns how many changed. */
async function changeDrafts(client: Client, orderId: string, jobId: string | null, from: string, to: string): Promise<number> {
  const { data: notes, error: notesError } = await client.from("delivery_notes").select("invoice_id").eq("sales_order_id", orderId).not("invoice_id", "is", null);
  if (notesError) throw notesError;
  const noted = [...new Set((notes ?? []).map((note) => String(note.invoice_id)))];
  const candidates = new Set(noted);
  if (noted.length) {
    const { data: all, error } = await client.from("delivery_notes").select("invoice_id, sales_order_id").in("invoice_id", noted);
    if (error) throw error;
    for (const note of all ?? []) if (note.sales_order_id !== orderId) candidates.delete(String(note.invoice_id));
  }
  if (jobId) {
    const { data: ofJob, error } = await client.from("invoices").select("id").eq("job_id", jobId).eq("status", "draft");
    if (error) throw error;
    for (const invoice of ofJob ?? []) candidates.add(String(invoice.id));
  }
  if (!candidates.size) return 0;
  const { data, error } = await client.from("invoices").update({ customer_po: to }).in("id", [...candidates]).eq("status", "draft").eq("customer_po", from).select("id");
  if (error) throw error;
  return data?.length ?? 0;
}

async function hasNotes(client: Client, orderId: string): Promise<boolean> {
  const { data, error } = await client.from("delivery_notes").select("id").eq("sales_order_id", orderId).limit(1);
  if (error) throw error;
  return Boolean(data?.length);
}

/** Whether the job has the new number: "kept" for a finished one. The database also says "not updated" when the job had the number already. */
async function jobState(client: Client, answer: Answer, po: string): Promise<"has" | "kept" | "unknown"> {
  if (answer.job_updated) return "has";
  const { data, error } = await client.from("jobs").select("customer_po").eq("id", String(answer.job_id)).maybeSingle();
  if (error || !data) return "unknown";
  return data.customer_po === po ? "has" : "kept";
}

/** The database said no, so nothing was saved. Anything else (no signal, a gateway error, a connection cut off) may have been saved. */
const refused = (error: { code?: string }): boolean => /^(PGRST\d+|[0-9A-Z]{5})$/.test(String(error.code ?? "")) && !/^(PGRST00|08|57P0)/.test(String(error.code));

const readOrder = (client: Client, orderId: string) => client.from("sales_orders").select("customer_po, so_number, quote_id, converted_to_job_id, status").eq("id", orderId).maybeSingle();

/** What the database would have answered for an order that has the new number already: its number and its job, found as set_sales_order_customer_po does. */
async function savedAnswer(client: Client, orderId: string, ref: string, po: string): Promise<Answer> {
  const { data: order, error } = await readOrder(client, orderId);
  const jobId = order?.converted_to_job_id as string | null | undefined;
  const jobs = client.from("jobs").select("id, job_no, customer_po");
  const { data: job, error: jobError } = await (jobId ? jobs.eq("id", jobId) : jobs.eq("converted_from_sales_order_id", orderId)).order("created_at").limit(1).maybeSingle();
  if (error || !order || jobError) throw new ValidationError(`${ref} has the new number, but its job and draft invoices couldn't be checked. Press Save again, or check them by hand.`);
  return { changed: true, so_number: order.so_number as string | null, customer_po: po, job_id: (job?.id ?? jobId) as string | null | undefined, job_no: job?.job_no as string | undefined, job_updated: job?.customer_po === po };
}

export async function changeCustomerPo(client: Client, order: Pick<SalesOrder, "id" | "ref" | "customerPo">, typed: string, seesInvoices: boolean): Promise<CustomerPoChange> {
  const po = typed.trim();
  if (!po) throw new ValidationError("Enter the customer's order number");
  if (po.length > 100) throw new ValidationError("Order number is too long");
  if (!order.id) throw new ValidationError("This sales order must be saved in the database first.");
  const { data: saved, error: readError } = await readOrder(client, order.id);
  if (readError) throw readError;
  if (saved && isClosedOrder(saved)) throw new ValidationError(`${order.ref} is cancelled or closed, so its customer PO can't be changed. Nothing was saved.`);
  const before = String(saved?.customer_po ?? "").trim();
  const listed = (order.customerPo ?? "").trim();
  if (!saved || (before !== listed && before !== po)) throw new ValidationError(`The customer PO on ${order.ref} has changed since this list was loaded. Nothing was saved. Refresh and check.`);

  const quoteId = saved.quote_id as string | null;
  const { data, error } = quoteId
    ? await client.rpc("set_quote_customer_po", { p_quote: quoteId, p_customer_po: po })
    : await client.rpc("set_sales_order_customer_po", { p_order: order.id, p_customer_po: po });
  if (error && refused(error)) {
    if (quoteId) throw new ValidationError(`Nothing was changed. This order came from a quote, so the number is changed on the quote too, and that was refused: ${userMessage(error, "try again.")}`);
    throw error;
  }
  let answer = data as Answer;
  // A press before this one may have saved the number and lost its answer: the list still has the old one, so its drafts may too.
  const again = !error && !answer.changed && !quoteId && Boolean(listed) && listed !== po;
  if (error) {
    const { data: after, error: afterError } = await readOrder(client, order.id);
    const number = String(after?.customer_po ?? "").trim();
    if (!afterError && after && number === before && before !== po) throw error;
    if (afterError || number !== po) {
      console.error(error);
      throw new ValidationError(`No answer came back, so the new number may have been saved on ${order.ref}. Press Save again. If you can't, check the order and its draft invoice.`);
    }
  }
  if (error || again) answer = await savedAnswer(client, order.id, order.ref, po);
  const now = { ref: po, customerPo: po, ...(answer.so_number ? { soNumber: answer.so_number } : {}) };
  const already: CustomerPoChange = { changed: false, now, said: "That is already the customer PO.", warnings: [] };
  if (!answer.changed) return already;

  const warnings: string[] = [];
  const places = [...(quoteId ? ["its quote"] : [])];
  if (answer.job_id) {
    const job = await jobState(client, answer, po).catch(() => "unknown" as const);
    if (job === "has") places.push(`job ${answer.job_no}`);
    else warnings.push(job === "kept" ? `Job ${answer.job_no} is finished, so it keeps the old number.` : `Check the customer PO on ${answer.job_no ? `job ${answer.job_no}` : "its job"}.`);
  }
  let drafts = answer.draft_invoices ?? 0;
  if (!quoteId) {
    try {
      // Someone who can't see invoices can't change them either: the database answers with none, not an error.
      if (seesInvoices) drafts = await changeDrafts(client, order.id, answer.job_id ?? null, listed, po);
      else if (answer.job_id || await hasNotes(client, order.id)) warnings.push("Check any draft invoice for this order.");
    } catch (err) {
      console.error(err);
      warnings.push("The order was saved, but its draft invoices couldn't be changed. If it has one, change the number on the invoice.");
    }
  }
  if (drafts) places.push(`${drafts} draft invoice${drafts === 1 ? "" : "s"}`);
  if (again && !drafts && !warnings.length) return already;
  return { changed: true, now, said: `Customer PO on this order is now ${po}${places.length ? `, and on ${listWords(places)}` : ""}.`, warnings };
}
