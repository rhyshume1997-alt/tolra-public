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
  const dashboard = read("lib/dashboard/dashboard-reads.ts");

  it("filters paid invoices by paid_at rather than broad created_at so historical SliQ imports are never scanned on every load", () => {
    expect(dashboard).toContain('.eq("status", "paid").gte("paid_at", since)');
    expect(dashboard).not.toContain('paid_at.gte.${since},invoice_date.gte.${since},created_at.gte.${since}');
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
    // The clicked page is known at once, to the menu and the top bar alike (lib/nav-pending), and dropped when the page has arrived.
    expect(sidebar).toContain("if (!staysHere(event)) startNavigation(item.href);");
    expect(sidebar).toContain("const pending = pendingPath === item.href && !active;");
    expect(read("components/topbar.tsx")).toContain("useEffect(() => { endNavigation(); }, [pathname]);");
  });
});
