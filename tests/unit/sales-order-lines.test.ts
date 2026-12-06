/**
 * Unit tests for Module 3 Sales Order line-item loading, fallback, and PDF/print mapping (lib/sales-order-lines.ts).
 */
import { describe, expect, it, vi } from "vitest";

import { documentTotals } from "@/lib/money";
import {
  loadSalesOrderLines,
  salesOrderLineTotal,
  salesOrderPdfLines,
  type SalesOrderLine,
  type SalesOrderReadClient,
} from "@/lib/sales-order-lines";

type FakeReply = { data: unknown; error: unknown };

function makeClient(replies: Record<string, FakeReply>) {
  const calls: Array<{ table: string; columns: string; eqs: Array<[string, unknown]> }> = [];
  const client: SalesOrderReadClient = {
    from(table: string) {
      return {
        select(columns: string) {
          const eqs: Array<[string, unknown]> = [];
          const run = () => {
            calls.push({ table, columns, eqs });
            const reply = replies[table] ?? { data: [], error: null };
            return Promise.resolve(reply);
          };
          return {
            eq(col: string, val: string) {
              eqs.push([col, val]);
              return {
                order() {
                  return run();
                },
                eq(col2: string, val2: boolean) {
                  eqs.push([col2, val2]);
                  return {
                    order() {
                      return run();
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
  return { client, calls };
}

describe("loadSalesOrderLines", () => {
  it("returns stored sales_order_lines with 068 part/drawing/revision fields when present", async () => {
    const { client, calls } = makeClient({
      sales_order_lines: {
        data: [
          {
            id: "line-1",
            position: 0,
            description: "Manifold block, 6082-T6",
            quantity: 10,
            unit_price: 85.5,
            vat_pct: 20,
            vat_exempt: false,
            part_number: "MB-2210",
            drawing_number: "D-5521",
            drawing_revision: "B",
          },
          {
            id: "line-2",
            position: 1,
            description: "First-off inspection",
            quantity: 1,
            unit_price: 120,
            vat_pct: 20,
            vat_exempt: false,
            part_number: " ",
            drawing_number: null,
            drawing_revision: null,
          },
        ],
        error: null,
      },
    });

    const lines = await loadSalesOrderLines(client, { id: "so-1", quoteId: "q-1", value: 975 }, async () => true);

    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe("sales_order_lines");
    expect(calls[0].columns).toContain("part_number");
    expect(lines).toEqual([
      {
        id: "line-1",
        position: 0,
        description: "Manifold block, 6082-T6",
        quantity: 10,
        unitPrice: 85.5,
        vatPct: 20,
        vatExempt: false,
        partNumber: "MB-2210",
        drawingNumber: "D-5521",
        drawingRevision: "B",
      },
      {
        id: "line-2",
        position: 1,
        description: "First-off inspection",
        quantity: 1,
        unitPrice: 120,
        vatPct: 20,
        vatExempt: false,
        partNumber: null,
        drawingNumber: null,
        drawingRevision: null,
      },
    ]);
  });

  it("omits 068 columns before migration 068", async () => {
    const { client, calls } = makeClient({
      sales_order_lines: {
        data: [{ id: "l1", position: 0, description: "Bracket", quantity: 5, unit_price: 20, vat_pct: 20, vat_exempt: false }],
        error: null,
      },
    });

    const lines = await loadSalesOrderLines(client, { id: "so-1", value: 100 }, async () => false);

    expect(calls[0].columns).not.toContain("part_number");
    expect(lines).toHaveLength(1);
    expect(lines[0].partNumber).toBeNull();
  });

  it("falls back read-only to non-declined quote_line_items when sales_order_lines are not materialized yet and totals match", async () => {
    const { client, calls } = makeClient({
      sales_order_lines: { data: [], error: null },
      quote_line_items: {
        data: [
          { id: "ql-1", position: 0, description: "Spindle shaft", quantity: 4, unit_price: 50, vat_pct: 20, vat_exempt: false, part_number: "SS-01", drawing_number: "DR-9", drawing_revision: "A" },
          { id: "ql-2", position: 1, description: "Heat treat", quantity: 1, unit_price: 75, vat_pct: 20, vat_exempt: false, part_number: null, drawing_number: null, drawing_revision: null },
        ],
        error: null,
      },
    });

    const lines = await loadSalesOrderLines(client, { id: "so-1", quoteId: "q-1", value: 275 }, async () => true);

    expect(calls.map((c) => c.table)).toEqual(["sales_order_lines", "quote_line_items"]);
    expect(calls[1].eqs).toEqual([["quote_id", "q-1"], ["declined", false]]);
    expect(lines).toHaveLength(2);
    expect(lines[0].partNumber).toBe("SS-01");
  });

  it("returns [] when unmaterialized quote lines do not match the sales order value (edited manual total)", async () => {
    const { client } = makeClient({
      sales_order_lines: { data: [], error: null },
      quote_line_items: {
        data: [{ id: "ql-1", position: 0, description: "Spindle shaft", quantity: 4, unit_price: 50, vat_pct: 20, vat_exempt: false }],
        error: null,
      },
    });

    const lines = await loadSalesOrderLines(client, { id: "so-1", quoteId: "q-1", value: 350 }, async () => true);
    expect(lines).toEqual([]);
  });

  it("returns [] cleanly for legacy/manual lump-sum orders with no stored lines and no quoteId", async () => {
    const { client, calls } = makeClient({ sales_order_lines: { data: [], error: null } });

    const lines = await loadSalesOrderLines(client, { id: "so-manual", value: 1200 }, async () => true);
    expect(lines).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("returns [] without querying when order has no id or client is null", async () => {
    const has068 = vi.fn(async () => true);
    expect(await loadSalesOrderLines(null, { id: "so-1", value: 100 }, has068)).toEqual([]);
    const { client, calls } = makeClient({});
    expect(await loadSalesOrderLines(client, { id: undefined, value: 100 }, has068)).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(has068).not.toHaveBeenCalled();
  });

  it("throws database errors instead of silently returning empty lines", async () => {
    const boom = { code: "42501", message: "permission denied" };
    const { client } = makeClient({ sales_order_lines: { data: null, error: boom } });

    await expect(loadSalesOrderLines(client, { id: "so-1", value: 100 }, async () => true)).rejects.toEqual(boom);
  });
});

describe("salesOrderPdfLines & salesOrderLineTotal", () => {
  it("falls back to the exact legacy single lump-sum line when lines are empty", () => {
    const pdfLines = salesOrderPdfLines({ ref: "PO-4412", value: 1450.5, vatPct: 20, vatExempt: false }, []);

    expect(pdfLines).toEqual([
      {
        description: "Customer order PO-4412",
        quantity: 1,
        unitPrice: 1450.5,
        vatPct: 20,
        vatExempt: false,
      },
    ]);
  });

  it("maps multi-line orders with part/drawing/revision references and inherits header VAT when line VAT is unset", () => {
    const lines: SalesOrderLine[] = [
      {
        id: "1",
        position: 0,
        description: "Manifold block",
        quantity: 10,
        unitPrice: 86.5,
        vatPct: 20,
        vatExempt: false,
        partNumber: "MB-2210",
        drawingNumber: "D-5521",
        drawingRevision: "B",
      },
      {
        id: "2",
        position: 1,
        description: "Anodising",
        quantity: 10,
        unitPrice: 4.25,
        vatPct: undefined,
        vatExempt: undefined,
        partNumber: null,
        drawingNumber: null,
        drawingRevision: null,
      },
    ];

    const pdfLines = salesOrderPdfLines({ ref: "PO-4412", value: 907.5, vatPct: 20, vatExempt: false }, lines);

    expect(pdfLines).toEqual([
      {
        description: "Manifold block\nPart MB-2210; Dwg D-5521 rev B",
        quantity: 10,
        unitPrice: 86.5,
        vatPct: 20,
        vatExempt: false,
      },
      {
        description: "Anodising",
        quantity: 10,
        unitPrice: 4.25,
        vatPct: 20,
        vatExempt: false,
      },
    ]);

    expect(salesOrderLineTotal(lines[0])).toBe(865);
    expect(salesOrderLineTotal(lines[1])).toBe(42.5);
    expect(documentTotals(pdfLines, 0, { vatEnabled: true, standardRate: 20 })).toMatchObject({
      subtotal: 907.5,
      vat: 181.5,
      total: 1089,
    });
  });
});
