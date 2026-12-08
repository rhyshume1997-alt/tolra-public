/**
 * PR 8: RFQ to quote without retyping. The literal parse (quantity, material, part number), what the builder opens with, the AI and
 * attachment lines (never a price), and Price this part's starting material. lib/rfq-intake/rfq-to-quote.ts,
 * components/rfq/rfq-quote-assist.tsx (its pure helpers) and components/costing/price-this-part.tsx matchMaterialId.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null }));

import { aiLines, aiStart, attachmentLine, attachmentStart } from "@/components/rfq/rfq-quote-assist";
import { matchMaterialId } from "@/components/costing/price-this-part";
import { loadRfqQuoteSeed, parseRfqText, placeAssistLines, placeCostedLine, rfqQuoteSeed } from "@/lib/rfq-intake/rfq-to-quote";

const row = (over: Record<string, unknown> = {}) => ({ id: "r1", customer: "Sam Buyer", email: "sam@acme.example", description: "", quantity: 0, material: "", notes: "", estimated_value: 0, ...over });

describe("reading the RFQ's text", () => {
  it("finds the quantity however it is written", () => {
    for (const [text, qty] of [["Qty 50", 50], ["Quantity: 200 pcs", 200], ["Please quote 25 off", 25], ["QTY=8", 8], ["12 pieces of BRK-1", 12], ["M8 x 25, 100 off", 100]] as const) {
      expect(parseRfqText(text).quantity, text).toBe(qty);
    }
  });

  it("never reads a quantity from a dimension, a price or a date", () => {
    for (const text of ["Ø25.4 bore, 3.2 Ra", "Budget £450", "Needed by 12/03/2027", "M6 x 1.0 thread", "Please quote"]) expect(parseRfqText(text).quantity, text).toBeNull();
    // Codex #771: a bare "x N" is a dimension or a thread, never a quantity.
    for (const text of ["brackets x120", "Plate 100 x 50 x 10 mm", "M8 x 25 bolts", "M8 x 25 pcs", "Bar 25 x 25 x 300", "2 x 4 timber"]) expect(parseRfqText(text).quantity, text).toBeNull();
  });

  // Neon on #771: a bare "no" after a number is the word, not a unit ("6082 no anodising"), and the first match used to win.
  it("a bare \"no\" after a number is never a quantity; \"nos\" and \"no.\" are", () => {
    for (const [text, qty] of [["6082 no anodising, please quote 10 off", 10], ["316 no finish needed", null], ["Grade 5 no certs, 20 off", 20], ["Grade 5 no certs", null], ["50 nos", 50], ["50 no. brackets", 50], ["Qty 12, 316 no finish", 12]] as const) {
      expect(parseRfqText(text).quantity, text).toBe(qty);
    }
  });

  it("a material keeps its closing bracket: EN24 (T)", () => {
    expect(parseRfqText("Bar in EN24 (T) please").material).toBe("EN24 (T)");
    expect(parseRfqText("EN24 T bar").material).toBe("EN24 T");
    expect(parseRfqText("EN24T, ground").material).toBe("EN24T");
    expect(parseRfqText("En 8 round bar").material).toBe("En 8");
  });

  it("the part number is the first label that gives one: 'Drawing attached. Part no. BRK-100'", () => {
    expect(parseRfqText("Drawing attached. Part no. BRK-100").partNumber).toBe("BRK-100");
    expect(parseRfqText("Part list attached, drawing DRW-77 Rev B").partNumber).toBe("DRW-77");
    expect(parseRfqText("Drawing attached. Part number to follow").partNumber).toBeNull();
  });

  it("finds the material: labelled, or a known grade", () => {
    expect(parseRfqText("Material: 6082-T6 aluminium, anodised").material).toBe("6082-T6 aluminium");
    expect(parseRfqText("Shafts in 316 stainless please").material).toBe("316 stainless");
    expect(parseRfqText("EN24T bar, ground").material).toBe("EN24T");
    expect(parseRfqText("Spacers, mild steel, zinc plated").material).toBe("mild steel");
    expect(parseRfqText("6082-T6 plate 10mm").material).toBe("6082-T6");
    expect(parseRfqText("Bore 316 mm").material).toBeNull();
  });

  it("finds a part or drawing number only when it holds a digit", () => {
    expect(parseRfqText("Part no. BRK-100 Rev C").partNumber).toBe("BRK-100");
    expect(parseRfqText("Drawing: DRW_2231").partNumber).toBe("DRW_2231");
    expect(parseRfqText("Drawing attached").partNumber).toBeNull();
  });
});

describe("what the quote builder opens with", () => {
  it("an inbox RFQ (no quantity, no value) opens with its description, quantity and material from the text, and no price", () => {
    const seed = rfqQuoteSeed(row({ description: "RFQ: brackets\nPlease quote 50 off, part no. BRK-100, material: 6082-T6.", quantity: 0, estimated_value: 0 }));
    expect(seed.line).toEqual({ description: "RFQ: brackets · Material: 6082-T6", qty: 50, unit: 0, part: "BRK-100" });
    expect(seed.rfq.part).toEqual({ description: "RFQ: brackets", quantity: 50, material: "6082-T6" });
  });

  it("the RFQ's own quantity and material win over the text; its own value still gives the unit price, as before", () => {
    const seed = rfqQuoteSeed(row({ description: "Titanium brackets x50", quantity: 40, material: "Grade 5 Ti", estimated_value: 8000 }));
    expect(seed.line).toEqual({ description: "Titanium brackets x50 · Material: Grade 5 Ti", qty: 40, unit: 200 });
  });

  it("a price in the text is never used", () => {
    const seed = rfqQuoteSeed(row({ description: "Qty 10 at £45 each, budget £450" }));
    expect(seed.line?.unit).toBe(0);
  });

  it("the customer the RFQ page matched replaces the sender's name; an empty RFQ opens with no line", () => {
    expect(rfqQuoteSeed(row(), "Acme Test Customer Ltd").rfq.customer).toBe("Acme Test Customer Ltd");
    expect(rfqQuoteSeed(row(), "  ").rfq.customer).toBe("Sam Buyer");
    expect(rfqQuoteSeed(row()).line).toBeNull();
  });

  it("the loader reads the RFQ's own columns, and gives null when it can't be read", async () => {
    const select = vi.fn(() => ({ eq: () => ({ maybeSingle: async () => ({ data: row({ description: "Qty 3 spacers" }), error: null }) }) }));
    const seed = await loadRfqQuoteSeed({ from: () => ({ select }) }, "r1", null, async () => true);
    expect(select).toHaveBeenCalledWith("id, customer, email, description, quantity, material, notes, estimated_value");
    expect(seed?.line?.qty).toBe(3);
    expect(await loadRfqQuoteSeed({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: "42501" } }) }) }) }) }, "r1")).toBeNull();
  });
});

// Codex review #771.
describe("review fixes", () => {
  it("a quantity read from the text never divides the RFQ's value: £100 with \"Qty 300\" stays 1 at £100", () => {
    const seed = rfqQuoteSeed(row({ description: "Spacers\nQty 300", estimated_value: 100 }));
    expect(seed.line).toMatchObject({ qty: 1, unit: 100 });
    // Price this part still opens with the quantity the text gave.
    expect(seed.rfq.part.quantity).toBe(300);
    // Without a value, the text's quantity fills the line with no price.
    expect(rfqQuoteSeed(row({ description: "Spacers\nQty 300" })).line).toMatchObject({ qty: 300, unit: 0 });
  });

  it("with the switch off the builder opens exactly as before: the RFQ's name, its own quantity and value, nothing parsed", async () => {
    const data = row({ description: "Brackets\nQty 300, part no. BRK-100, material: 6082-T6", quantity: 4, estimated_value: 100 });
    const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error: null }) }) }) }) };
    const off = await loadRfqQuoteSeed(db, "r1", "Acme Test Customer Ltd", async () => false);
    expect(off?.rfq.customer).toBe("Sam Buyer");
    expect(off?.rfq.assist).toBe(false);
    expect(off?.line).toEqual({ qty: 4, unit: 25 });
    expect(off?.rfq.part).toEqual({ description: "", quantity: null, material: null });
    // An unreadable switch is off.
    expect((await loadRfqQuoteSeed(db, "r1", "Acme Test Customer Ltd", async () => { throw new Error("x"); }))?.rfq.assist).toBe(false);
    const on = await loadRfqQuoteSeed(db, "r1", "Acme Test Customer Ltd", async () => true);
    expect(on?.rfq.customer).toBe("Acme Test Customer Ltd");
    expect(on?.line).toMatchObject({ qty: 4, unit: 25, part: "BRK-100" });
  });

  it("a costed line replacing the seeded first line keeps its part number", () => {
    const seeded = [{ description: "Brackets", qty: 50, unit: 0, part: "BRK-100" }];
    expect(placeCostedLine(seeded, { description: "Brackets (costed)", qty: 50, unit: 12.5, part: "" })).toEqual([{ description: "Brackets (costed)", qty: 50, unit: 12.5, part: "BRK-100" }]);
    const priced = [{ description: "Other", qty: 1, unit: 9, part: "X-1" }];
    expect(placeCostedLine(priced, { description: "New", qty: 2, unit: 3, part: "" })).toEqual([...priced, { description: "New", qty: 2, unit: 3, part: "" }]);
  });
});

// ChatGPT web review #771 M1: whole numbers only.
describe("the quantity is the whole number written", () => {
  it("reads thousands commas, and never part of a longer or decimal number", () => {
    const cases: Array<[string, number | null]> = [
      ["1,250 pcs", 1250], ["12.5 pcs", null], ["Qty 1234567", null], ["Qty: 1,000", 1000], ["Quantity 2,500 required", 2500],
      ["50 off", 50], ["20 pcs", 20], ["100 x 50 x 10 mm, 40 off", 40], ["M8 x 25 pcs", null], ["Qty 12.5", null], ["Qty 1,25", null],
    ];
    for (const [text, qty] of cases) expect(parseRfqText(text).quantity, text).toBe(qty);
  });
});

// Review follow-up of #771: a number that touches another run of digits is no quantity.
describe("a quantity never touches another run of digits", () => {
  it("reads nothing from '1 250', '10-20', '50-100 off', a sign, or a thread length however spaced", () => {
    const cases: Array<[string, number | null]> = [
      ["1 250 pcs", null], ["Qty 1 250", null], ["Qty 10-20", null], ["50-100 off", null], ["Qty -25", null], ["M8 x  25 pcs", null],
      ["Qty 10 - 20", null], ["Qty 10/20", null], ["6082 50 off", null],
      // Still read: a label dash, a colon, a line break, a quantity after a comma or a dimension list.
      ["Qty - 25", 25], ["Qty: 25", 25], ["Qty 25\n12 High Street", 25], ["M8 x 25, 100 off", 100], ["100 x 50 x 10 mm, 40 off", 40], ["1,250 pcs", 1250], ["50 off", 50],
    ];
    for (const [text, qty] of cases) expect(parseRfqText(text).quantity, text).toBe(qty);
  });
});

// Review follow-ups of #771: the PDFs never replace the RFQ's part number; the costing panel follows the draft.
describe("the assist keeps the RFQ's own values", () => {
  it("the RFQ's part number wins over the PDFs'; the PDFs' fill it only when the RFQ has none", () => {
    const withPart = rfqQuoteSeed(row({ description: "Bracket, part no. BRK-100" })).rfq;
    expect(withPart.partNumber).toBe("BRK-100");
    expect(attachmentLine(withPart, "DRAWING BRK-200\nQTY 25").part).toBe("BRK-100");
    const without = rfqQuoteSeed(row({ description: "Bracket" })).rfq;
    expect(without.partNumber).toBeNull();
    expect(attachmentLine(without, "DRAWING BRK-200\nQTY 25").part).toBe("BRK-200");
  });

  it("the costing panel starts from the draft's first line, or the RFQ's own with the PDFs' blanks filled", () => {
    expect(aiStart({ lines: [{ description: "Bracket", partNumber: "BRK-9", material: "6082-T6", finish: null, quantity: 40, dueDate: null, similarQuoteRef: null, review: [] }] })).toEqual({ description: "Bracket", quantity: 40, material: "6082-T6" });
    expect(aiStart({ lines: [] })).toBeNull();
    const rfq = rfqQuoteSeed(row({ description: "RFQ: bracket", quantity: 0 })).rfq;
    expect(attachmentStart(rfq, "QTY 25\nMATERIAL: 316L stainless")).toEqual({ description: "RFQ: bracket", quantity: 25, material: "316L stainless" });
  });
});

// ChatGPT web review #771 M2: the assist buttons never wipe a priced line.
describe("Use what the PDFs say and Draft with AI keep priced lines", () => {
  const priced = [{ description: "Bracket (costed)", qty: 50, unit: 12.5, part: "BRK-100" }];
  it("a priced line survives both buttons: the new lines are added after it", () => {
    const pdf = [attachmentLine(rfqQuoteSeed(row({ description: "RFQ: bracket" })).rfq, "DRAWING BRK-100\nQTY 25")];
    const ai = aiLines({ lines: [{ description: "Bracket", partNumber: "BRK-100", material: null, finish: null, quantity: 50, dueDate: null, similarQuoteRef: null, review: [] }] });
    for (const next of [pdf, ai]) {
      const out = placeAssistLines(priced, next);
      expect(out[0]).toEqual(priced[0]);
      expect(out.slice(1)).toEqual(next);
    }
  });

  it("with no line priced yet, they replace the blank lines as before", () => {
    const blank = [{ description: "RFQ: bracket", qty: 1, unit: 0, part: "" }];
    const next = [{ description: "Bracket", qty: 50, unit: 0, part: "BRK-100" }];
    expect(placeAssistLines(blank, next)).toEqual(next);
  });
});

describe("Draft with AI and the attachments' text fill lines, never prices", () => {
  it("AI lines carry description, material, quantity and part number, with unit 0", () => {
    const lines = aiLines({ lines: [
      { description: "Bracket", partNumber: "BRK-100", material: "6082-T6", finish: "Anodised", quantity: 50, dueDate: null, similarQuoteRef: null, review: ["price"] },
      { description: null, partNumber: null, material: null, finish: null, quantity: null, dueDate: null, similarQuoteRef: null, review: ["description", "quantity", "price"] },
    ] });
    expect(lines).toEqual([
      { description: "Bracket · Material: 6082-T6 · Finish: Anodised", qty: 50, unit: 0, part: "BRK-100" },
      { description: "Item", qty: 1, unit: 0, part: "" },
    ]);
  });

  it("the PDFs' text fills what the RFQ left blank", () => {
    const seed = rfqQuoteSeed(row({ description: "RFQ: bracket" }));
    expect(attachmentLine(seed.rfq, "DRAWING BRK-100\nQTY 25\nMATERIAL: 316L stainless")).toEqual({ description: "RFQ: bracket · Material: 316L stainless", qty: 25, unit: 0, part: "BRK-100" });
  });
});

describe("Price this part's starting material", () => {
  const materials = [
    { id: "m1", name: "Mild steel" },
    { id: "m2", name: "Aluminium 6082 T6" },
    { id: "m3", name: "Stainless 316" },
  ] as Parameters<typeof matchMaterialId>[0];
  it("matches a current material by every word of the RFQ's material, else none (the first, as before)", () => {
    expect(matchMaterialId(materials, "6082-T6")).toBe("m2");
    expect(matchMaterialId(materials, "316 stainless")).toBe("m3");
    expect(matchMaterialId(materials, "EN24T")).toBe("");
    expect(matchMaterialId(materials, null)).toBe("");
  });

  // ChatGPT web review #771: whole words, and only one match.
  it("316 is not 316L, and two possible materials preselect none", () => {
    const grades = [{ id: "l", name: "Stainless 316L" }, { id: "s", name: "Stainless 316" }] as Parameters<typeof matchMaterialId>[0];
    expect(matchMaterialId(grades, "316 stainless")).toBe("s");
    expect(matchMaterialId(grades, "316L stainless")).toBe("l");
    expect(matchMaterialId(grades, "stainless")).toBe("");
  });
});
