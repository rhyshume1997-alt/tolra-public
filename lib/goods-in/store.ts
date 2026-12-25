/**
 * Goods in (Track F, proposal p191): every database read and write the feature makes. Reads go through the person's own session (row security:
 * admin and office of the company); every change goes through receive_purchase_order_lines, receive_purchase_order_in_full or void_goods_receipt.
 * Nothing here writes a table directly.
 *
 * Inputs: a Supabase-shaped client (injected, so tests use a fake). Outputs: Loaded<T> / MutationResult values, never a throw.
 * Must not change: the function and argument names (the contract with p191), or the unavailable-versus-error split (lib/supplier-side/db.ts).
 */
import { fetchAll } from "@/lib/fetch-all";
import { GOODS_IN_HINTS, type GoodsReceipt, type GoodsReceiptLine } from "@/lib/goods-in/receipts";
import { readByIds } from "@/lib/read-by-ids";
import { callRpc, type Db, type Loaded, type MutationResult, newRequestId, readFailure } from "@/lib/supplier-side/db";

export const READ_ERROR = "Goods receipts can't be read right now.";
const FALLBACK = "Couldn't book that in. Nothing was changed; try again.";

const RECEIPT_COLUMNS = "id, grn_no, received_on, supplier_dn_ref, supplier_dn_attachment_id, inbound_email_id, in_full, over_delivery_accepted, po_status_before, po_status_after, received_at, voided_at, void_reason";
const LINE_COLUMNS = "id, goods_receipt_id, po_line_index, description, qty_ordered, qty_received";

type ReceiptRow = {
  id: string; grn_no: string; received_on: string; supplier_dn_ref: string | null; supplier_dn_attachment_id: string | null; inbound_email_id: string | null;
  in_full: boolean; over_delivery_accepted: boolean; po_status_before: string; po_status_after: string; received_at: string; voided_at: string | null; void_reason: string | null;
};
type LineRow = { id: string; goods_receipt_id: string; po_line_index: number; description: string; qty_ordered: number | string; qty_received: number | string };

const num = (v: unknown) => (typeof v === "number" ? v : Number(v));

/** A row as the panel uses it, or null for a row that does not look like a receipt (never guessed into one). */
export function rowToReceipt(row: Partial<ReceiptRow> | null | undefined, lines: GoodsReceiptLine[]): GoodsReceipt | null {
  if (!row || typeof row.id !== "string" || typeof row.grn_no !== "string" || typeof row.received_at !== "string" || typeof row.po_status_after !== "string") return null;
  return {
    id: row.id,
    grnNo: row.grn_no,
    receivedOn: String(row.received_on ?? ""),
    supplierDnRef: row.supplier_dn_ref ?? null,
    supplierDnAttachmentId: row.supplier_dn_attachment_id ?? null,
    inboundEmailId: row.inbound_email_id ?? null,
    inFull: Boolean(row.in_full),
    overDeliveryAccepted: Boolean(row.over_delivery_accepted),
    poStatusBefore: String(row.po_status_before ?? ""),
    poStatusAfter: row.po_status_after,
    receivedAt: row.received_at,
    voidedAt: row.voided_at ?? null,
    voidReason: row.void_reason ?? null,
    lines,
  };
}

export function rowToLine(row: Partial<LineRow> | null | undefined): GoodsReceiptLine | null {
  if (!row || typeof row.id !== "string" || typeof row.po_line_index !== "number" || !Number.isFinite(num(row.qty_received))) return null;
  return { id: row.id, lineIndex: row.po_line_index, description: String(row.description ?? ""), qtyOrdered: num(row.qty_ordered) || 0, qtyReceived: num(row.qty_received) };
}

/** Every goods receipt of one purchase order, oldest first, each with its lines. A row that does not parse makes the whole read an error. */
export async function loadReceipts(db: Db, purchaseOrderId: string): Promise<Loaded<GoodsReceipt[]>> {
  try {
    const { rows } = await fetchAll<ReceiptRow>((from, to) =>
      db.from("goods_receipts").select(RECEIPT_COLUMNS).eq("purchase_order_id", purchaseOrderId).order("received_at").order("id").range(from, to) as never);
    const { rows: lineRows } = await fetchAll<LineRow>((from, to) =>
      db.from("goods_receipt_lines").select(LINE_COLUMNS).eq("purchase_order_id", purchaseOrderId).order("id").range(from, to) as never);
    const byReceipt = new Map<string, GoodsReceiptLine[]>();
    for (const row of lineRows) {
      const line = rowToLine(row);
      if (!line) return { status: "error", message: READ_ERROR };
      byReceipt.set(row.goods_receipt_id, [...(byReceipt.get(row.goods_receipt_id) ?? []), line]);
    }
    const receipts: GoodsReceipt[] = [];
    for (const row of rows) {
      const receipt = rowToReceipt(row, (byReceipt.get(row.id) ?? []).sort((a, b) => a.lineIndex - b.lineIndex));
      if (!receipt) return { status: "error", message: READ_ERROR };
      receipts.push(receipt);
    }
    return { status: "ready", value: receipts };
  } catch (error) {
    return readFailure(error, READ_ERROR);
  }
}

