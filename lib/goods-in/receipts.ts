/**
 * Goods in (Track F, proposal p191): the pure rules the Goods in panel shows and sends. No React, no I/O.
 *
 * Inputs: the PO's stored items (purchase_orders.items JSONB), its goods receipts as loaded, and what the person typed.
 * Outputs: each PO line's ordered / received / outstanding qty, the {line, qty} list for receive_purchase_order_lines, and which receipt may be voided, and the open PO's row
 * as last loaded (so the dialog's status follows a Book in or Void).
 * Must not change: a line is named by its INDEX in the items array (stable once a PO is issued: purchase_order_issue_lock); a line with no
 * description is not a line (as the PO form, lib/purchase-order-lines.ts); a missing or unreadable qty counts as 1 (as goods_in_line_qty in p191);
 * voided receipts count for nothing. These match the SQL, so the panel never offers what the database would refuse.
 */
import type { StoredPoItem } from "@/lib/purchase-order-lines";

export const MAX_RECEIPT_QTY = 1_000_000;

export type GoodsReceiptLine = { id: string; lineIndex: number; description: string; qtyOrdered: number; qtyReceived: number };
export type GoodsReceipt = {
  id: string;
  grnNo: string;
  receivedOn: string;
  supplierDnRef: string | null;
  supplierDnAttachmentId: string | null;
  inboundEmailId: string | null;
  inFull: boolean;
  overDeliveryAccepted: boolean;
  poStatusBefore: string;
  poStatusAfter: string;
  receivedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
  lines: GoodsReceiptLine[];
};

export type LineProgress = { index: number; description: string; ordered: number; received: number; outstanding: number };

/** The ordered qty of a stored line, as p191's goods_in_line_qty reads it. */
export function orderedQty(item: StoredPoItem | null | undefined): number {
  const raw = item?.qty as unknown;
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw : "";
  if (!/^[0-9]{1,10}(\.[0-9]{1,6})?$/.test(text)) return 1;
  return round3(Number(text));
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const describes = (item: StoredPoItem | null | undefined) => typeof item?.description === "string" && item.description.trim().length > 0;

/** Every described PO line (first 50) with what has been booked in by receipts that are not void. */
export function lineProgress(items: readonly StoredPoItem[] | null | undefined, receipts: readonly GoodsReceipt[]): LineProgress[] {
  const got = new Map<number, number>();
  for (const receipt of receipts) {
    if (receipt.voidedAt) continue;
    for (const line of receipt.lines) got.set(line.lineIndex, round3((got.get(line.lineIndex) ?? 0) + line.qtyReceived));
  }
  return (items ?? []).slice(0, 50).flatMap((item, index) => {
    if (!describes(item)) return [];
    const ordered = orderedQty(item);
    const received = got.get(index) ?? 0;
    return [{ index, description: String(item.description).trim(), ordered, received, outstanding: Math.max(0, round3(ordered - received)) }];
  });
}

/** True when every described line has its ordered qty booked in (a PO with no lines never is, until booked in full). */
export function fullyReceived(progress: readonly LineProgress[]): boolean {
  return progress.length > 0 && progress.every((line) => line.received >= line.ordered);
}

/** What the person typed per line index ("" or missing = not this time). */
export type EnteredQty = Readonly<Record<number, string>>;

export type ReceivePlan = { lines: { line: number; qty: number }[]; problems: string[]; over: number[] };

/** The qty boxes pre-filled with each line's outstanding qty (the usual case: the whole delivery arrived). */
export function prefillOutstanding(progress: readonly LineProgress[]): Record<number, string> {
  return Object.fromEntries(progress.filter((line) => line.outstanding > 0).map((line) => [line.index, String(line.outstanding)]));
}

/** The {line, qty} list to send, the problems that stop it, and the lines that would go over what was ordered (needs the over-delivery tick). */
export function planReceipt(progress: readonly LineProgress[], entered: EnteredQty): ReceivePlan {
  const lines: ReceivePlan["lines"] = [];
  const problems: string[] = [];
  const over: number[] = [];
  for (const line of progress) {
    const text = String(entered[line.index] ?? "").trim();
    if (!text) continue;
    if (!/^[0-9]{1,7}(\.[0-9]{1,3})?$/.test(text) || Number(text) <= 0 || Number(text) > MAX_RECEIPT_QTY) {
      problems.push(`Line ${line.index + 1}: enter a quantity above 0 (up to 3 decimal places).`);
      continue;
    }
    const qty = Number(text);
    // In whole thousandths, as the SQL's exact numeric does (0.1 + 0.2 is not more than 0.3).
    if (Math.round(line.received * 1000) + Math.round(qty * 1000) > Math.round(line.ordered * 1000)) over.push(line.index);
    lines.push({ line: line.index, qty });
  }
  if (!lines.length && !problems.length) problems.push("Enter the quantity received on at least one line.");
  return { lines, problems, over };
}

/** The one receipt that may be voided: the latest that isn't void, while the PO still shows the status it set. Otherwise null. */
export function voidableReceiptId(receipts: readonly GoodsReceipt[], poStatus: string | null | undefined): string | null {
  const live = receipts.filter((r) => !r.voidedAt).sort((a, b) => (a.receivedAt === b.receivedAt ? a.id.localeCompare(b.id) : a.receivedAt.localeCompare(b.receivedAt)));
  const latest = live[live.length - 1];
  return latest && latest.poStatusAfter === String(poStatus ?? "").trim().toLowerCase() ? latest.id : null;
}

/** Whether this PO can be booked in at all (the same statuses p191 accepts). */
/** The open PO row as last loaded: the same id from the reloaded list, or the row as it was opened when the list doesn't have it. */
export function latestPoRow<T extends { id: string }>(opened: T | null, rows: readonly T[]): T | null {
  if (!opened) return null;
  return rows.find((row) => row.id === opened.id) ?? opened;
}

export function canBookIn(status: string | null | undefined): boolean {
  return ["issued", "sent", "confirmed", "partial_received"].includes(String(status ?? "").trim().toLowerCase());
}

/** The database's hints for goods in, in plain words (lib/supplier-side/db.ts supplierSideErrorMessage). */
export const GOODS_IN_HINTS: Readonly<Record<string, string>> = {
  not_receivable: "This purchase order can't be booked in: it is a draft, cancelled or already fully received. Refresh and check its status.",
  over_received: "That is more than was ordered. Tick \"Accept over-delivery\" if it really arrived.",
  not_latest: "Only the latest goods receipt can be voided.",
  po_changed: "The purchase order has changed since this goods receipt, so it can't be voided. Refresh and check.",
  already_voided: "This goods receipt is already void.",
  bills_matched: "Bills have been approved against these goods. Void or credit those bills first, then void the goods receipt.",
  bad_lines: "Enter the quantity received on at least one line.",
  bad_line: "A line isn't on this purchase order any more. Refresh and try again.",
  bad_qty: "Each quantity must be more than 0 (up to 3 decimal places).",
  bad_date: "The received date must be today or within the last year.",
  bad_ref: "The delivery note number is too long (100 characters at most).",
  bad_attachment: "The delivery note file must be one of this purchase order's files.",
  bad_email: "That email isn't one of your company's.",
  bad_reason: "Say why it is being voided (3 to 500 characters).",
  request_reused: "Something went wrong with that request. Refresh and try again.",
};
