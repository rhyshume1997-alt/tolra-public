/**
 * The quote builder forgets the RFQ it was opened from whenever it closes, however it closes (Neon #771 M1). A successful save used
 * setBuilderOpen(false), which doesn't go through closeBuilder, so the next New quote / Copy / Edit still carried the old RFQ: its
 * "From the RFQ" strip, the "Price this part" starting values, rfq_id on the saved quote and the RFQ's e-mail. A page pin (the page
 * is too big to mount here): the save path, the open-from-quote path and the two RFQ-only panels.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync("app/(dashboard)/quotes/page.tsx", "utf8").replace(/\r\n/g, "\n");
const between = (from: string, to: string) => {
  const start = page.indexOf(from);
  expect(start, from).toBeGreaterThan(-1);
  const end = page.indexOf(to, start);
  expect(end, to).toBeGreaterThan(start);
  return page.slice(start, end);
};

describe("quote builder and the RFQ it came from", () => {
  it("closeBuilder(false) clears the RFQ", () => {
    const close = between("function closeBuilder(open: boolean) {", "\n  }\n");
    expect(close).toMatch(/if \(!open\) \{ setFromRfq\(null\); rfqSeeded\.current = false; \}/);
  });

  it("a successful save closes through closeBuilder, not setBuilderOpen(false)", () => {
    const afterSave = between("formEl.reset();", "void loadQuotes();");
    expect(afterSave).toContain("closeBuilder(false)");
    expect(afterSave).not.toMatch(/setBuilderOpen\(false\)/);
  });

  it("opening a quote to edit or copy drops any RFQ first", () => {
    const open = between("async function openFromQuote(", "setBuilderOpen(true);");
    expect(open).toContain("setFromRfq(null)");
    expect(open).toContain("rfqSeeded.current = false");
  });

  it("the RFQ strip and the price panel's RFQ values show only when no quote is being edited or copied", () => {
    expect(page).toMatch(/\{fromRfq && !builderPreset \? <RfqQuoteAssist/);
    expect(page).toContain("initial={builderPreset ? undefined : fromRfq?.part}");
  });
});
