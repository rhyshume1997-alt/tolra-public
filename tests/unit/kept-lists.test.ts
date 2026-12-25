/**
 * BOUNDARY (module 7, Shell): the lists kept in a tab's memory never outlive the person and company they were read for (lib/kept-lists.ts).
 * Inputs: every file that keeps a list; the source of components/dashboard-shell.tsx, app/select-role/layout.tsx and lib/forget-person.ts.
 * Outputs: proof that forgetKeptLists empties each of them, for every company, and that both signed-in frames empty everything on the way out.
 * Must not change: a new file that keeps records in memory is added here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));

import { approvalChanges, readApprovalCache, writeApprovalCache } from "@/lib/approval-cache";
import { readArchiveCache, writeArchiveCache } from "@/lib/archive";
import { readDashboardCache, writeDashboardCache } from "@/lib/dashboard-cache";
import { earlyReadPerson, earlyReadsFor } from "@/lib/early-read";
import { readDirectoryCache, writeDirectoryCache } from "@/lib/directory-cache";
import { readModule4Cache, writeModule4Cache } from "@/lib/invoices/invoice-cache";
import { readJobsBoardCache, writeJobsBoardCache } from "@/lib/jobs/board-cache";
import { keepInbox, readKeptInbox } from "@/lib/integrations/microsoft/inbox-kept";
import { forgetKeptLists } from "@/lib/kept-lists";
import { readKeptView, writeKeptView } from "@/lib/kept-view";
import { readKeptNumbers, writeKeptNumbers } from "@/lib/numbers-cache";
import { readSalesCache, writeSalesCache } from "@/lib/quotes/sales-cache";
import { readScheduleCache, writeScheduleCache } from "@/lib/schedule-cache";
import { DEFAULT_TIME_SETTINGS } from "@/lib/time-sheet";
import { beginWeekRead, readWeekCache, weekCacheKey } from "@/lib/time-week-cache";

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
  ["names on documents", (org) => writeDirectoryCache(org, "document_customers", rows), (org) => readDirectoryCache(org, "document_customers")],
  ["Inbox", (org) => keepInbox(`${org}:person`, { replies: { replied: {}, checkedFrom: null } }), (org) => readKeptInbox(`${org}:person`)],
  ["Business Finances", (org) => writeKeptNumbers(org, "person", 6, { now: new Date(), invoices: { rows: [] }, credits: { rows: [] }, payments: { rows: [] }, machines: { rows: [] }, runs: { rows: [] } }), (org) => readKeptNumbers(org, "person", 6, [3, 6, 12])],
  ["Weekly hours, This week", (org) => beginWeekRead(weekCacheKey(org, "person", "2026-11-23", null)).keep({ people: [], settings: DEFAULT_TIME_SETTINGS, jobs: {}, names: {} }), (org) => readWeekCache(weekCacheKey(org, "person", "2026-11-23", null))],
  ["filters and search of a list", (org) => writeKeptView(`${org}:person`, "invoices", "filter", "Paid"), (org) => readKeptView(`${org}:person`, "invoices", "filter") ?? null],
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

  it("a read begun at a tap goes with them, and nobody is known to read for any more", () => {
    earlyReadsFor({ owner: "org-a:person", orgId: "org-a", userId: "person", role: "admin" });
    forgetKeptLists();
    expect(earlyReadPerson()).toBeNull();
  });

  it("the app's frame forgets them when the person or the company changes or it closes, and drops Next's kept pages whichever screen it closed for", () => {
    const shell = readFileSync(path.resolve(__dirname, "../../components/dashboard-shell.tsx"), "utf8");
    expect(shell).toContain("useForgetOnLeaving(user && profile ? `${user.id} ${profile.organization_id}` : null);");
    expect(shell).toContain("return () => forgetKeptLists();");
    expect(shell).toContain("useForgetPersonOnClosing();");
    // The rest of what belongs to the person goes with them, in one place for both frames (tests/unit/forget-person.test.ts runs it).
    const shared = readFileSync(path.resolve(__dirname, "../../lib/forget-person.ts"), "utf8");
    const between = (start: string, end: string) => shared.slice(shared.indexOf(start), shared.indexOf(end, shared.indexOf(start))).replace(/\s+/g, " ").trim();
    expect(between("export function forgetPerson(): void {", "\n}")).toBe("export function forgetPerson(): void { invalidateConfirmedUser(); forgetKeptLists(); resetCompanyProfile(); resetOrgSettings(); resetEmailProviderConnected(); setPageCompany(null);");
    expect(between("useEffect(() => () => {", ", [router")).toBe("useEffect(() => () => { if (window.location.pathname === carriesOnAt) return; forgetPerson(); router.refresh(); }");
  });

  it("the view choice forgets the same things, unless it closes onto the dashboard", () => {
    const layout = readFileSync(path.resolve(__dirname, "../../app/select-role/layout.tsx"), "utf8");
    expect(layout).toContain('useForgetPersonOnClosing("/dashboard");');
  });
});
