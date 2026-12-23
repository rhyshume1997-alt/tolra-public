/**
 * BOUNDARY (module 7, Dashboard & Sidebar performance): verifies Dashboard paid-invoice query bounds by paid_at
 * (never scanning historical imported invoices via created_at) and Sidebar warms routes on hover/focus while keeping prefetch={false}.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("Dashboard post-import paid invoice query bound (Module 7)", () => {
  const dashboard = read("app/(dashboard)/dashboard/page.tsx");

  it("filters paid invoices by paid_at rather than broad created_at so historical SliQ imports are never scanned on every load", () => {
    expect(dashboard).toContain('.eq("status", "paid").gte("paid_at", sinceIso)');
    expect(dashboard).not.toContain('paid_at.gte.${sinceIso},invoice_date.gte.${sinceIso},created_at.gte.${sinceIso}');
  });
});

describe("Sidebar hover/focus intent prefetch and immediate feedback (Module 7)", () => {
  const sidebar = read("components/sidebar.tsx");

  it("keeps prefetch={false} on every Link while warming routes on hover/focus and highlighting clicked links immediately", () => {
    const links = sidebar.match(/<Link\b[^>]*>/g) ?? [];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toContain("prefetch={false}");
      expect(link).toContain("onMouseEnter={onNavWarm}");
      expect(link).toContain("onFocus={onNavWarm}");
    }
    expect(sidebar).toContain("router.prefetch(href)");
    expect(sidebar).toContain("setPendingHref(null)");
  });
});
