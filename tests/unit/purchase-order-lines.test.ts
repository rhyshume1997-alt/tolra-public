/**
 * Unit tests for Module 4 multi-line Purchase Order helpers (lib/purchase-order-lines.ts).
 */
import { describe, expect, it } from "vitest";

import {
  MAX_PO_LINES,
  canEditPoLines,
  emptyPoLine,
  nextPoLineKey,
  parsePoLinesForSave,
  poDraftLinesFromItems,
  poDraftTotals,
  poItemSummaryLines,
  poVatChoiceFromItems,
} from "@/lib/purchase-order-lines";
import { purchaseOrderTotalIncVat } from "@/lib/purchase-order-total";
import { ValidationError } from "@/lib/validation/schemas";

describe("canEditPoLines (issue-lock alignment with migration 027)", () => {
  it("allows editing lines only on draft purchase orders", () => {
    expect(canEditPoLines("draft")).toBe(true);
    expect(canEditPoLines(" DRAFT ")).toBe(true);
    expect(canEditPoLines("issued")).toBe(false);
    expect(canEditPoLines("sent")).toBe(false);
    expect(canEditPoLines("confirmed")).toBe(false);
    expect(canEditPoLines("partial_received")).toBe(false);
    expect(canEditPoLines("received")).toBe(false);
    expect(canEditPoLines("cancelled")).toBe(false);
    expect(canEditPoLines(null)).toBe(false);
  });
});

describe("emptyPoLine, nextPoLineKey, poDraftLinesFromItems & poVatChoiceFromItems", () => {
  it("creates the exact legacy 1-line default", () => {
    expect(emptyPoLine()).toEqual({ key: 1, description: "", qty: "1", unitPrice: "" });
    expect(nextPoLineKey([emptyPoLine(1), emptyPoLine(4)])).toBe(5);
  });

  it("maps stored multi-line JSONB items into editable draft rows and returns [] for legacy lump-sum POs", () => {
    expect(poDraftLinesFromItems(undefined)).toEqual([]);
    expect(poDraftLinesFromItems([])).toEqual([]);
    expect(poDraftLinesFromItems([{ description: "   ", qty: 1, unit_price: 50 }])).toEqual([]);

    expect(
      poDraftLinesFromItems([
        { description: "6082-T6 bar 50mm", qty: 6, unit_price: 42.5, vat_pct: 20, vat_exempt: false },
        { description: "Saw cutting charge", qty: 1, unit_price: 15, vat_pct: 20, vat_exempt: false },
      ]),
    ).toEqual([
      { key: 1, description: "6082-T6 bar 50mm", qty: "6", unitPrice: "42.5" },
      { key: 2, description: "Saw cutting charge", qty: "1", unitPrice: "15" },
    ]);
  });

  it("restores saved VAT choice from stored items or falls back to default", () => {
    expect(poVatChoiceFromItems([], "20")).toBe("20");
    expect(poVatChoiceFromItems([{ description: "Bar", qty: 1, unit_price: 10, vat_pct: 0, vat_exempt: false }], "20")).toBe("0");
    expect(poVatChoiceFromItems([{ description: "Exempt", qty: 1, unit_price: 10, vat_exempt: true }], "20")).toBe("exempt");
  });
});

describe("parsePoLinesForSave & totals agreement", () => {
  it("builds a single-line PO identical to the legacy form", () => {
    const parsed = parsePoLinesForSave([{ key: 1, description: "  EN24T Bar 40mm ", qty: "3", unitPrice: "75.50" }], "20");

    expect(parsed.subtotal).toBe(226.5);
    expect(parsed.schemaLines).toEqual([{ description: "EN24T Bar 40mm", quantity: 3, unitPrice: 75.5 }]);
    expect(parsed.storedItems).toEqual([
      { description: "EN24T Bar 40mm", qty: 3, unit_price: 75.5, vat_pct: 20, vat_exempt: false },
    ]);
  });

  it("calculates multi-line ex-VAT subtotal and agrees with purchaseOrderTotalIncVat", () => {
    const drafts = [
      { key: 1, description: "6082-T6 billet", qty: "10", unitPrice: "24.40" },
      { key: 2, description: "Hard anodising", qty: "10", unitPrice: "6.15" },
      { key: 3, description: "Carriage", qty: "1", unitPrice: "18.00" },
    ];
    const parsed = parsePoLinesForSave(drafts, "20");
    const preview = poDraftTotals(drafts, "20", { vatEnabled: true, standardRate: 20 });
    const listTotal = purchaseOrderTotalIncVat(
      { value: parsed.subtotal, vatEnabled: true, items: parsed.storedItems },
      { registered: true, standardRate: 20 },
    );

    expect(parsed.subtotal).toBe(323.5);
    expect(preview).toMatchObject({ subtotal: 323.5, vat: 64.7, total: 388.2 });
    expect(listTotal).toBe(388.2);
  });

  it("rejects empty lines, blank descriptions, non-positive quantities, negative prices, and too many lines", () => {
    expect(() => parsePoLinesForSave([], "20")).toThrow(ValidationError);
    expect(() => parsePoLinesForSave([{ key: 1, description: "  ", qty: "1", unitPrice: "10" }], "20")).toThrow("Enter an item description.");
    expect(() =>
      parsePoLinesForSave(
        [
          { key: 1, description: "Bar", qty: "2", unitPrice: "10" },
          { key: 2, description: "", qty: "1", unitPrice: "5" },
        ],
        "20",
      ),
    ).toThrow("Line 2: enter a description.");
    expect(() => parsePoLinesForSave([{ key: 1, description: "Bar", qty: "0", unitPrice: "10" }], "20")).toThrow("quantity greater than zero");
    expect(() => parsePoLinesForSave([{ key: 1, description: "Bar", qty: "1", unitPrice: "-5" }], "20")).toThrow("valid unit price");

    const tooMany = Array.from({ length: MAX_PO_LINES + 1 }, (_, i) => ({
      key: i + 1,
      description: `Line ${i + 1}`,
      qty: "1",
      unitPrice: "1",
    }));
    expect(() => parsePoLinesForSave(tooMany, "20")).toThrow(`at most ${MAX_PO_LINES}`);
  });
});

describe("poItemSummaryLines", () => {
  it("returns rounded line summaries for viewing multi-line POs and [] for empty legacy items", () => {
    expect(poItemSummaryLines(null)).toEqual([]);
    expect(
      poItemSummaryLines([
        { description: "Stainless bar", qty: 4, unit_price: 12.335 },
        { description: "Cutting", qty: 1, unit_price: 10 },
      ]),
    ).toEqual([
      { index: 0, description: "Stainless bar", qty: 4, unitPrice: 12.335, lineTotal: 49.34 },
      { index: 1, description: "Cutting", qty: 1, unitPrice: 10, lineTotal: 10 },
    ]);
  });
});
