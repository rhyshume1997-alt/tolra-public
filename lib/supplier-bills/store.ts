/**
 * Supplier bills (Track F, proposal p193): every database read and write the bills screen makes. Reads go through the person's own session
 * (row security: admin and office of the company); every change goes through enter_supplier_bill, approve_supplier_bill, reject_supplier_bill
 * or void_supplier_bill. Nothing here writes a table directly, pays anything or talks to Xero.
 *
 * Inputs: a Supabase-shaped client (injected, so tests use a fake). Outputs: Loaded<T> / MutationResult values, never a throw.
 * Must not change: the function and argument names (the contract with p193), the unavailable-versus-error split (lib/supplier-side/db.ts),
 * and that amounts are sent as the strings the person typed (never rounded or worked out here).
 */
import { fetchAll } from "@/lib/fetch-all";
import { BILL_COLUMNS, BILL_HINTS, BILL_LINE_COLUMNS, type SupplierBill, type SupplierBillLine, rowToBill, rowToLine } from "@/lib/supplier-bills/bills";
import { type BillKind, type BillLineInput, toUnits } from "@/lib/supplier-bills/match";
import type { StoredPoItem } from "@/lib/purchase-order-lines";
import { callRpc, type Db, type Loaded, type MutationResult, readFailure } from "@/lib/supplier-side/db";

export const READ_ERROR = "Supplier bills can't be read right now.";
const FALLBACK = "Couldn't save the bill. Nothing was changed; try again.";
type Row = Record<string, unknown>;

/** Bills (with lines) for one purchase order, or for one supplier name (any case), oldest first. */
export async function loadBills(db: Db, filter: { purchaseOrderId: string } | { supplierName: string } | { all: true }): Promise<Loaded<SupplierBill[]>> {
  try {
    const { rows } = await fetchAll<Row>((from, to) => {
      let q = db.from("supplier_bills").select(BILL_COLUMNS);
      if ("purchaseOrderId" in filter) q = q.eq("purchase_order_id", filter.purchaseOrderId);
      if ("supplierName" in filter) q = q.ilike("supplier_name", filter.supplierName.replace(/[\\%_]/g, (c) => `\\${c}`));
      return q.order("bill_date").order("entered_at").order("id").range(from, to) as never;
    });
    const ids = rows.map((r) => String(r.id));
    const lines = new Map<string, SupplierBillLine[]>();
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const { rows: lineRows } = await fetchAll<Row>((from, to) =>
        db.from("supplier_bill_lines").select(BILL_LINE_COLUMNS).in("supplier_bill_id", chunk).order("line_no").order("id").range(from, to) as never);
      for (const row of lineRows) {
        const line = rowToLine(row);
        if (!line) return { status: "error", message: READ_ERROR };
        const key = String(row.supplier_bill_id);
        lines.set(key, [...(lines.get(key) ?? []), line]);
      }
    }
    const bills: SupplierBill[] = [];
    for (const row of rows) {
      const bill = rowToBill(row, (lines.get(String(row.id)) ?? []).sort((a, b) => a.lineNo - b.lineNo));
      if (!bill) return { status: "error", message: READ_ERROR };
      bills.push(bill);
    }
    return { status: "ready", value: bills };
  } catch (error) {
    return readFailure(error, READ_ERROR);
  }
}

export type MatchContext = {
  poId: string;
  poRef: string;
  supplier: string;
  status: string;
  items: StoredPoItem[];
  vatEnabled: boolean;
  /** purchase_orders.total_value: the PO's value when it has no described lines (an imported lump sum). */
  totalValue: string | number | null;
  received: Map<number, number>;
  billedBefore: Map<number, number>;
  /** Pence on approved bills less approved credit notes on this PO (not counting the excluded bill). */
  billedValuePence: bigint;
};

/** What the 3-way match needs for one PO: its lines and VAT, the goods booked in (void receipts left out), qty and value on approved bills less approved credit notes. */
export async function loadMatchContext(db: Db, poId: string, excludeBillId?: string | null): Promise<Loaded<MatchContext>> {
  try {
    const { data: po, error } = await db.from("purchase_orders").select("id, po_ref, po_number, supplier, status, items, vat_enabled, total_value").eq("id", poId).maybeSingle();
    if (error) return readFailure(error, READ_ERROR);
    if (!po) return { status: "error", message: "That purchase order wasn't found." };
    const { rows: receipts } = await fetchAll<Row>((from, to) => db.from("goods_receipts").select("id").eq("purchase_order_id", poId).is("voided_at", null).order("id").range(from, to) as never);
    const live = new Set(receipts.map((r) => String(r.id)));
    const { rows: received } = await fetchAll<Row>((from, to) => db.from("goods_receipt_lines").select("id, goods_receipt_id, po_line_index, qty_received").eq("purchase_order_id", poId).order("id").range(from, to) as never);
    const { rows: bills } = await fetchAll<Row>((from, to) => db.from("supplier_bills").select("id, kind, net").eq("purchase_order_id", poId).eq("status", "approved").order("id").range(from, to) as never);
    const others = bills.filter((b) => String(b.id) !== excludeBillId);
    let billedValuePence = BigInt(0);
    for (const b of others) {
      const pence = toUnits(String(b.net ?? ""), 2);
      if (pence === null) return { status: "error", message: READ_ERROR };
      billedValuePence += b.kind === "credit" ? -pence : pence;
    }
    // Qty already billed per PO line: approved bills less approved credit notes. The line id is selected so that two lines with the same
    // figures stay two rows (fetchAll drops rows it has already seen, by id).
    const credits = new Set(others.filter((b) => b.kind === "credit").map((b) => String(b.id)));
    const approved = others.map((b) => String(b.id));
    const billedRows: Row[] = [];
    for (let i = 0; i < approved.length; i += 100) {
      const chunk = approved.slice(i, i + 100);
      billedRows.push(...(await fetchAll<Row>((from, to) => db.from("supplier_bill_lines").select("id, supplier_bill_id, po_line_index, qty").in("supplier_bill_id", chunk).order("id").range(from, to) as never)).rows);
    }
    const add = (map: Map<number, number>, index: unknown, qty: unknown) => {
      if (typeof index !== "number" || !Number.isFinite(Number(qty))) return;
      map.set(index, Math.round(((map.get(index) ?? 0) + Number(qty)) * 1000) / 1000);
    };
    const receivedBy = new Map<number, number>();
    for (const r of received) if (live.has(String(r.goods_receipt_id))) add(receivedBy, r.po_line_index, r.qty_received);
    const billedBy = new Map<number, number>();
    for (const r of billedRows) add(billedBy, r.po_line_index, credits.has(String(r.supplier_bill_id)) ? -Number(r.qty) : r.qty);
    const row = po as Row;
    return {
      status: "ready",
      value: {
        poId, poRef: String(row.po_ref || row.po_number || "PO"), supplier: String(row.supplier ?? ""), status: String(row.status ?? ""),
        items: Array.isArray(row.items) ? (row.items as StoredPoItem[]) : [], vatEnabled: row.vat_enabled === true, received: receivedBy, billedBefore: billedBy,
        billedValuePence, totalValue: typeof row.total_value === "number" || typeof row.total_value === "string" ? row.total_value : null,
      },
    };
  } catch (error) {
    return readFailure(error, READ_ERROR);
  }
}

