// @vitest-environment jsdom
/**
 * BOUNDARY (Numbers): what stays on Business Finances for a return visit or a change of months (lib/numbers-cache.ts, lib/use-numbers-view.ts).
 * Inputs: made-up rows; the real page over a fake database whose answers can be held back. Output: pass/fail: figures from rows read for
 * a longer stretch are the same as from rows read for the chosen one; kept figures are marked as updating, belong to one admin in one
 * company, and give way to whatever the fresh read says.
 * Must not change: the expected figures are always worked out from an exact read, never from the kept one. No network, no Supabase.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const fake = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>[]>, failing: new Set<string>(), asked: [] as string[],
  hold: false, waiting: [] as Array<() => void>, org: "org-a", user: "ann", role: "admin", replaced: [] as string[],
}));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: (table: string) => {
      const query: Record<string, unknown> = {};
      const tests: Array<(row: Row) => boolean> = [];
      for (const op of ["select", "order", "or", "eq"]) query[op] = () => query;
      // The figures cut the rows to their months themselves, so only a payment's window is applied here: enough to tell the reads apart.
      query.gte = (column: string, value: string) => { if (table === "invoice_payments") tests.push((row) => String(row[column]) >= value); return query; };
      query.lt = () => query;
      query.range = async (from: number, to: number) => {
        const org = fake.org, fails = fake.failing.has(table);
        fake.asked.push(table);
        if (fake.hold) await new Promise<void>((go) => { fake.waiting.push(go); });
        if (fails) return { data: null, error: { message: "boom" } };
        return { data: (fake.rows[`${org} ${table}`] ?? []).filter((row) => tests.every((test) => test(row))).slice(from, to + 1), error: null };
      };
      return query;
    },
  },
}));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ user: { id: fake.user }, profile: { id: fake.user, organization_id: fake.org }, activeRole: fake.role, loading: false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const router = { replace: (to: string) => { fake.replaced.push(to); } };

import NumbersPage from "@/app/(dashboard)/numbers/page";
import { DASHBOARD_CACHE_TTL_MS } from "@/lib/dashboard-cache";
import { forgetKeptLists } from "@/lib/kept-lists";
import { londonMonthsEnding, windowOf } from "@/lib/numbers";
import { readKeptNumbers, writeKeptNumbers } from "@/lib/numbers-cache";
import { numbersPeriods, numbersView, type NumbersRows } from "@/lib/numbers-figures";

const STRETCHES = [3, 6, 12];

/** A year of rows with awkward pence, drafts, credits, reversals, runs across month ends and one still going. */
function year(now: Date) {
  const day = (back: number) => new Date(now.getTime() - back * 86_400_000).toISOString();
  const invoices = Array.from({ length: 400 }, (_, i) => ({
    id: `i${i}`, customer: ["Acme Ltd", " Acme Ltd ", "Beta", "Cole", null][i % 5], status: ["sent", "paid", "draft", "void"][i % 7 === 0 ? 2 : i % 11 === 0 ? 3 : i % 2],
    subtotal: 10.1 + i * 0.37, vat: (10.1 + i * 0.37) * 0.2, carriage: i % 9 ? null : 4.99, total: (10.1 + i * 0.37) * 1.2, invoice_date: i % 6 ? day(i).slice(0, 10) : null, created_at: day(i),
  }));
  const credits = Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, customer: ["Beta", "Cole"][i % 2], status: "issued", vat: 0.33 * i, total: 1.98 * i, credit_date: day(i * 9).slice(0, 10) }));
  const payments = Array.from({ length: 300 }, (_, i) => ({ id: `p${i}`, amount: (i % 13 ? 1 : -1) * (7.77 + i * 0.11), paid_on: day(i * 1.2).slice(0, 10) }));
  const machines = [{ id: "m1", name: "Mill" }, { id: "m2", name: "Lathe" }, { id: "m3", name: "Saw" }];
  const runs = Array.from({ length: 200 }, (_, i) => ({ id: `r${i}`, machine_id: ["m1", "m2", "sold"][i % 3], started_at: day(i * 1.9), ended_at: i ? day(i * 1.9 - 0.7) : null }));
  return { invoices, credits, payments, machines, runs };
}
/** The rows the page's own reads would bring back for exactly these months (the filters of lib/use-numbers-view.ts). */
function readFor(all: ReturnType<typeof year>, now: Date, months: number): NumbersRows {
  const w = windowOf(londonMonthsEnding(now, months));
  const inWindow = (date: string | null, at: string) => (date ? date >= w.start && date < w.end : at >= w.startAt && at < w.endAt);
  return {
    now,
    invoices: { rows: all.invoices.filter((row) => inWindow(row.invoice_date, row.created_at)) },
    credits: { rows: all.credits.filter((row) => row.credit_date >= w.start && row.credit_date < w.end) },
    payments: { rows: all.payments.filter((row) => row.paid_on >= w.start && row.paid_on < w.end) },
    machines: { rows: all.machines },
    runs: { rows: all.runs.filter((row) => row.started_at < w.endAt && (!row.ended_at || row.ended_at > w.startAt)) },
  };
}
const viewOf = (rows: NumbersRows, months: number) => numbersView(rows, numbersPeriods(rows, months));

