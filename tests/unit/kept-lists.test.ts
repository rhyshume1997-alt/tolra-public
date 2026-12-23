/**
 * BOUNDARY (module 7, Shell): the lists kept in a tab's memory never outlive the person and company they were read for (lib/kept-lists.ts).
 * Inputs: every file that keeps a list; the source of components/dashboard-shell.tsx.
 * Outputs: proof that forgetKeptLists empties each of them, for every company, and that the app's frame calls it on the way out.
 * Must not change: a new file that keeps records in memory is added here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));

import { approvalChanges, readApprovalCache, writeApprovalCache } from "@/lib/approval-cache";
import { readArchiveCache, writeArchiveCache } from "@/lib/archive";
import { readDashboardCache, writeDashboardCache } from "@/lib/dashboard-cache";
import { readDirectoryCache, writeDirectoryCache } from "@/lib/directory-cache";
import { readModule4Cache, writeModule4Cache } from "@/lib/invoices/invoice-cache";
import { readJobsBoardCache, writeJobsBoardCache } from "@/lib/jobs/board-cache";
import { forgetKeptLists } from "@/lib/kept-lists";
import { readSalesCache, writeSalesCache } from "@/lib/quotes/sales-cache";
import { readScheduleCache, writeScheduleCache } from "@/lib/schedule-cache";

const rows = [{ id: "row-1" }];
const KEPT: Array<[string, (org: string) => void, (org: string) => unknown]> = [
  ["Dashboard", (org) => writeDashboardCache(org, "admin", rows), (org) => readDashboardCache(org, "admin")],
  ["Job Board", (org) => writeJobsBoardCache(org, rows), (org) => readJobsBoardCache(org)],
  ["Machine Schedule", (org) => writeScheduleCache(org, "person", { machines: [], bookings: [], jobs: [] }), (org) => readScheduleCache(org, "person")],
  ["Invoicing", (org) => writeModule4Cache(org, "invoices", rows), (org) => readModule4Cache(org, "invoices")],
  ["Purchase Orders", (org) => writeModule4Cache(org, "purchase_orders", rows), (org) => readModule4Cache(org, "purchase_orders")],
  ["Delivery Notes", (org) => writeModule4Cache(org, "delivery_notes", rows), (org) => readModule4Cache(org, "delivery_notes")],
  ["Needs Approval", (org) => writeApprovalCache(org, "person", rows, approvalChanges()), (org) => readApprovalCache(org, "person")],
  ["Quotes", (org) => writeSalesCache(org, "quotes", rows), (org) => readSalesCache(org, "quotes")],
  ["RFQ", (org) => writeSalesCache(org, "rfqs", rows), (org) => readSalesCache(org, "rfqs")],
  ["Sales Orders", (org) => writeSalesCache(org, "sales_orders", rows), (org) => readSalesCache(org, "sales_orders")],
  ["Customers", (org) => writeDirectoryCache(org, "customers", rows), (org) => readDirectoryCache(org, "customers")],
  ["Suppliers", (org) => writeDirectoryCache(org, "suppliers", rows), (org) => readDirectoryCache(org, "suppliers")],
  ["archived marks", (org) => writeArchiveCache(org, "invoices", 12, new Map([["row-1", "archived"]])), (org) => readArchiveCache(org, "invoices")],
];

describe("forgetKeptLists", () => {
  it.each(KEPT)("%s: kept for the return visit, gone once forgotten, whatever the company", (_name, write, read) => {
    write("org-a");
    write("org-b");
    expect(read("org-a")).not.toBeNull();
    expect(read("org-b")).not.toBeNull();
    forgetKeptLists();
    expect(read("org-a")).toBeNull();
    expect(read("org-b")).toBeNull();
  });

  it("the app's frame forgets them when the person or the company changes or it closes, and drops Next's kept pages whichever screen it closed for", () => {
    const shell = readFileSync(path.resolve(__dirname, "../../components/dashboard-shell.tsx"), "utf8");
    expect(shell).toContain("useForgetOnLeaving(user && profile ? `${user.id} ${profile.organization_id}` : null);");
    expect(shell).toContain("return () => forgetKeptLists();");
    const closing = shell.slice(shell.indexOf('if (window.location.pathname === "/login") {'), shell.indexOf("}, [router]);"));
    expect(closing.replace(/\s+/g, " ").trim()).toBe('if (window.location.pathname === "/login") { resetCompanyProfile(); resetEmailProviderConnected(); } router.refresh();');
  });
});