export type ReceiveAnswer = { goods_receipt_id: string; grn_no: string; po_status: string; repeat?: boolean };

/** Email links from the inbox (Track A / Track C). Both optional; a person may also book in with no email at all. */
export type EmailLink = { inboundEmailId?: string | null; graphAttachmentId?: string | null };

export type ReceiveLinesInput = EmailLink & {
  purchaseOrderId: string;
  lines: { line: number; qty: number }[];
  receivedOn: string | null;
  supplierDnRef: string | null;
  dnAttachmentId: string | null;
  acceptOver: boolean;
  requestId: string;
};

/** Book in the given lines (partial or full) as one GRN. */
export function receiveLines(db: Db, input: ReceiveLinesInput): Promise<MutationResult<ReceiveAnswer>> {
  return callRpc<ReceiveAnswer>(db, "receive_purchase_order_lines", {
    p_po: input.purchaseOrderId,
    p_lines: input.lines,
    p_received_on: input.receivedOn || null,
    p_supplier_dn_ref: input.supplierDnRef?.trim() || null,
    p_dn_attachment: input.dnAttachmentId || null,
    p_inbound_email: input.inboundEmailId || null,
    p_graph_attachment: input.graphAttachmentId || null,
    p_accept_over: input.acceptOver,
    p_request_id: input.requestId,
  }, GOODS_IN_HINTS, FALLBACK);
}

/** Book in everything outstanding on one PO as one GRN (the one-click Mark received). */
export function receiveInFull(db: Db, purchaseOrderId: string, requestId: string = newRequestId()): Promise<MutationResult<ReceiveAnswer>> {
  return callRpc<ReceiveAnswer>(db, "receive_purchase_order_in_full", {
    p_po: purchaseOrderId, p_received_on: null, p_supplier_dn_ref: null, p_dn_attachment: null, p_inbound_email: null, p_graph_attachment: null, p_request_id: requestId,
  }, GOODS_IN_HINTS, FALLBACK);
}

export type ManyInFull = { status: "unavailable" } | { status: "done"; booked: string[]; failed: { id: string; message: string }[] };

/**
 * Mark received for several POs at once, each booked in full as its own GRN. If the very first call says the database update isn't applied, the
 * answer is "unavailable" and nothing was changed, so the page falls back to today's Mark received.
 */
export async function receiveManyInFull(db: Db, purchaseOrderIds: readonly string[]): Promise<ManyInFull> {
  const booked: string[] = [];
  const failed: { id: string; message: string }[] = [];
  for (const id of purchaseOrderIds) {
    const result = await receiveInFull(db, id);
    if (result.ok) booked.push(id);
    else if (result.unavailable && !booked.length && !failed.length) return { status: "unavailable" };
    else failed.push({ id, message: result.message });
  }
  return { status: "done", booked, failed };
}

/** Void the PO's latest goods receipt, with a reason (3 to 500 characters). */
export function voidReceipt(db: Db, goodsReceiptId: string, reason: string): Promise<MutationResult<ReceiveAnswer>> {
  return callRpc<ReceiveAnswer>(db, "void_goods_receipt", { p_grn: goodsReceiptId, p_reason: reason.trim() }, GOODS_IN_HINTS, "Couldn't void that goods receipt. Try again.");
}

/**
 * Which of `purchaseOrderIds` already have at least one non-void goods receipt (p191). Used when Goods in is switched off so the legacy
 * direct "Mark received" fallback never closes a partially-received PO without recording its remaining receipt lines.
 * Returns "unavailable" when p191 is not yet applied.
 */
export async function purchaseOrdersWithReceipts(db: Db, purchaseOrderIds: readonly string[]): Promise<Loaded<string[]>> {
  if (!purchaseOrderIds.length) return { status: "ready", value: [] };
  try {
    const { data, error } = await readByIds(purchaseOrderIds, (group) => db.from("goods_receipts").select("purchase_order_id")
      .in("purchase_order_id", group).is("voided_at", null) as unknown as PromiseLike<{ data: Array<{ purchase_order_id?: string }> | null; error: unknown }>);
    if (error) return readFailure(error, READ_ERROR);
    const ids = [...new Set((data ?? []).map((row) => row.purchase_order_id).filter((id): id is string => typeof id === "string" && id.length > 0))];
    return { status: "ready", value: ids };
  } catch (error) {
    return readFailure(error, READ_ERROR);
  }
}
