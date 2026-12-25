/**
 * BOUNDARY (Numbers and Reports): the chart library is only fetched when a chart is drawn.
 * Inputs: the source of the page files and everything they import (static imports only). Output: pass/fail: none of it reaches recharts.
 * Must not change: a chart is loaded with import(), into a box that already has its height.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const find = (name: string) => ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => path.join(ROOT, name + end)).find((file) => existsSync(file) && /\.tsx?$/.test(file));

/** Every package a file brings with it, and the file that names it. */
function packagesOf(entry: string) {
  const seen = new Set<string>();
  const packages = new Map<string, string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*(import|export) type [^;]*;/gm, "");
    for (const [, from] of code.matchAll(/^\s*(?:import|export)\s(?:[^;"']*?\sfrom\s)?["']([^"']+)["']/gm)) {
      const local = from.startsWith("@/") ? from.slice(2) : from.startsWith(".") ? path.relative(ROOT, path.resolve(path.dirname(file), from)) : null;
      if (local === null) packages.set(from, path.relative(ROOT, file));
      else { const next = find(local); if (next) visit(next); }
    }
  };
  visit(path.join(ROOT, entry));
  return { seen, packages };
}

describe("pages that fetch the chart library only when they draw a chart", () => {
  it.each(["app/(dashboard)/numbers/page.tsx", "app/(dashboard)/reports/page.tsx", "app/(dashboard)/reports/revenue/page.tsx"])("%s", (page) => {
    const { seen, packages } = packagesOf(page);
    expect(seen.size).toBeGreaterThan(10); // the imports are followed
    expect(packages.get("recharts")).toBeUndefined();
  });

  it("the following itself works: the chart's own file does reach it", () => {
    expect(packagesOf("components/numbers/cash-bars-chart.tsx").packages.has("recharts")).toBe(true);
  });
});
