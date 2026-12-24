/**
 * BOUNDARY (module 4, Purchase orders): taking back one purchase order: delete a draft, cancel an issued order, reopen a cancelled one, and put
 * one marked received by mistake back to not received.
 * Inputs: the signed-in person's own database client (row rules: admin and office) and the order as they saw it. Outputs: "done", "changed"
 * (someone else changed it first, so nothing was done) or "refused" with what to say; a database error is thrown for the caller to word.
 * Must not change: every write is one statement that names the status the person saw; a check that couldn't be read refuses, and only a table
 * that doesn't exist yet counts as "none"; an issued order never goes back to draft; nothing here sends or drafts an e-mail.
 */
import { toDateInput } from "@/lib/dates";
import { attachmentsUnavailable } from "@/lib/document-attachments";
import { purchaseOrdersWithReceipts } from "@/lib/goods-in/store";
import { type Db, readFailure } from "@/lib/supplier-side/db";
import { supplierKey } from "@/lib/supplier-status";

export type UndoKind = "delete" | "cancel" | "reopen" | "put_back";
export type UndoResult = { status: "done" } | { status: "changed" } | { status: "refused"; message: string };
/** The order as the person saw it. */
export type SeenOrder = { id: string; status: string; supplier: string; demo?: boolean };

export const REASON_MIN = 3;
export const REASON_MAX = 200;
/** The same limit as the Notes box on New and Edit. */
export const NOTES_MAX = 2000;

const CANCELLABLE = ["issued", "sent", "confirmed"];
const CANCEL_LINE = /^Cancelled \d{2}\/\d{2}\/\d{4}: /;
const DONE: UndoResult = { status: "done" };
const CHANGED: UndoResult = { status: "changed" };
const refused = (message: string): UndoResult => ({ status: "refused", message });

/** What can be taken back on this order (one thing at most); null for a sample row and for a part received order. */
export function undoFor(po: Pick<SeenOrder, "id" | "status" | "demo">): UndoKind | null {
  if (po.demo || po.id.startsWith("demo-")) return null;
  if (po.status === "draft") return "delete";
  if (CANCELLABLE.includes(po.status)) return "cancel";
  if (po.status === "cancelled") return "reopen";
  return po.status === "received" ? "put_back" : null;
}

/** The reason on one line. */
export const tidyReason = (reason: string) => reason.replace(/\s+/g, " ").trim();
export function reasonIsValid(reason: string): boolean {
  const length = tidyReason(reason).length;
  return length >= REASON_MIN && length <= REASON_MAX;
}

/** The notes with the cancel line added last. The date is always dd/mm/yyyy, so notesWithoutCancelLine knows it whatever dates look like on screen. */
export function notesWithCancelLine(notes: string | null | undefined, reason: string, now = new Date()): string {
  const line = `Cancelled ${toDateInput(now).split("-").reverse().join("/")}: ${tidyReason(reason)}`;
  return notes ? `${notes}\n${line}` : line;
}

/** The notes without the newest cancel line, wherever it is: notes can be added under it while the order is cancelled. Every other line stays as it is. */
export function notesWithoutCancelLine(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const lines = notes.split("\n");
  const at = lines.map((line) => CANCEL_LINE.test(line)).lastIndexOf(true);
  return at < 0 ? notes : lines.filter((_, index) => index !== at).join("\n") || null;
}

/** The status the order had before its present one, from its own history; "issued" when that isn't recorded or can't be read. */
export async function statusBefore(db: Db, id: string, current: string): Promise<string> {
  try {
    const { data, error } = await db.rpc("record_activity", { p_table: "purchase_orders", p_id: id, p_limit: 200 });
    if (error || !Array.isArray(data)) return "issued";
    // Newest first.
    const change = (data as Array<{ changes?: { status?: { from?: unknown; to?: unknown } } | null }>).find((entry) => entry.changes?.status?.to === current);
    const from = change?.changes?.status?.from;
    return typeof from === "string" && CANCELLABLE.includes(from) ? from : "issued";
  } catch {
    return "issued";
  }
}

type NotesNow = { status: string | null; notes: string | null; updated_at: string | null };

/** The order's notes as they are now, so what someone else has just written isn't lost. Null when the order has gone or has moved on. */
async function notesNow(db: Db, po: SeenOrder): Promise<NotesNow | null> {
  const { data, error } = await db.from("purchase_orders").select("status, notes, updated_at").eq("id", po.id).maybeSingle();
  if (error) throw error;
  const row = data as NotesNow | null;
  return row && row.status === po.status ? row : null;
}

