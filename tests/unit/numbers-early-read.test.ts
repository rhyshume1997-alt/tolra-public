// @vitest-environment jsdom
/**
 * BOUNDARY (Numbers): Business Finances when its read was begun before the page was there (lib/numbers-early-read.ts).
 * Inputs: the real page and the real early and confirmed reads over a stand-in database that can hold back or fail any list. Output: pass/fail:
 * only the admin's view starts it, for the months the page opens with; it is used once, for that person, company, months and London month, and not when
 * an invoice or payment was changed in this tab since it began; what is in is on the first frame; a list it could not bring is asked for again before the page says so.
 * Must not change: the figures are the ones the page gets by itself. No network, no Supabase.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LISTS = ["invoices", "credit_notes", "invoice_payments", "machines", "machine_runs"];
const fake = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>[]>, failing: new Set<string>(), asked: [] as Array<{ table: string; from?: string }>, signals: new Set<AbortSignal>(),
  hold: false, waiting: [] as Array<() => void>, org: "org-a", user: "ann", role: "admin", replaced: [] as string[],
}));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: (table: string) => {
      const query: Record<string, unknown> = {};
      const asked: { table: string; from?: string } = { table };
      for (const op of ["select", "order", "or", "eq", "lt"]) query[op] = () => query;
      let [start, end] = [0, 999];
      query.range = (from: number, to: number) => { [start, end] = [from, to]; return query; };
      query.gte = (_column: string, value: string) => { asked.from ??= value; return query; };
      query.abortSignal = (signal: AbortSignal) => { fake.signals.add(signal); return query; };
      query.then = (done: (value: unknown) => unknown, failed: (error: unknown) => unknown) => {
        const fails = fake.failing.has(table);
        fake.asked.push(asked);
        return (async () => {
          if (fake.hold) await new Promise<void>((go) => { fake.waiting.push(go); });
          return fails ? { data: null, error: { message: "boom" } } : { data: (fake.rows[table] ?? []).filter((row) => !row.paid_on || String(row.paid_on) >= asked.from!).slice(start, end + 1), error: null };
        })().then(done, failed);
      };
      return query;
    },
  },
}));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ user: { id: fake.user }, profile: { id: fake.user, organization_id: fake.org }, activeRole: fake.role, loading: false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const router = { replace: (to: string) => { fake.replaced.push(to); } };

import NumbersPage from "@/app/(dashboard)/numbers/page";
import { dropConfirmedReads, settleConfirmedReads, startConfirmedRead } from "@/lib/confirmed-reads";
import { earlyReadsFor, startEarlyRead } from "@/lib/early-read";
import { noteModule4Change } from "@/lib/invoices/invoice-cache";
import { forgetKeptLists } from "@/lib/kept-lists";
import { londonMonthsEnding } from "@/lib/numbers";
import { earlyRead } from "@/lib/numbers-early-read";

const OWNER = "org-a:ann";
const person = (role = "admin") => ({ owner: OWNER, orgId: "org-a", userId: "ann", role });
const visit = (role: string | null) => ({ ...person(), role, path: "/numbers", params: new URLSearchParams() });

let root: Root | null = null;
const settle = (ms = 10) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const mount = () => { const host = document.createElement("div"); document.body.append(host); root = createRoot(host); };
const draw = async () => { await act(async () => root!.render(createElement(NumbersPage))); await settle(); };
const open = async () => { mount(); await draw(); };
const leave = async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; };
const release = async () => { fake.hold = false; fake.waiting.splice(0).forEach((go) => go()); await settle(); await settle(); };
const received = () => document.querySelector('[data-testid="numbers-received"]')?.textContent ?? "";
const loading = () => (document.body.textContent ?? "").includes("Loading Numbers");
const choose = async (months: string) => { await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) => el.textContent === months)!.click(); }); await settle(); };
/** One request a list, and the second page of the machine runs beside the first. */
const EARLY = LISTS.length + 1;
const begin = async (letIn: { owner: string; role: string } | null = { owner: OWNER, role: "admin" }, who = person()) => {
  startConfirmedRead("/numbers", who);
  await vi.waitFor(() => expect(fake.asked).toHaveLength(EARLY));
  await settle();
  settleConfirmedReads(letIn);
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  forgetKeptLists(); dropConfirmedReads(); earlyReadsFor(null); window.sessionStorage.clear(); window.history.replaceState(null, "", "/customers");
  Object.assign(fake, { failing: new Set(), asked: [], signals: new Set(), hold: false, waiting: [], org: "org-a", user: "ann", role: "admin", replaced: [] });
  fake.rows = { invoice_payments: [{ id: "p", amount: 100, paid_on: londonMonthsEnding(new Date(), 1)[0].start }] };
});
afterEach(async () => { await leave(); vi.useRealTimers(); });

