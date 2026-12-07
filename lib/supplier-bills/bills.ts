/**
 * Supplier bills (Track F, proposal p193): the bill as the screens use it, the plain-words sentence for each database hint, and the supplier
 * statement check. Pure (no React, no I/O).
 *
 * Inputs: supplier_bills and supplier_bill_lines rows as read; for the statement, one supplier's bills, the balance typed from their statement
 * and the refs on it. Outputs: SupplierBill values; what is left to credit on a bill; the statement's totals, difference and refs Tolra hasn't got.
 * The statement check saves nothing.
 * Must not change: money is read and summed in whole pence (BigInt), never floating point; a row that does not look like a bill is never
 * guessed into one; a void or rejected bill counts for nothing in the statement.
 */
import { penceToPounds, toUnits } from "@/lib/supplier-bills/match";

export type BillStatus = "entered" | "approved" | "rejected" | "void";
export type SupplierBillLine = { id: string; lineNo: number; poLineIndex: number | null; description: string; qty: string; unitPrice: string; net: string };
export type SupplierBill = {
  id: string;
  kind: "bill" | "credit";
  supplierId: string | null;
  supplierName: string;
  supplierRef: string;
  billDate: string;
  dueDate: string | null;
  purchaseOrderId: string | null;
  creditsBillId: string | null;
  net: string;
  vat: string;
  total: string;
  matchFlags: string[];
  filedDocumentId: string | null;
  poAttachmentId: string | null;
  inboundEmailId: string | null;
  status: BillStatus;
  enteredAt: string;
  approvedAt: string | null;
  approvedFlags: string[] | null;
  approveReason: string | null;
  rejectReason: string | null;
  voidReason: string | null;
  lines: SupplierBillLine[];
};

export const BILL_COLUMNS = "id, kind, supplier_id, supplier_name, supplier_ref, bill_date, due_date, purchase_order_id, credits_bill_id, net, vat, total, match_flags, filed_document_id, po_attachment_id, inbound_email_id, status, entered_at, approved_at, approved_flags, approve_reason, reject_reason, void_reason";
export const BILL_LINE_COLUMNS = "id, supplier_bill_id, line_no, po_line_index, description, qty, unit_price, net";

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const money = (v: unknown) => (typeof v === "number" || typeof v === "string") && toUnits(String(v), 2) !== null ? penceToPounds(toUnits(String(v), 2) as bigint) : null;
const strings = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null);

export function rowToLine(row: Row | null | undefined): SupplierBillLine | null {
  if (!row || typeof row.id !== "string" || typeof row.line_no !== "number") return null;
  const net = money(row.net);
  if (net === null) return null;
  return {
    id: row.id, lineNo: row.line_no, poLineIndex: typeof row.po_line_index === "number" ? row.po_line_index : null, description: String(row.description ?? ""),
    qty: String(row.qty ?? ""), unitPrice: String(row.unit_price ?? ""), net,
  };
}

export function rowToBill(row: Row | null | undefined, lines: SupplierBillLine[]): SupplierBill | null {
  if (!row || typeof row.id !== "string" || (row.kind !== "bill" && row.kind !== "credit") || typeof row.supplier_name !== "string" || typeof row.supplier_ref !== "string") return null;
  if (row.status !== "entered" && row.status !== "approved" && row.status !== "rejected" && row.status !== "void") return null;
  const net = money(row.net);
  const vat = money(row.vat);
  const total = money(row.total);
  const flags = strings(row.match_flags);
  if (net === null || vat === null || total === null || flags === null || typeof row.bill_date !== "string" || typeof row.entered_at !== "string") return null;
  return {
    id: row.id, kind: row.kind, supplierId: str(row.supplier_id), supplierName: row.supplier_name, supplierRef: row.supplier_ref, billDate: row.bill_date,
    dueDate: str(row.due_date), purchaseOrderId: str(row.purchase_order_id), creditsBillId: str(row.credits_bill_id), net, vat, total, matchFlags: flags,
    filedDocumentId: str(row.filed_document_id), poAttachmentId: str(row.po_attachment_id), inboundEmailId: str(row.inbound_email_id), status: row.status,
    enteredAt: row.entered_at, approvedAt: str(row.approved_at), approvedFlags: strings(row.approved_flags), approveReason: str(row.approve_reason),
    rejectReason: str(row.reject_reason), voidReason: str(row.void_reason), lines,
  };
}