/** One update, only while the order is still as the person saw it (and, when its notes were just read, not edited since). */
async function save(db: Db, po: SeenOrder, columns: Record<string, unknown>, readAt?: string | null): Promise<UndoResult> {
  let query = db.from("purchase_orders").update(columns).eq("id", po.id).eq("status", po.status);
  if (readAt) query = query.eq("updated_at", readAt);
  const { data, error } = await query.select("id");
  if (error) throw error;
  return data?.length ? DONE : CHANGED;
}

/** Removes a draft for good. One with files on it is refused: the database would drop the file records and leave the stored files behind. */
export async function deleteDraft(db: Db, po: SeenOrder): Promise<UndoResult> {
  if (undoFor(po) !== "delete") return CHANGED;
  const files = await db.from("document_attachments").select("id").eq("purchase_order_id", po.id).limit(1);
  if (files.error ? !attachmentsUnavailable(files.error) : !Array.isArray(files.data)) return refused("Couldn't check this draft for files. Nothing was deleted; try again.");
  if (files.data?.length) return refused("This draft has files on it. Remove them first, then delete it.");
  const { data, error } = await db.from("purchase_orders").delete().eq("id", po.id).eq("status", "draft").select("id");
  if (error?.code === "23503") return refused("Something else in Tolra uses this draft (a supplier bill or certificate), so it can't be deleted.");
  if (error) throw error;
  return data?.length ? DONE : CHANGED;
}

/** Marks the order cancelled, with the reason as the last line of its notes. Refused while a live supplier bill is entered against it. */
export async function cancelOrder(db: Db, po: SeenOrder, reason: string, now = new Date()): Promise<UndoResult> {
  if (undoFor(po) !== "cancel") return CHANGED;
  if (!reasonIsValid(reason)) return refused(`Say why, in ${REASON_MIN} to ${REASON_MAX} characters.`);
  // Read whatever the Supplier bills switch says: a bill entered while it was on still counts.
  const bills = await db.from("supplier_bills").select("id").eq("purchase_order_id", po.id).in("status", ["entered", "approved"]).limit(1);
  if (bills.error ? readFailure(bills.error, "").status !== "unavailable" : !Array.isArray(bills.data)) return refused("Couldn't check for supplier bills. Nothing was changed; try again.");
  if (bills.data?.length) return refused("A supplier bill is entered against this order. Reject or void that bill first, then cancel the order.");
  const row = await notesNow(db, po);
  if (!row) return CHANGED;
  const notes = notesWithCancelLine(row.notes, reason, now);
  if (notes.length > NOTES_MAX) return refused("The notes on this order are full. Shorten the reason or the notes.");
  return save(db, po, { status: "cancelled", notes }, row.updated_at);
}

/** Makes a cancelled order open again, as it was. The database only checks for a blocked supplier when a draft is issued, so it is read here. */
export async function reopenOrder(db: Db, po: SeenOrder): Promise<UndoResult> {
  if (undoFor(po) !== "reopen") return CHANGED;
  const blocked = await db.from("suppliers").select("name").eq("supplier_status", "blocked");
  if (blocked.error || !Array.isArray(blocked.data)) return refused("Couldn't check the supplier. Nothing was changed; try again.");
  if (blocked.data.some((supplier) => supplierKey(supplier.name) === supplierKey(po.supplier))) return refused("This supplier is blocked, so the order can't be reopened.");
  const row = await notesNow(db, po);
  if (!row) return CHANGED;
  return save(db, po, { status: await statusBefore(db, po.id, "cancelled"), notes: notesWithoutCancelLine(row.notes) }, row.updated_at);
}

/** Whether an order has a goods receipt that isn't void. One imported as part received has none. "unknown" when that can't be read. */
export async function liveReceipt(db: Db, id: string): Promise<"yes" | "no" | "unknown"> {
  const receipts = await purchaseOrdersWithReceipts(db, [id]);
  if (receipts.status === "error") return "unknown";
  return receipts.status === "ready" && receipts.value.length ? "yes" : "no";
}

/**
 * Makes an order marked received by mistake open again and clears its received date (the database clears who with it). Refused while it has a
 * live goods receipt: the database would allow it, and leave a receipt saying the goods came in on an open order.
 */
export async function putBackOrder(db: Db, po: SeenOrder, goodsInOn: boolean): Promise<UndoResult> {
  if (undoFor(po) !== "put_back") return CHANGED;
  const receipt = await liveReceipt(db, po.id);
  if (receipt === "unknown") return refused("Couldn't check for goods receipts. Nothing was changed; try again.");
  if (receipt === "yes") {
    return refused(goodsInOn
      ? "This order was booked in with a goods receipt. Void the latest receipt under Goods in above instead."
      : "This order was booked in with a goods receipt. An admin can switch Goods in on in Settings, then void the receipt there.");
  }
  return save(db, po, { status: await statusBefore(db, po.id, "received"), received_at: null });
}