describe("figures from a longer stretch are the figures of the shorter one", () => {
  // The clocks go back in October and forward in March: both are inside a stretch here.
  it.each(["2026-12-24T10:00:00Z", "2026-11-01T00:10:00Z", "2026-05-31T23:30:00Z"])("every figure is identical at %s", (at) => {
    const now = new Date(at);
    const all = year(now);
    for (const months of STRETCHES) for (const longer of STRETCHES.filter((stretch) => stretch > months)) {
      const exact = viewOf(readFor(all, now, months), months);
      expect(exact.cash.some((month) => month.invoiced), "the rows give figures").toBe(true);
      expect(viewOf(readFor(all, now, longer), months), `${months} from ${longer}`).toStrictEqual(exact);
    }
  });

  it("an invoice with no figures only blanks the stretch it is in", () => {
    const now = new Date("2026-12-24T10:00:00Z");
    const all = year(now);
    Object.assign(all.invoices.find((row) => row.invoice_date?.startsWith("2026-08") && row.status === "sent")!, { subtotal: null, vat: null, carriage: null, total: null });
    expect(viewOf(readFor(all, now, 12), 3)).toStrictEqual(viewOf(readFor(all, now, 3), 3));
    expect(viewOf(readFor(all, now, 12), 3).customers).not.toBeNull();
    expect(viewOf(readFor(all, now, 12), 6).customers).toBeNull();
  });
});

describe("what is kept (lib/numbers-cache.ts)", () => {
  const now = new Date("2026-12-24T10:00:00Z");
  const rows = (at = now) => readFor(year(at), at, 6);
  beforeEach(() => forgetKeptLists());

  it("is for one person in one company, and gone with the other kept lists", () => {
    const kept = rows();
    writeKeptNumbers("org-a", "ann", 6, kept, now.getTime());
    expect(readKeptNumbers("org-a", "ann", 6, STRETCHES, now)).toBe(kept);
    for (const [org, user] of [["org-b", "ann"], ["org-a", "bob"], [null, "ann"], ["org-a", null]] as const) expect(readKeptNumbers(org, user, 6, STRETCHES, now)).toBeNull();
    writeKeptNumbers(null, "ann", 6, kept, now.getTime());
    forgetKeptLists();
    expect(readKeptNumbers("org-a", "ann", 6, STRETCHES, now)).toBeNull();
  });

  it("answers a shorter stretch from the shortest longer one, never a longer from a shorter", () => {
    const [six, twelve] = [rows(), rows()];
    writeKeptNumbers("org-a", "ann", 12, twelve, now.getTime());
    expect(readKeptNumbers("org-a", "ann", 3, STRETCHES, now)).toBe(twelve);
    writeKeptNumbers("org-a", "ann", 6, six, now.getTime());
    expect(readKeptNumbers("org-a", "ann", 3, STRETCHES, now)).toBe(six);
    forgetKeptLists();
    writeKeptNumbers("org-a", "ann", 6, six, now.getTime());
    expect(readKeptNumbers("org-a", "ann", 12, STRETCHES, now)).toBeNull();
  });

  it("lasts five minutes and never past the end of the London month it was read in", () => {
    writeKeptNumbers("org-a", "ann", 6, rows(), now.getTime());
    expect(readKeptNumbers("org-a", "ann", 6, STRETCHES, new Date(now.getTime() + DASHBOARD_CACHE_TTL_MS + 1))).toBeNull();
    const evening = new Date("2026-05-31T22:59:00Z"); // 23:59 on 31 May in London
    writeKeptNumbers("org-a", "ann", 6, rows(evening), evening.getTime());
    expect(readKeptNumbers("org-a", "ann", 6, STRETCHES, new Date("2026-05-31T22:59:30Z"))).not.toBeNull();
    expect(readKeptNumbers("org-a", "ann", 6, STRETCHES, new Date("2026-05-31T23:00:30Z"))).toBeNull();
  });

  it("a load with a list that could not be read is not kept", () => {
    writeKeptNumbers("org-a", "ann", 6, { ...rows(), runs: { failed: true } }, now.getTime());
    expect(readKeptNumbers("org-a", "ann", 6, STRETCHES, now)).toBeNull();
  });
});

