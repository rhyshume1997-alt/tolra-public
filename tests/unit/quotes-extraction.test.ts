/**
 * Inputs: synthetic QuoteRow, QuoteItem, and BuilderLine values.
 * Outputs: unit test assertions proving zero-behaviour-change parity for `lib/quotes/quote-model.ts`.
 * Must not change: `STATUS_ORDER`, `lineInUse` detection, `sameQuote` identity check, and `canSetQuoteCustomerPo` allowed statuses.
 */
import { describe, expect, it } from "vitest";

import {
  type QuoteRow,
  STATUS_ORDER,
  canSetQuoteCustomerPo,
  defaultBuilderLine,
  formatQuoteCurrency,
  lineInUse,
  linePartFields,
  quotePdfLines,
  quoteStoredTotals,
  sameQuote,
  statusStyle,
} from "@/lib/quotes/quote-model";

const quote = (overrides: Partial<QuoteRow> = {}): QuoteRow => ({
  id: "q-1",
  ref: "QUO-0100",
  customer: "Acme Engineering",
  value: 1200,
  status: "sent",
  rawStatus: "sent",
  description: "Machined parts",
  validUntil: "2026-12-31",
  internalNotes: "",
  customerNotes: "",
  terms: "30 days",
  vatEnabled: true,
  version: 1,
  customerPo: "",
  ...overrides,
});

describe("lib/quotes/quote-model", () => {
  it("preserves STATUS_ORDER and falls back unknown statuses to draft styling", () => {
    expect(STATUS_ORDER).toEqual(["draft", "sent", "accepted", "rejected", "expired", "superseded"]);
    expect(statusStyle("accepted").label).toBe("Accepted");
    expect(statusStyle("unknown_status").label).toBe("Draft");
  });

  it("extracts non-blank part/drawing/revision fields and checks lineInUse", () => {
    const empty = defaultBuilderLine("20");
    expect(lineInUse({ ...empty, description: "   ", unit: 0 })).toBe(false);
    expect(lineInUse({ ...empty, description: "", unit: 25 })).toBe(true);
    expect(lineInUse({ ...empty, description: "Bracket", unit: 0 })).toBe(true);
    expect(linePartFields({ ...empty, part: " P-10 ", drawing: "", rev: "B" })).toEqual({
      part_number: "P-10",
      drawing_revision: "B",
    });
  });

  it("identifies sameQuote by id when present, otherwise by ref", () => {
    expect(sameQuote(quote({ id: "a", ref: "QUO-1" }), quote({ id: "a", ref: "QUO-1 v2" }))).toBe(true);
    expect(sameQuote(quote({ id: "a", ref: "QUO-1" }), quote({ id: "b", ref: "QUO-1" }))).toBe(false);
    expect(sameQuote(quote({ id: undefined, ref: "QUO-1" }), quote({ id: undefined, ref: "QUO-1" }))).toBe(true);
  });

  it("formats stored totals, PDF lines, currency, and customer PO editability", () => {
    expect(formatQuoteCurrency(450)).toBe("£450.00");
    expect(quoteStoredTotals(quote({ rawStatus: "draft", value: 500 }))).toEqual({ reference: "QUO-0100", issued: false, total: 500 });
    expect(quotePdfLines([{ description: "Shaft", quantity: 2, unitPrice: 50, source: "manual", partNumber: "SH-1", vatPct: 20 }])[0]).toMatchObject({
      quantity: 2,
      unitPrice: 50,
      vatPct: 20,
    });
    expect(canSetQuoteCustomerPo(quote({ rawStatus: "draft" }), true, false)).toBe(true);
    expect(canSetQuoteCustomerPo(quote({ rawStatus: "sent" }), true, false)).toBe(true);
    expect(canSetQuoteCustomerPo(quote({ rawStatus: "accepted" }), true, false)).toBe(true);
    expect(canSetQuoteCustomerPo(quote({ rawStatus: "rejected" }), true, false)).toBe(false);
    expect(canSetQuoteCustomerPo(quote({ rawStatus: "superseded" }), true, false)).toBe(false);
    expect(canSetQuoteCustomerPo(quote({ rawStatus: "draft" }), true, true)).toBe(false);
  });
});
