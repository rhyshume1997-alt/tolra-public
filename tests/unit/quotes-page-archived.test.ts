// @vitest-environment jsdom
/**
 * BOUNDARY (Quotes module 3): the real Quotes page, mounted over made-up rows with a stand-in Supabase client (nothing leaves the test).
 * Input: quotes and their archive choices. Output: pass / fail only. Must not change: the lists behind the dashboard's "View all" links and
 * the Open Quotes tile leave out quotes archived by hand; Accepted and Win Rate do not; the archive not loading is a dash, never a number.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, fail: "" }));

vi.mock("@/lib/supabase", () => {
  const from = (table: string) => {
    let rows = db.tables[table] ?? [];
    let offset = 0;
    const answer = () => (db.fail === table ? { data: null, error: { message: "boom" } } : { data: offset === 0 ? rows : [], error: null, count: rows.length });
    const builder: any = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === "then") { const settled = Promise.resolve(answer()); return settled.then.bind(settled); }
        if (prop === "catch") { const settled = Promise.resolve(answer()); return settled.catch.bind(settled); }
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: rows[0] ?? null, error: null });
        if (prop === "range") return (start: number) => { offset = start; return builder; };
        if (prop === "eq") return (column: string, value: unknown) => { if (table === "record_archive_state") rows = rows.filter((row) => row[column] === value); return builder; };
        return () => builder;
      },
    });
    return builder;
  };
  const supabase = { from, rpc: async () => ({ data: null, error: null }), auth: { getSession: async () => ({ data: { session: null } }), getUser: async () => ({ data: { user: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } };
  return { supabase, isSupabaseConfigured: true };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/quotes" }));
vi.mock("@/lib/use-user", () => {
  const useUser = () => ({ user: { id: "u1" }, profile: { id: "u1", role: "admin", organization_id: "org-1" }, activeRole: "admin", hiddenSections: [], loading: false, hasRole: () => true, hasAnyRole: () => true });
  return { useUser, useMaybeUser: useUser };
});

import QuotesPage from "@/app/(dashboard)/quotes/page";
import { clearArchiveCache } from "@/lib/archive";
import { toDateInput } from "@/lib/dates";
import { clearSalesCache } from "@/lib/quotes/sales-cache";

const TODAY = toDateInput(new Date());
const at = (days: number) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + days * 86_400_000).toISOString();
const quote = (id: string, status: string, value: number, validUntil: number | null, sentDays: number) => ({ id, quote_ref: `QUO-${id}`, customer: "Example Ltd", status, total_value: value, valid_until: validUntil === null ? null : at(validUntil).slice(0, 10), sent_at: at(sentDays), created_at: at(sentDays), version: 1, vat_enabled: true });
const QUOTES = [
  quote("SILENT", "sent", 100, null, -30), quote("SILENT-ARCHIVED", "sent", 1000, null, -40),
  quote("EXPIRED", "sent", 200, -60, -90), quote("EXPIRED-ARCHIVED", "sent", 2000, -70, -100),
  quote("WON-ARCHIVED", "accepted", 500, null, -50),
];
const ARCHIVED = ["SILENT-ARCHIVED", "EXPIRED-ARCHIVED", "WON-ARCHIVED"].map((id) => ({ record_table: "quotes", record_id: id, state: "archived" }));

let host: HTMLDivElement;
let root: Root;
async function open(search: string) {
  window.history.replaceState(null, "", `/quotes${search}`);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(QuotesPage)); });
  for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  return host.textContent ?? "";
}
const listed = (text: string) => QUOTES.map((row) => row.quote_ref).filter((ref) => new RegExp(`${ref}(?!-)`).test(text));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })));
  // One company whose expired quotes move to Archived by age after a month: the 60-day expired quote is "archived" by age, not by hand.
  db.tables = { quotes: QUOTES, record_archive_state: ARCHIVED, organization_settings: [{ archive_after_months: 1 }] };
  db.fail = "";
  clearArchiveCache();
  clearSalesCache();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("View all (no decision) lists the undecided quotes that aren't archived by hand", async () => {
  expect(listed(await open("?filter=no-decision"))).toEqual(["QUO-SILENT"]);
});

it("View all (expired) keeps a quote archived only by age, which the dashboard counts, and leaves out one archived by hand", async () => {
  const text = await open("?filter=expired");
  expect(listed(text)).toEqual(["QUO-EXPIRED"]);
  expect(text).toContain("Expired (1)");
});

it("the Open Quotes tile leaves out the archived one; Accepted and Win Rate still count archived quotes", async () => {
  const text = await open("");
  expect(text).toMatch(/Open Quotes1£100\.00 awaiting reply/);
  expect(text).toMatch(/Accepted Quotes1£500\.00 won/);
  expect(text).toMatch(/Win Rate33%/); // 1 accepted of 3 decided or expired, two of the three archived
});

it("the archive list not loading: the Open Quotes tile is a dash, never a number with archived quotes in it", async () => {
  db.fail = "record_archive_state";
  expect(await open("")).toMatch(/Open Quotes—Couldn't load which quotes are archived/);
});
