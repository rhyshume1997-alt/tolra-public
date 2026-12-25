/**
 * BOUNDARY (module 1, Dashboard; also the RFQ and Sales Orders pages): the first screen after signing in, and the first opening of the two
 * pages the menu gets ready ahead, are not held back by a style file of their own.
 * Proves: nothing these pages bring with them at once imports a style file other than the one the frame around them has already loaded, and the
 * layout classes the two pages wear are in app/globals.css.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const find = (from: string, name: string) => {
  if (!/^(@\/|\.)/.test(name)) return null;
  const base = name.startsWith("@/") ? path.join(ROOT, name.slice(2)) : path.resolve(path.dirname(from), name);
  return [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find((file) => /\.\w+$/.test(file) && existsSync(file)) ?? null;
};
/** Every style file reached from `start` by plain imports (a part fetched later with import() doesn't hold the page back). */
function sheets(start: string) {
  const seen = new Set<string>(), found = new Set<string>(), waiting = [path.join(ROOT, start)];
  while (waiting.length) {
    const file = waiting.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (file.endsWith(".css")) { found.add(path.relative(ROOT, file)); continue; }
    for (const [, name] of readFileSync(file, "utf8").matchAll(/^(?:import|export)\b(?! type)[^;]*?["']([^"']+)["'];/gm)) {
      const next = find(file, name);
      if (next) waiting.push(next);
    }
  }
  return { found: [...found].sort(), files: seen.size };
}

describe("style files of the first screen", () => {
  it("the Dashboard needs only what the frame has", () => {
    const frame = sheets("app/(dashboard)/layout.tsx"), page = sheets("app/(dashboard)/dashboard/page.tsx");
    expect(page.files).toBeGreaterThan(50);
    expect(frame.found).toContain("components/ui/premium/premium.module.css");
    expect(page.found.filter((file) => !frame.found.includes(file))).toEqual([]);
  });

  it.each([["RFQ", "rfq", "rfq-layout"], ["Sales Orders", "sales-orders", "sales-orders-layout"]])("%s needs only what the frame has, and its layout is in the app's own sheet", (_, name, layout) => {
    const frame = sheets("app/(dashboard)/layout.tsx"), page = sheets(`app/(dashboard)/${name}/page.tsx`);
    expect(page.files).toBeGreaterThan(50);
    expect(page.found.filter((file) => !frame.found.includes(file))).toEqual([]);
    const view = readFileSync(path.join(ROOT, `components/${name}/${name}-redesign.tsx`), "utf8"), css = readFileSync(path.join(ROOT, "app/globals.css"), "utf8");
    expect(view).toContain("${premiumTokens} " + layout + "`");
    expect(view).toContain(`className="${layout}-records"`);
    expect(css).toMatch(new RegExp(`^\\.${layout}(,| \\{)$`, "m"));
    expect(css).toMatch(new RegExp(`^\\.${layout}-records \\[data-slot="card"\\] \\{$`, "m"));
  });
});
