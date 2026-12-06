/**
 * BOUNDARY (Module 7 — Shared UI & Shell): Regression guards for mobile / iOS Safari layout polish:
 * 1. Native date/time inputs reset WebKit appearance and enforce max-width: 100% + min-width: 0 so they never overflow
 *    narrow grid columns or overlap adjacent fields (e.g. Working hours Start/Finish on iPhone).
 * 2. V2 touch inputs keep font-size: 16px on coarse pointers to prevent iOS Safari focus auto-zoom.
 * 3. Shared Input enforces max-w-full alongside w-full min-w-0.
 * 4. DashboardShell main container keeps bottom clearance above floating Tooly / Raise Issue buttons while preserving print:p-0.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("mobile / iOS Safari shared UI layout guards", () => {
  it("resets native date/time input sizing and alignment in app/globals.css", () => {
    const css = read("app/globals.css");
    expect(css).toContain('input[type="time"]');
    expect(css).toContain('input[type="date"]');
    expect(css).toContain("-webkit-appearance: none;");
    expect(css).toContain("max-width: 100%;");
    expect(css).toContain("overflow: hidden;");
    expect(css).toContain('input[type="time"]::-webkit-date-and-time-value');
    expect(css).toContain("text-align: left;");
    expect(css).toMatch(/label\.grid \{\n\s*grid-template-columns: minmax\(0, 1fr\);/);
  });

  it("keeps v2 touch inputs, textareas, and native selects at 16px on coarse pointers to avoid iOS/iPadOS auto-zoom", () => {
    const css = read("app/globals.css");
    expect(css).toMatch(/@media \(pointer: coarse\) \{ html\[data-ui-v2="on"\] \[data-slot="input"\][^}]*font-size: 16px;/);
    expect(css).toContain('html[data-ui-v2="on"] [data-slot="textarea"], html[data-ui-v2="on"] select:not([data-slot]) { font-size: 16px; }');
    expect(css).toMatch(/select,\n\s*textarea \{\n\s*max-width: 100%;/);
  });

  it("bounds shared Input, SelectTrigger, Textarea, Card, and TabsList so phone and tablet grids never overflow", () => {
    expect(read("components/ui/input.tsx")).toContain("w-full min-w-0 max-w-full");
    expect(read("components/ui/select.tsx")).toContain("max-w-full min-w-0");
    expect(read("components/ui/textarea.tsx")).toContain("w-full min-w-0 max-w-full");
    expect(read("components/ui/card.tsx")).toContain("min-w-0 max-w-full");
    expect(read("components/ui/tabs.tsx")).toContain("max-w-full flex-wrap");
  });

  it("keeps bottom padding on DashboardShell main for floating controls without breaking print", () => {
    const shell = read("components/dashboard-shell.tsx");
    expect(shell).toMatch(/<main[^>]*pb-28[^>]*print:p-0/);
  });

  it("keeps touch button height, padding, and text size consistent across default, sm, xs, and lg", () => {
    const css = read("app/globals.css");
    expect(css).toContain(':is([data-size="default"], [data-size="sm"], [data-size="xs"], [data-size="lg"]) { min-height: 48px; font-size: 14px; }');
    const btn = read("components/ui/button.tsx");
    expect(btn.match(/pointer-coarse:h-11[^"]*pointer-coarse:px-4 pointer-coarse:text-sm/g)).toHaveLength(4);
  });
});