describe("the page", () => {
  let root: Root | null = null;
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  const draw = async () => { await act(async () => root!.render(createElement(NumbersPage))); await settle(); };
  const open = async () => { const host = document.createElement("div"); document.body.append(host); root = createRoot(host); await draw(); };
  const leave = async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; };
  const release = async () => { fake.hold = false; fake.waiting.splice(0).forEach((go) => go()); await settle(); await settle(); };
  const received = () => document.querySelector('[data-testid="numbers-received"]')?.textContent ?? "";
  const updating = () => (document.body.textContent ?? "").includes("Showing your last figures, updating…");
  const loading = () => (document.body.textContent ?? "").includes("Loading Numbers");
  const choose = async (months: string) => { await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) => el.textContent === months)!.click(); }); await settle(); };
  const pay = (org: string, amount: number, monthsAgo = 0) => {
    const month = londonMonthsEnding(new Date(), monthsAgo + 1)[0];
    (fake.rows[`${org} invoice_payments`] ??= []).push({ id: `${org}-${amount}`, amount, paid_on: month.start });
  };

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
    Object.assign(fake, { rows: {}, failing: new Set(), asked: [], hold: false, waiting: [], org: "org-a", user: "ann", role: "admin", replaced: [] });
    forgetKeptLists();
    pay("org-a", 100);
  });
  afterEach(leave);

  it("a return visit shows the last figures at once, marked as updating, then the fresh ones; the database is asked every time", async () => {
    fake.hold = true;
    await open();
    expect(loading()).toBe(true);
    await release();
    expect([received().includes("£100"), updating()]).toEqual([true, false]);
    await leave();

    pay("org-a", 20);
    fake.asked = [];
    fake.hold = true;
    await open();
    expect([received().includes("£100"), updating(), loading()]).toEqual([true, true, false]);
    expect(document.querySelector('[data-testid="numbers-cash"]')?.getAttribute("aria-busy")).toBe("true");
    expect(fake.asked).toHaveLength(5);
    await release();
    expect([received().includes("£120"), updating()]).toEqual([true, false]);
    expect(document.querySelector('[data-testid="numbers-cash"]')?.getAttribute("aria-busy")).toBeNull();
  });

  it("a shorter stretch is shown from the longer one while it is read; a longer one is not guessed", async () => {
    pay("org-a", 7, 4); // four months ago: in six months, not in three
    await open();
    expect(received()).toContain("£107");
    fake.hold = true;
    await choose("3");
    expect([received().includes("£100"), updating()]).toEqual([true, true]);
    expect(document.querySelectorAll('[data-testid^="numbers-cash-2"]')).toHaveLength(3);
    await release();
    expect([received().includes("£100"), updating()]).toEqual([true, false]);
    fake.hold = true;
    await choose("12");
    expect(loading()).toBe(true);
    await release();
    expect(document.querySelectorAll('[data-testid^="numbers-cash-2"]')).toHaveLength(12);
  });

  it("the chosen months are still chosen on the next visit", async () => {
    await open();
    await choose("3");
    await leave();
    await open();
    expect(document.body.textContent).toContain("Last 3 months");
  });

  it("a fresh read that fails is a dash, never the kept figure and never 0; Retry shows no kept figure either", async () => {
    await open();
    await leave();
    fake.failing.add("invoice_payments");
    await open();
    expect(received()).toContain("—");
    expect(received()).not.toMatch(/£/);
    expect(updating()).toBe(false);
    fake.failing.clear();
    fake.hold = true;
    await act(async () => { [...document.querySelectorAll("button")].find((el) => el.textContent === "Retry")!.click(); });
    expect([loading(), updating()]).toEqual([true, false]);
    await release();
    expect(received()).toContain("£100");
  });

  it.each([["another company", { org: "org-b" }], ["another person", { user: "bob" }]])("%s never sees them, also when it changes with the page open", async (_who, other) => {
    await open();
    pay("org-b", 5);
    fake.hold = true;
    Object.assign(fake, other);
    await draw();
    expect(document.body.textContent).not.toContain("£100");
    expect(loading()).toBe(true);
    await release();
    await leave();
    forgetKeptLists();
    Object.assign(fake, { org: "org-a", user: "ann" });
    await open();
    await leave();
    fake.hold = true;
    Object.assign(fake, other);
    await open();
    expect(document.body.textContent).not.toContain("£100");
  });

  it("an answer that arrives after the page was left is not kept", async () => {
    fake.hold = true;
    await open();
    await leave();
    forgetKeptLists();
    await release();
    expect(readKeptNumbers("org-a", "ann", 6, STRETCHES)).toBeNull();
  });

  it("the newest choice wins: a slow answer for the months before it is not shown", async () => {
    pay("org-a", 7, 4);
    fake.hold = true;
    await open();
    const slow = fake.waiting.splice(0);
    await choose("3");
    await release();
    expect(received()).toContain("£100");
    slow.forEach((go) => go());
    await settle();
    expect(received()).toContain("£100");
    expect(document.querySelectorAll('[data-testid^="numbers-cash-2"]')).toHaveLength(3);
  });

  it("someone who isn't an admin is sent away, and nothing is read or shown from what was kept", async () => {
    await open();
    await leave();
    fake.asked = [];
    fake.role = "office";
    await open();
    expect(fake.replaced).toEqual(["/dashboard"]);
    expect(fake.asked).toEqual([]);
    expect(document.body.textContent).not.toContain("£");
  });

  it("the chart's box is there with its height before the chart's own code is", async () => {
    await open();
    expect(document.querySelector('[data-testid="numbers-cash-chart"]')?.className).toBe("h-56");
  });
});