describe("the read begun before the page is there", () => {
  it.each(["office", "workshop", "viewer", null])("%s starts nothing", async (role) => {
    expect(earlyRead.question(visit(role))).toBeNull();
    startConfirmedRead("/numbers", person(role as string));
    await settle(30);
    expect(fake.asked).toEqual([]);
  });

  it("is on the first frame when it is in, and nothing is asked for twice", async () => {
    await begin();
    mount();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    flushSync(() => root!.render(createElement(NumbersPage)));
    expect([received().includes("£100"), loading(), document.body.textContent!.includes("updating")]).toEqual([true, false, false]);
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await settle();
    expect(fake.asked.map((one) => one.table).sort()).toEqual([...LISTS, "machine_runs"].sort());
    expect(received()).toContain("£100");
  });

  it("is waited for when it is on its way, also from a tap in the menu, and kept for a return visit", async () => {
    fake.hold = true;
    earlyReadsFor(person());
    startEarlyRead("/numbers");
    await vi.waitFor(() => expect(fake.asked).toHaveLength(EARLY));
    await open();
    expect(loading()).toBe(true);
    await release();
    expect(received()).toContain("£100");
    expect(fake.asked).toHaveLength(EARLY);
    await leave();
    fake.hold = true;
    await open();
    expect([received().includes("£100"), loading()]).toEqual([true, false]);
    expect(fake.asked).toHaveLength(EARLY + 5);
  });

  it("the second page of machine runs is asked for beside the first, and every run counts", async () => {
    const run = (i: number) => ({ id: `r${i}`, machine_id: "m", started_at: new Date(Date.now() - (i + 1) * 720_000).toISOString(), ended_at: new Date(Date.now() - (i + 1) * 720_000 + 360_000).toISOString() });
    fake.rows.machines = [{ id: "m", name: "Mill" }];
    fake.rows.machine_runs = Array.from({ length: 1_200 }, (_, i) => run(i));
    fake.hold = true;
    startConfirmedRead("/numbers", person());
    await vi.waitFor(() => expect(fake.asked.filter((one) => one.table === "machine_runs")).toHaveLength(2));
    settleConfirmedReads({ owner: OWNER, role: "admin" });
    await open();
    await release();
    expect(document.querySelector('[data-testid="numbers-machines"]')?.textContent).toContain("120 h");
    expect(fake.asked).toHaveLength(EARLY);
  });

  it("is for the months this person chose last", async () => {
    await open();
    await choose("3");
    await leave();
    fake.asked = [];
    await begin();
    expect(fake.asked.find((one) => one.table === "invoice_payments")!.from).toBe(londonMonthsEnding(new Date(), 3)[0].start);
    await open();
    expect(document.body.textContent).toContain("Last 3 months");
    expect(fake.asked).toHaveLength(EARLY);
  });

  it.each([
    ["nobody was let in", null, {}], ["another person was", { owner: "org-a:bob", role: "admin" }, { user: "bob" }], ["it was another company", { owner: "org-b:ann", role: "admin" }, { org: "org-b" }],
    ["the view is another", { owner: OWNER, role: "office" }, {}],
  ])("is stopped and not used when %s", async (_why, letIn, now) => {
    await begin(letIn);
    expect([...fake.signals].map((signal) => signal.aborted)).toEqual([true]);
    fake.asked = [];
    Object.assign(fake, now);
    await open();
    expect(fake.asked).toHaveLength(5);
  });

  it("is not used in the next London month", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-30T22:59:58Z") }); // 23:59:58 on 30 June in London
    await begin();
    vi.setSystemTime(new Date("2026-06-30T23:00:01Z"));
    await open();
    expect(fake.asked).toHaveLength(EARLY + 5);
  });

  it.each(["a tap in the menu", "a refresh"])("begun by %s, is not used when a payment was saved after it began: the page reads again, with that payment", async (how) => {
    if (how === "a refresh") await begin();
    else {
      earlyReadsFor(person());
      startEarlyRead("/numbers");
      await vi.waitFor(() => expect(fake.asked).toHaveLength(EARLY));
      await settle();
    }
    fake.rows.invoice_payments.push({ id: "q", amount: 50, paid_on: londonMonthsEnding(new Date(), 1)[0].start });
    noteModule4Change("org-a");
    await open();
    expect([...fake.signals].map((signal) => signal.aborted)).toEqual([true]);
    expect(fake.asked).toHaveLength(EARLY + 5);
    expect(received()).toContain("£150");
  });

  it("answers the opening only: other months, and back again, are read again", async () => {
    await begin();
    await open();
    await choose("12");
    expect(fake.asked).toHaveLength(EARLY + 5);
    await choose("6");
    expect(fake.asked).toHaveLength(EARLY + 10);
  });

  it("another person or company while the page is open never gets it", async () => {
    fake.hold = true;
    await begin();
    await open();
    fake.rows = {};
    Object.assign(fake, { org: "org-b" });
    await draw();
    expect(fake.asked).toHaveLength(EARLY + 5);
    await release();
    expect(received()).toContain("£0");
  });

  it("a list it could not bring is asked for once more; still failing it is a dash, and Retry reads again", async () => {
    fake.failing.add("invoice_payments");
    await begin();
    expect(fake.asked).toHaveLength(EARLY);
    fake.hold = true;
    await open();
    expect([loading(), document.body.textContent!.includes("Couldn’t load this.")]).toEqual([true, false]);
    await release();
    expect(fake.asked).toHaveLength(EARLY + 5);
    expect(received()).toContain("—");
    fake.failing.clear();
    await act(async () => { [...document.querySelectorAll("button")].find((el) => el.textContent === "Retry")!.click(); });
    await settle();
    expect(received()).toContain("£100");
    await leave();
    dropConfirmedReads(); fake.asked = []; fake.failing.add("invoice_payments");
    await begin();
    fake.failing.clear();
    await open();
    expect(received()).toContain("£100");
  });
});