export const BILL_HINTS: Readonly<Record<string, string>> = {
  request_reused: "Something went wrong with that request. Refresh and try again.",
  bad_kind: "Something went wrong with that request. Refresh and try again.",
  bad_supplier: "Enter the supplier.",
  bad_ref: "Enter the supplier's invoice or credit note number (100 characters at most).",
  bad_date: "Check the dates: the bill date must be within the last three years, and the due date on or after it.",
  bad_amount: "Amounts must be 0 or more, in pounds and pence.",
  bad_total: "The total must be the net plus the VAT.",
  bad_credit_link: "A credit note can only name a live bill from the same supplier, on the same purchase order.",
  bad_po: "The purchase order must be one of yours and issued.",
  bad_lines: "Each line needs a description (up to 100 lines).",
  bad_line: "A line isn't on the purchase order, or is billed twice on this bill.",
  bad_qty: "Each quantity must be more than 0 (up to 3 decimal places).",
  bad_price: "Each unit price must be 0 or more (up to 4 decimal places).",
  bad_file: "The file must be a filed supplier bill or credit note.",
  bad_attachment: "The file must be one of this purchase order's files.",
  bad_email: "That email isn't one of your company's.",
  duplicate_ref: "That supplier ref is already entered for this supplier.",
  needs_reason: "This bill doesn't match the order or the goods received. Say why it should be approved anyway.",
  needs_line_match_confirm: "This bill has no lines matched to the purchase order. Check the PO and bill figures, then tick \"Approve without line match\".",
  wrong_state: "This bill has already been dealt with. Refresh to see it.",
  has_credits: "A credit note names this bill. Void the credit note first.",
  credit_needed: "Voiding this credit note would put more billed than was received. Book the goods in, or void the bill it credits, first.",
  bad_reason: "Give a reason (3 to 500 characters).",
};

/**
 * For a credit note naming a bill: the net and VAT pence left to credit on that bill (its net and VAT, less approved credit notes naming it
 * other than this one). Nothing is left on a bill that is rejected or void. Null when the bill isn't in the list (the database checks it again).
 */
export function creditRoom(bills: readonly SupplierBill[], creditedBillId: string, excludeId?: string | null): { netPence: bigint; vatPence: bigint } | null {
  const bill = bills.find((b) => b.id === creditedBillId && b.kind === "bill");
  if (!bill) return null;
  const credits = bills.filter((c) => c.kind === "credit" && c.status === "approved" && c.creditsBillId === bill.id && c.id !== excludeId);
  const live = bill.status === "entered" || bill.status === "approved";
  const sum = (pick: (b: SupplierBill) => string) => credits.reduce((a, c) => a + (toUnits(pick(c), 2) as bigint), BigInt(0));
  return {
    netPence: (live ? (toUnits(bill.net, 2) as bigint) : BigInt(0)) - sum((c) => c.net),
    vatPence: (live ? (toUnits(bill.vat, 2) as bigint) : BigInt(0)) - sum((c) => c.vat),
  };
}

/** A bill's total in pence, signed: a credit counts against the supplier's balance. */
const signedPence = (bill: Pick<SupplierBill, "kind" | "total">) => (toUnits(bill.total, 2) as bigint) * (bill.kind === "credit" ? BigInt(-1) : BigInt(1));

export type StatementCheck = {
  bills: SupplierBill[];
  approved: string;
  awaiting: string;
  inTolra: string;
  /** The typed balance less what Tolra holds (approved and awaiting), or null when no valid balance was typed. */
  difference: string | null;
  /** Refs on the statement with no live bill or credit in Tolra (case and spaces ignored). */
  missingRefs: string[];
};

/** Splits pasted statement refs on new lines, commas and semicolons. */
export function statementRefs(text: string): string[] {
  return [...new Set(text.split(/[\n,;]+/).map((r) => r.trim()).filter(Boolean))];
}

/** One supplier's bills and credits, oldest first, against the balance typed from their statement. Nothing is saved. */
export function checkStatement(bills: readonly SupplierBill[], balance: string, refsText: string): StatementCheck {
  const live = bills.filter((b) => b.status === "approved" || b.status === "entered");
  const sum = (list: SupplierBill[]) => list.reduce((a, b) => a + signedPence(b), BigInt(0));
  const approved = sum(live.filter((b) => b.status === "approved"));
  const awaiting = sum(live.filter((b) => b.status === "entered"));
  const typed = /^-?[0-9]{1,8}(\.[0-9]{1,2})?$/.test(balance.trim()) ? toUnits(balance, 2) : null;
  const known = new Set(live.map((b) => b.supplierRef.replace(/\s+/g, "").toLowerCase()));
  return {
    bills: [...bills].sort((a, b) => a.billDate.localeCompare(b.billDate) || a.enteredAt.localeCompare(b.enteredAt)),
    approved: penceToPounds(approved),
    awaiting: penceToPounds(awaiting),
    inTolra: penceToPounds(approved + awaiting),
    difference: typed === null ? null : penceToPounds(typed - approved - awaiting),
    missingRefs: statementRefs(refsText).filter((r) => !known.has(r.replace(/\s+/g, "").toLowerCase())),
  };
}
