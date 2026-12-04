/**
 * BOUNDARY (Module 4 — Purchase Orders): pure line-item state, validation, total calculation, and DB payload helpers
 * for multi-line draft Purchase Orders using the existing purchase_orders.items JSONB array.
 * Inputs: editable PO line drafts, stored JSONB items, VAT settings, and PO status.
 * Outputs: validated schema lines, JSONB items payload, ex-VAT subtotal, VAT preview totals, and draft-edit eligibility.
 * Must not change: zero database migrations; stored JSONB keys MUST remain { description, qty, unit_price, vat_pct, vat_exempt }
 * so PurchaseOrderPDF, /purchase-orders/[id]/print, and purchaseOrderTotalIncVat stay 100% compatible; only 'draft' POs may edit lines.
 */
import { documentTotals } from "@/lib/money";
import { ValidationError } from "@/lib/validation/schemas";
import { fromVatChoice, toVatChoice, type VatChoice } from "@/lib/vat";

export const MAX_PO_LINES = 50;

/** A saved PO line as stored in public.purchase_orders.items JSONB. */
export type StoredPoItem = {
  description?: string;
  qty?: number;
  unit_price?: number;
  vat_pct?: number;
  vat_exempt?: boolean;
};

/** One editable row in the New PO or Edit Draft PO form. */
export type PoLineDraft = {
  key: number;
  description: string;
  qty: string;
  unitPrice: string;
};

export type SavedPoLinePayload = {
  description: string;
  qty: number;
  unit_price: number;
  vat_pct?: number;
  vat_exempt?: boolean;
};

export type PoLineSummary = {
  index: number;
  description: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
};

/** Only draft purchase orders allow changing line items or order value (migration 027 issue-lock trigger). */
export function canEditPoLines(status: string | null | undefined): boolean {
  return String(status ?? "").trim().toLowerCase() === "draft";
}

/** One fresh editable line row (matches the legacy default: qty 1, blank description & price). */
export function emptyPoLine(key = 1): PoLineDraft {
  return { key, description: "", qty: "1", unitPrice: "" };
}

/** Next monotonic key for adding a line row without colliding with existing React keys. */
export function nextPoLineKey(lines: readonly PoLineDraft[]): number {
  return lines.reduce((max, line) => Math.max(max, line.key), 0) + 1;
}

/** Converts stored JSONB items into editable draft rows; returns [] for legacy lump-sum POs with no items. */
export function poDraftLinesFromItems(items?: readonly StoredPoItem[] | null): PoLineDraft[] {
  const valid = (items ?? []).filter((item) => typeof item.description === "string" && item.description.trim().length > 0);
  return valid.map((item, idx) => ({
    key: idx + 1,
    description: String(item.description ?? ""),
    qty: item.qty === undefined || item.qty === null ? "1" : String(item.qty),
    unitPrice: item.unit_price === undefined || item.unit_price === null ? "0" : String(item.unit_price),
  }));
}

/** Extracts the saved VAT choice from the first item that carries VAT info, or falls back to the company default. */
export function poVatChoiceFromItems(items: readonly StoredPoItem[] | null | undefined, fallback: VatChoice): VatChoice {
  const first = (items ?? []).find((item) => item.vat_exempt !== undefined || item.vat_pct !== undefined);
  if (!first) return fallback;
  return toVatChoice(first.vat_pct, first.vat_exempt);
}

/** Live preview totals for <VatTotals /> while editing one or more PO lines. */
export function poDraftTotals(
  drafts: readonly PoLineDraft[],
  vatChoice: VatChoice,
  options: { vatEnabled: boolean; standardRate: number },
): ReturnType<typeof documentTotals> {
  const lineVat = fromVatChoice(vatChoice);
  const lines = drafts.map((line) => ({
    quantity: Number(line.qty) || 0,
    unitPrice: Number(line.unitPrice) || 0,
    ...lineVat,
  }));
  return documentTotals(lines, 0, { vatEnabled: options.vatEnabled, standardRate: options.standardRate });
}

/**
 * Validates editable PO lines and produces:
 * - `schemaLines` for purchaseOrderSaveSchema
 * - `storedItems` for public.purchase_orders.items JSONB
 * - `subtotal` (ex VAT) for public.purchase_orders.total_value
 */
export function parsePoLinesForSave(
  drafts: readonly PoLineDraft[],
  vatChoice: VatChoice,
): {
  schemaLines: Array<{ description: string; quantity: number; unitPrice: number }>;
  storedItems: SavedPoLinePayload[];
  subtotal: number;
} {
  if (!drafts.length) {
    throw new ValidationError("Add at least one line item.");
  }
  if (drafts.length > MAX_PO_LINES) {
    throw new ValidationError(`A purchase order can have at most ${MAX_PO_LINES} line items.`);
  }

  const lineVat = fromVatChoice(vatChoice);
  const schemaLines: Array<{ description: string; quantity: number; unitPrice: number }> = [];
  const storedItems: SavedPoLinePayload[] = [];

  for (let i = 0; i < drafts.length; i += 1) {
    const rowNum = i + 1;
    const description = drafts[i].description.trim();
    if (!description) {
      throw new ValidationError(drafts.length === 1 ? "Enter an item description." : `Line ${rowNum}: enter a description.`);
    }
    if (description.length > 500) {
      throw new ValidationError(drafts.length === 1 ? "Item description is too long (500 characters max)." : `Line ${rowNum}: description is too long (500 characters max).`);
    }
    const quantity = Number(drafts[i].qty);
    if (!Number.isFinite(quantity) || quantity <= 0 || drafts[i].qty.trim() === "") {
      throw new ValidationError(drafts.length === 1 ? "Enter a quantity greater than zero." : `Line ${rowNum}: enter a quantity greater than zero.`);
    }
    const unitPrice = Number(drafts[i].unitPrice);
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || drafts[i].unitPrice.trim() === "") {
      throw new ValidationError(drafts.length === 1 ? "Enter a valid unit price (ex VAT)." : `Line ${rowNum}: enter a valid unit price (ex VAT).`);
    }

    schemaLines.push({ description, quantity, unitPrice });
    storedItems.push({
      description,
      qty: quantity,
      unit_price: unitPrice,
      vat_pct: lineVat.vatPct,
      vat_exempt: lineVat.vatExempt,
    });
  }

  const subtotal = documentTotals(
    schemaLines.map((line) => ({ quantity: line.quantity, unitPrice: line.unitPrice, vatPct: 0 })),
  ).subtotal;

  return { schemaLines, storedItems, subtotal };
}

/** Read-only summary rows for displaying stored PO items inside the View dialog. */
export function poItemSummaryLines(items?: readonly StoredPoItem[] | null): PoLineSummary[] {
  const valid = (items ?? []).filter((item) => typeof item.description === "string" && item.description.trim().length > 0);
  return valid.map((item, index) => {
    const qty = Number(item.qty || 1);
    const unitPrice = Number(item.unit_price || 0);
    return {
      index,
      description: String(item.description).trim(),
      qty,
      unitPrice,
      lineTotal: Math.round(qty * unitPrice * 100) / 100,
    };
  });
}
