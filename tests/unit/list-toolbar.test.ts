import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { bulkNoteText, exportMenuLabels, ListToolbar, type ListToolbarProps } from "@/components/list-toolbar";

const noop = () => {};
const base: ListToolbarProps = { visibleCount: 12, selectedCount: 3, onSelectAll: noop, onClear: noop };
const html = (props: Partial<ListToolbarProps>) => renderToStaticMarkup(createElement(ListToolbar, { ...base, ...props }));
const order = (markup: string, ...texts: string[]) => texts.map((text) => markup.indexOf(text));

describe("ListToolbar", () => {
  it("puts Select all, Clear, the selection text, Print, Export and the page's own action in that order", () => {
    const markup = html({ onPrint: noop, exports: [{ label: "CSV", onSelect: noop }], actions: createElement("button", null, "Pay Selected in Full") });
    const positions = order(markup, "Select all 12 filtered", "Clear selection", "3 selected", "Print Selected", "Export", "Pay Selected in Full");
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("shows the existing selection text", () => {
    expect(html({})).toContain("3 selected</strong> of 12 filtered records");
    expect(html({ visibleCount: 1 })).toContain("of 1 filtered record<");
  });

  it("shows Print only when the page passes a print action", () => {
    expect(html({})).not.toContain("Print");
    expect(html({ onPrint: noop })).toContain("Print Selected");
  });

  it("shows the Export menu only when formats are passed, and lists only those formats in order", () => {
    expect(html({})).not.toContain("Export");
    expect(html({ exports: [] })).not.toContain("Export");
    const markup = html({ exports: [{ label: "CSV", onSelect: noop }, { label: "Excel", onSelect: noop }] });
    expect(markup.match(/Export/g)).toHaveLength(1);
    expect(exportMenuLabels([{ label: "CSV", onSelect: noop }, { label: "Excel", onSelect: noop }])).toEqual(["CSV", "Excel"]);
    expect(exportMenuLabels(undefined)).toEqual([]);
  });

  it("on pages without row selection shows only the Export menu", () => {
    const markup = renderToStaticMarkup(createElement(ListToolbar, { visibleCount: 5, selectedCount: 0, exports: [{ label: "CSV", onSelect: noop }, { label: "Excel", onSelect: noop }] }));
    expect(markup).toContain("Export");
    expect(markup).not.toContain("Select all");
    expect(markup).not.toContain("Clear selection");
    expect(markup).not.toContain("selected");
  });

  it("uses the page's own print label when given", () => {
    expect(html({ onPrint: noop, printLabel: "Print Workshop Pack" })).toContain("Print Workshop Pack");
  });

  it("wraps on a phone rather than scrolling sideways", () => {
    expect(html({})).toContain("flex-wrap");
  });

  it("a list drawn a page at a time has both buttons, this page first", () => {
    const markup = html({ visibleCount: 552, pageCount: 100, onSelectPage: noop });
    const positions = order(markup, "Select this page (100)", "Select all 552 filtered", "Clear selection");
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("keeps the single button when every filtered row is drawn, or the page doesn't split its list", () => {
    const today = html({ visibleCount: 80 });
    expect(html({ visibleCount: 80, pageCount: 80, onSelectPage: noop })).toBe(today);
    expect(html({ visibleCount: 80, pageCount: 20 })).toBe(today);
    expect(today).not.toContain("Select this page");
  });

  it("says how many are ticked above 20, inside the announced text, only where the page asks for it", () => {
    expect(bulkNoteText(20)).toBeNull();
    expect(bulkNoteText(21)).toBe("21 rows are ticked. Bulk actions apply to all of them, including any not on screen.");
    const status = (markup: string) => /<span role="status"[^>]*>(.*)<\/span>/.exec(markup)![1];
    expect(status(html({ visibleCount: 552, selectedCount: 21, showBulkNote: true }))).toContain("21 rows are ticked.");
    expect(status(html({ visibleCount: 552, selectedCount: 21, showBulkNote: true, statusText: "own text" }))).toContain("21 rows are ticked.");
    expect(html({ visibleCount: 552, selectedCount: 20, showBulkNote: true })).toBe(html({ visibleCount: 552, selectedCount: 20 }));
    expect(html({ visibleCount: 552, selectedCount: 300 })).not.toContain("rows are ticked");
  });

  it("says how many ticked rows the filters hide and what they are still in, after the page's own text, and nothing when none are", () => {
    const hidden = (count: number) => html({ statusText: "3 ticked, £30 in total", hiddenTicks: { count, keptIn: "exports" } });
    expect(hidden(0)).not.toContain("hidden");
    expect(hidden(1)).toContain("1 more ticked record is hidden by the filters: still in exports, left out of every other bulk action.");
    expect(hidden(2)).toContain("2 more ticked records are hidden by the filters");
    expect(hidden(2).indexOf("£30 in total")).toBeLessThan(hidden(2).indexOf("2 more ticked"));
  });
});
