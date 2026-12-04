/**
 * BOUNDARY (Module 3 — Sales Orders): read-only loader and PDF/print line mapper for public.sales_order_lines.
 * Inputs: a Supabase-shaped read client, a sales order summary (id, optional quoteId, ref, ex-VAT value, optional header VAT),
 * and an optional migration-068 capability check.
 * Outputs: ordered SalesOrderLine rows (or [] for legacy/manual lump-sum orders with no lines) and PdfLineItem[] for SalesOrderPDF
 * and /sales-orders/[id]/print. Throws on database read errors — never silently pretends a failed read is empty.
 * Must not change: strictly READ-ONLY (never calls ensure_sales_order_lines or writes any table, so support/aal1 sessions stay safe);
 * when an order has 0 lines, salesOrderPdfLines() MUST return the exact legacy single-line lump-sum fallback.
 */
import type { PdfLineItem } from "@/components/pdf/BaseDocumentPDF";
import { databaseHas068 } from "@/lib/db-features";
import { describedLine } from "@/lib/quote-versions";

export type SalesOrderLine = {
  id: string;
  position: number;
  description: string;
  quantity: number;
  unitPrice: number;
  vatPct?: number;
  vatExempt?: boolean;
  partNumber: string | null;
  drawingNumber: string | null;
  drawingRevision: string | null;
};

export type SalesOrderLineOrderRef = {
  id?: string | null;
  quoteId?: string | null;
  value: number;
};

export type SalesOrderFallbackOrder = {
  ref: string;
  value: number;
  vatPct?: number;
  vatExempt?: boolean;
};

type QueryResult = PromiseLike<{ data: unknown; error: unknown }>;
export type SalesOrderReadClient = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        order: (column: string, options?: { ascending?: boolean }) => QueryResult;
        eq: (column: string, value: boolean) => {
          order: (column: string, options?: { ascending?: boolean }) => QueryResult;
        };
      };
    };
  };
};

const toOptionalNumber = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};

const toNullableString = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

const roundPence = (value: number): number => Math.round(value * 100) / 100;

/** Ex-VAT line total rounded to whole pence, matching SQL round(quantity * unit_price, 2). */
export function salesOrderLineTotal(line: Pick<SalesOrderLine, "quantity" | "unitPrice">): number {
  return roundPence(line.quantity * line.unitPrice);
}

function mapRawLines(rows: unknown): SalesOrderLine[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((raw, index) => {
    const row = raw as Record<string, unknown>;
    return {
      id: String(row.id ?? index),
      position: Number(row.position ?? index),
      description: String(row.description ?? ""),
      quantity: Number(row.quantity ?? 0),
      unitPrice: Number(row.unit_price ?? 0),
      vatPct: toOptionalNumber(row.vat_pct),
      vatExempt: row.vat_exempt === null || row.vat_exempt === undefined ? undefined : Boolean(row.vat_exempt),
      partNumber: toNullableString(row.part_number),
      drawingNumber: toNullableString(row.drawing_number),
      drawingRevision: toNullableString(row.drawing_revision),
    };
  });
}

/**
 * Read-only lookup of a sales order's lines.
 * 1) Reads public.sales_order_lines first.
 * 2) If none have been materialized yet on a quote-linked order, reads non-declined quote_line_items
 *    ONLY when their rounded net total matches the sales order's total_value (mirroring ensure_sales_order_lines).
 * 3) Returns [] for manual lump-sum orders with no stored lines.
 */
export async function loadSalesOrderLines(
  client: SalesOrderReadClient | null | undefined,
  order: SalesOrderLineOrderRef,
  has068: () => Promise<boolean> = databaseHas068,
): Promise<SalesOrderLine[]> {
  if (!client || !order.id) return [];
  const withPartFields = await has068();
  const baseColumns = "id, position, description, quantity, unit_price, vat_pct, vat_exempt";
  const partColumns = withPartFields ? ", part_number, drawing_number, drawing_revision" : "";

  const soResult = await client
    .from("sales_order_lines")
    .select(`${baseColumns}${partColumns}`)
    .eq("sales_order_id", order.id)
    .order("position", { ascending: true });
  if (soResult.error) throw soResult.error;

  const stored = mapRawLines(soResult.data);
  if (stored.length > 0) return stored;

  if (!order.quoteId) return [];

  const quoteCols = withPartFields ? `${baseColumns}${partColumns}, declined` : baseColumns;
  const quoteQuery = client.from("quote_line_items").select(quoteCols).eq("quote_id", order.quoteId);
  const quoteResult = withPartFields
    ? await quoteQuery.eq("declined", false).order("position", { ascending: true })
    : await quoteQuery.order("position", { ascending: true });
  if (quoteResult.error) throw quoteResult.error;

  const quoteLines = mapRawLines(quoteResult.data).filter((line) => line.description.trim() !== "" && line.quantity > 0);
  if (!quoteLines.length) return [];

  const quoteSum = roundPence(quoteLines.reduce((sum, line) => sum + salesOrderLineTotal(line), 0));
  if (quoteSum <= 0 || quoteSum !== roundPence(order.value)) return [];
  return quoteLines;
}

export type SalesOrderPdfLineItem = PdfLineItem & { unitPrice: number };

/**
 * Maps stored sales order lines into PdfLineItem[] for SalesOrderPDF and /sales-orders/[id]/print.
 * When `lines` is empty, returns the exact legacy single-line lump-sum fallback so older/manual orders never change.
 */
export function salesOrderPdfLines(order: SalesOrderFallbackOrder, lines: readonly SalesOrderLine[]): SalesOrderPdfLineItem[] {
  if (!lines.length) {
    return [
      {
        description: `Customer order ${order.ref}`,
        quantity: 1,
        unitPrice: order.value,
        vatPct: order.vatPct,
        vatExempt: order.vatExempt,
      },
    ];
  }

  return lines.map((line) => ({
    description: describedLine(line.description, {
      partNumber: line.partNumber,
      drawingNumber: line.drawingNumber,
      drawingRevision: line.drawingRevision,
    }),
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    vatPct: line.vatPct ?? order.vatPct,
    vatExempt: line.vatExempt !== undefined ? line.vatExempt : order.vatExempt,
  }));
}