export type PoChoice = { id: string; ref: string; supplier: string; status: string };
/** Issued purchase orders to pick from (newest first), optionally for one supplier. */
export async function loadPoChoices(db: Db): Promise<Loaded<PoChoice[]>> {
  try {
    const { rows } = await fetchAll<Row>((from, to) =>
      db.from("purchase_orders").select("id, po_ref, po_number, supplier, status").not("status", "in", "(draft,cancelled)").order("created_at", { ascending: false }).range(from, to) as never);
    return { status: "ready", value: rows.map((r) => ({ id: String(r.id), ref: String(r.po_ref || r.po_number || "PO"), supplier: String(r.supplier ?? ""), status: String(r.status ?? "") })) };
  } catch (error) {
    return readFailure(error, "Purchase orders can't be read right now.");
  }
}

export type EnterBillInput = {
  kind: BillKind;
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
  lines: (BillLineInput & { description: string })[];
  filedDocumentId: string | null;
  poAttachmentId: string | null;
  inboundEmailId?: string | null;
  graphAttachmentId?: string | null;
  requestId: string;
};
export type BillAnswer = { supplier_bill_id: string; status: string; flags?: string[]; repeat?: boolean; approved_anyway?: boolean };

/** Save the bill or credit note as the person typed it. The database works out the match flags and returns them. */
export function enterBill(db: Db, input: EnterBillInput): Promise<MutationResult<BillAnswer>> {
  return callRpc<BillAnswer>(db, "enter_supplier_bill", {
    p_kind: input.kind,
    p_supplier: input.supplierId || null,
    p_supplier_name: input.supplierName.trim() || null,
    p_supplier_ref: input.supplierRef.trim(),
    p_bill_date: input.billDate,
    p_due_date: input.dueDate || null,
    p_po: input.purchaseOrderId || null,
    p_credits_bill: input.creditsBillId || null,
    p_net: input.net.trim(),
    p_vat: input.vat.trim(),
    p_total: input.total.trim(),
    p_lines: input.lines.map((l) => ({ po_line: l.poLine, description: l.description.trim(), qty: l.qty.trim(), unit_price: l.unitPrice.trim() })),
    p_filed_document: input.filedDocumentId || null,
    p_po_attachment: input.poAttachmentId || null,
    p_inbound_email: input.inboundEmailId || null,
    p_graph_attachment: input.graphAttachmentId || null,
    p_request_id: input.requestId,
  }, BILL_HINTS, FALLBACK);
}

/**
 * Approve for payment (admin or office). A reason is needed only when a blocking flag shows ("Approve anyway"); a bill on a PO with no lines also
 * needs the person's "approve without line match" tick. This marks the bill; it pays nothing.
 */
export function approveBill(db: Db, billId: string, reason: string | null, withoutLineMatch = false): Promise<MutationResult<BillAnswer>> {
  return callRpc<BillAnswer>(db, "approve_supplier_bill", { p_bill: billId, p_reason: reason?.trim() || null, p_without_line_match: withoutLineMatch },
    BILL_HINTS, "Couldn't approve the bill. Try again.");
}

export function rejectBill(db: Db, billId: string, reason: string): Promise<MutationResult<BillAnswer>> {
  return callRpc<BillAnswer>(db, "reject_supplier_bill", { p_bill: billId, p_reason: reason.trim() }, BILL_HINTS, "Couldn't reject the bill. Try again.");
}

export function voidBill(db: Db, billId: string, reason: string): Promise<MutationResult<BillAnswer>> {
  return callRpc<BillAnswer>(db, "void_supplier_bill", { p_bill: billId, p_reason: reason.trim() }, BILL_HINTS, "Couldn't void the bill. Try again.");
}

/** Voids a bill and every live credit note that names it, in one step (void_supplier_bill_with_credits): the way out when voidBill refuses with has_credits and the goods can no longer be booked in. */
export function voidBillWithCredits(db: Db, billId: string, reason: string): Promise<MutationResult<BillAnswer>> {
  return callRpc<BillAnswer>(db, "void_supplier_bill_with_credits", { p_bill: billId, p_reason: reason.trim() }, BILL_HINTS, "Couldn't void the bill and its credit notes. Try again.");
}
