/**
 * E6 (migration 132): the dashboard's quote and money tiles worked out in the database must be the SAME figures the page worked out
 * from every row, to the last bit, and the same text on screen. tests/fixtures/dashboard-tiles-132.json holds, for five signed-in people
 * on one seed, the rows the old reads fetch and 132's six answers (made on PostgreSQL 16 by
 * tests/scripts/sql/132_dashboard_tile_figures.fixture.sql; hand counts and row-level security in 132_dashboard_tile_figures.proof.sql).
 * Both sides go through the app's own code here. The one figure that is not the same to the last bit is the money-owed total: the old
 * page added pounds as floats (634.3200000000002), 132 returns exact whole pence (63432 -> 634.32). It must be within half a penny of
 * the old float, the same pence, and the same text on screen (whole pounds), for every person; Delta is the one seeded case where the
 * old float sum (3.4999999999999996) showed a pound less than the exact 3.50 rounds to: £3 then, £4 now.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  loadMoneyTiles, loadQuoteTiles, moneyTilesFromAggregate, moneyTilesFromRows, overdueOwed, quoteTilesFromAggregates, quoteTilesFromRows,
  type TileClient, withoutArchivedOpen, withoutLostRfqs,
} from "@/lib/dashboard-tile-figures";
import { lights } from "@/lib/dashboard-analytics";
import { gbp } from "@/lib/money";

/* eslint-disable @typescript-eslint/no-explicit-any */
const fixture = JSON.parse(readFileSync(path.join(__dirname, "../fixtures/dashboard-tiles-132.json"), "utf8"));
const dates = fixture.dates as { today: string; monthStart: string; ninetyDaysAgo: string };
const people = Object.entries(fixture.people as Record<string, { rows: Record<string, any[]>; rpc: Record<string, any> }>);
const aggregates = (rpc: Record<string, any>) => ({ open: rpc.open, sent: rpc.sent, won: rpc.won, outcomes: rpc.outcomes, rfqs: rpc.rfqs });
/** The page's overdue sum (dashboard page.tsx: lib/dashboard-tile-figures overdueOwed, the late buckets in whole pence). */
const overdue = (m: ReturnType<typeof moneyTilesFromRows>) => overdueOwed(m.owedByAge);
/** How the page added the late buckets before: pounds as floats. */
const overdueInPounds = (m: ReturnType<typeof moneyTilesFromRows>) => (m.owedByAge ? m.owedByAge.filter((b) => b.key !== "not_due").reduce((sum, b) => sum + b.value, 0) : null);
/** What the tiles print (the page's num/money and gbp helpers, the Money owed light), so "the same" also means the same text on screen. */
const shown = (t: ReturnType<typeof quoteTilesFromRows>, m: ReturnType<typeof moneyTilesFromRows>) => ({
  openQuotes: t.openQuotes, pipeline: t.pipelineValue === null ? null : gbp(t.pipelineValue, 0), rfqs: t.rfqsToQuote, sent: t.quotesSentThisMonth,
  won: JSON.stringify(t.quotesWon), quotes90: JSON.stringify(t.quotes90), invoices: m.unpaidInvoices,
  moneyOwed: m.moneyOwed === null ? null : gbp(m.moneyOwed, 0), toConfirm: m.toConfirm, byAge: JSON.stringify(m.owedByAge?.map((b) => gbp(b.value, 0))),
  overdue: overdue(m) === null ? null : gbp(overdue(m)!, 0), light: lights.moneyOwed(m.moneyOwed, overdue(m)),
});
/** Where the old float total's text differed from the exact total's: only Delta (exactly 3.50, old float sum 3.4999999999999996). */
const OLD_FLOAT_SHOWED: Record<string, { old: string; now: string }> = { delta_admin: { old: "£3", now: "£4" } };

describe("132 parity: the database's answers give exactly the old figures", () => {
  it("the fixture covers five people and the awkward rows", () => {
    expect(people.map(([who]) => who).sort()).toEqual(["alpha_admin", "alpha_office_quotes_hidden", "beta_admin", "delta_admin", "gamma_admin"]);
    expect(fixture.people.alpha_admin.rows.quotes.length).toBe(20);
    expect(fixture.people.alpha_admin.rows.unpaid.length).toBe(58);
    expect(fixture.people.gamma_admin.rows.unpaid.length).toBe(203);
    expect(fixture.people.delta_admin.rows.unpaid.length).toBe(3);
  });

  it("every answer is whole numbers only (counts and pence: no float, whose JSON text depends on extra_float_digits)", () => {
    for (const [who, { rpc }] of people) {
      for (const [fn, answer] of Object.entries(rpc)) {
        for (const [key, value] of Object.entries(answer as Record<string, unknown>)) expect(Number.isSafeInteger(value), `${who} ${fn}.${key}`).toBe(true);
      }
      expect(Object.keys(rpc.owed).sort(), who).toEqual(["invoices", "late_1_30", "late_31_60", "late_60_plus", "not_due", "owed_pence", "to_confirm"]);
    }
  });

  it("no half pence: every amount the old reads add has at most two decimals", () => {
    for (const [who, { rows }] of people) {
      for (const row of rows.unpaid) {
        for (const key of ["total", "amount_paid", "credited_amount", "refunded_amount"]) {
          const v = Number(row[key] ?? 0);
          expect(Math.abs(Math.round(v * 100) - v * 100), `${who} ${row.invoice_ref} ${key}`).toBeLessThan(1e-6);
        }
      }
    }
  });

  it("the money-owed edge cases are real: the old float totals drift off the exact pence (alpha, gamma, delta)", () => {
    const old = (who: string) => moneyTilesFromRows(fixture.people[who].rows.unpaid, dates.today).moneyOwed;
    const now = (who: string) => moneyTilesFromAggregate(fixture.people[who].rpc.owed).moneyOwed;
    expect([old("alpha_admin"), now("alpha_admin")]).toEqual([634.3200000000002, 634.32]);
    expect(old("gamma_admin")).not.toBe(now("gamma_admin"));
    expect(now("gamma_admin")).toBe(94.07);
    expect([old("delta_admin"), now("delta_admin")]).toEqual([3.4999999999999996, 3.5]);
    // over-paid, over-credited: 0 (never below zero); refunded after paying: 4.00; part-paid: 66.67 (Gamma, 9407 pence in all)
    const g = fixture.people.gamma_admin.rows.unpaid;
    expect(["INV-GO", "INV-GC", "INV-GR", "INV-GP"].map((ref) => moneyTilesFromRows(g.filter((r: any) => r.invoice_ref === ref), dates.today).moneyOwed)).toEqual([0, 0, 4, 66.67]);
  });

  for (const [who, { rows, rpc }] of people) {
    it(`${who}: quote tiles identical (open, value, accepted, RFQs, sent, won, 90 days)`, () => {
      const before = quoteTilesFromRows(rows.quotes, rows.declined, rows.rfqs, dates);
      const after = quoteTilesFromAggregates(aggregates(rpc));
      expect(after).toStrictEqual(before);
      expect(Object.is(after.pipelineValue, before.pipelineValue)).toBe(true);
    });
    it(`${who}: money tiles identical (invoices, to confirm, by age to the last bit; owed the exact pence of the old float total)`, () => {
      const before = moneyTilesFromRows(rows.unpaid, dates.today);
      const after = moneyTilesFromAggregate(rpc.owed);
      expect({ ...after, moneyOwed: 0 }).toStrictEqual({ ...before, moneyOwed: 0 });
      after.owedByAge!.forEach((b, i) => expect(Object.is(b.value, before.owedByAge![i].value)).toBe(true));
      expect(after.moneyOwed).toBe(rpc.owed.owed_pence / 100);
      expect(Math.round(before.moneyOwed! * 100)).toBe(rpc.owed.owed_pence);
      expect(Math.abs(before.moneyOwed! - after.moneyOwed!)).toBeLessThan(0.005);
    });
    it(`${who}: the same text on every tile${OLD_FLOAT_SHOWED[who] ? " (Money owed: the exact total's rounding, where the old float fell below 50p)" : ""}`, () => {
      const now = shown(quoteTilesFromAggregates(aggregates(rpc)), moneyTilesFromAggregate(rpc.owed));
      const old = shown(quoteTilesFromRows(rows.quotes, rows.declined, rows.rfqs, dates), moneyTilesFromRows(rows.unpaid, dates.today));
      const differs = OLD_FLOAT_SHOWED[who];
      if (differs) {
        expect([old.moneyOwed, now.moneyOwed]).toEqual([differs.old, differs.now]);
        expect(now.moneyOwed).toBe(gbp(rpc.owed.owed_pence / 100, 0));
        expect({ ...now, moneyOwed: null }).toEqual({ ...old, moneyOwed: null });
      } else {
        expect(now).toEqual(old);
      }
    });
  }

  it("alpha admin against the hand count (seed comments)", () => {
    const { rows, rpc } = fixture.people.alpha_admin;
    const t = quoteTilesFromAggregates(aggregates(rpc));
    expect(t).toMatchObject({ openQuotes: 6, pipelineValue: 1235128.19, acceptedQuotes: 3, rfqsToQuote: 4, quotesSentThisMonth: 8, quotesWon: { count: 2, undated: 1 } });
    expect(t.quotes90).toEqual({ outcomes: [
      { key: "accepted", label: "Accepted", count: 2 }, { key: "sent", label: "Awaiting reply", count: 6 },
      { key: "expired", label: "Expired", count: 1 }, { key: "rejected", label: "Rejected", count: 1 }], winRate: 50 });
    const m = moneyTilesFromAggregate(rpc.owed);
    // Exact whole pence (63432); the old page's float sum in id order was 634.3200000000002. £634 on screen either way.
    expect(rpc.owed.owed_pence).toBe(63432);
    expect(m.moneyOwed).toBe(634.32);
    expect(moneyTilesFromRows(rows.unpaid, dates.today).moneyOwed).toBe(634.3200000000002);
    expect(gbp(m.moneyOwed!, 0)).toBe(gbp(moneyTilesFromRows(rows.unpaid, dates.today).moneyOwed!, 0));
    expect(m).toMatchObject({ unpaidInvoices: 49, toConfirm: 2 });
    expect(m.owedByAge!.map((b) => b.value)).toEqual([197.87, 153.05, 143.4, 140]);
  });
});

describe("132 money on screen: whole pence in, the page's own gbp(value, 0) out", () => {
  const answer = (pence: number) => ({ to_confirm: 0, invoices: 1, owed_pence: pence, not_due: pence, late_1_30: pence, late_31_60: pence, late_60_plus: pence });
  /** The headline (KPI card money() and the panel's meta: gbp(value, 0)) and each bucket row (gbp(b.value, 0)), as the page renders them. */
  const rendered = (pence: number) => {
    const m = moneyTilesFromAggregate(answer(pence));
    return [gbp(m.moneyOwed!, 0), ...m.owedByAge!.map((b) => gbp(b.value, 0))];
  };

  it("349p -> £3, 350p -> £4, 351p -> £4 (Intl's half-expand: half a pound rounds up), headline and every bucket alike", () => {
    expect(rendered(349)).toEqual(Array(5).fill("£3"));
    expect(rendered(350)).toEqual(Array(5).fill("£4"));
    expect(rendered(351)).toEqual(Array(5).fill("£4"));
  });

  it("negatives (never sent: every invoice's balance is at least 0, buckets only count pence > 0) would round away from zero: -£3, -£4, -£4", () => {
    // The page formats with gbp (Intl.NumberFormat, half-expand), never Math.round (which gives -3 for -3.5): headline and buckets alike.
    expect(Math.round(-3.5)).toBe(-3);
    expect(rendered(-349)).toEqual(Array(5).fill("-£3"));
    expect(rendered(-350)).toEqual(Array(5).fill("-£4"));
    expect(rendered(-351)).toEqual(Array(5).fill("-£4"));
    for (const [who, { rpc }] of people) for (const [key, v] of Object.entries(rpc.owed)) expect(v as number, `${who} ${key}`).toBeGreaterThanOrEqual(0);
  });

  it("the headline and every bucket are the database's whole pence / 100, nothing added up in the browser", () => {
    // Deliberately inconsistent pence: if the headline or a bucket were summed from anything else, it would not be exactly its own field.
    const m = moneyTilesFromAggregate({ to_confirm: 0, invoices: 3, owed_pence: 63432, not_due: 1, late_1_30: 29, late_31_60: 7, late_60_plus: 10 });
    expect(m.moneyOwed).toBe(634.32);
    expect(m.owedByAge!.map((b) => b.value)).toEqual([0.01, 0.29, 0.07, 0.1]);
    for (const [who, { rpc }] of people) {
      const t = moneyTilesFromAggregate(rpc.owed);
      expect(Object.is(t.moneyOwed, rpc.owed.owed_pence / 100), who).toBe(true);
      for (const b of t.owedByAge!) {
        expect(Number.isSafeInteger(rpc.owed[b.key]), `${who} ${b.key}`).toBe(true);
        expect(Object.is(b.value, rpc.owed[b.key] / 100), `${who} ${b.key}`).toBe(true);
      }
    }
  });
});

describe("132 overdue: the three late buckets added in whole pence, divided once", () => {
  const tiles = (late: [number, number, number], notDue = 0) =>
    moneyTilesFromAggregate({ to_confirm: 0, invoices: 3, owed_pence: notDue + late[0] + late[1] + late[2], not_due: notDue, late_1_30: late[0], late_31_60: late[1], late_60_plus: late[2] });

  it("1p + 201p + 148p = 350p overdue: £4 (adding pounds gave 3.4999999999999996, £3); not due is never counted", () => {
    const m = tiles([1, 201, 148], 99999);
    expect(overdueInPounds(m)).toBe(3.4999999999999996);
    expect(gbp(overdueInPounds(m)!, 0)).toBe("£3");
    expect(overdueOwed(m.owedByAge)).toBe(3.5);
    expect(gbp(overdueOwed(m.owedByAge)!, 0)).toBe("£4");
    expect(lights.moneyOwed(m.moneyOwed, overdueOwed(m.owedByAge))).toBe("red");
  });

  it("nothing late: 0 (light green when something is owed); no buckets (read failed): null", () => {
    const m = tiles([0, 0, 0], 500);
    expect(overdueOwed(m.owedByAge)).toBe(0);
    expect(lights.moneyOwed(m.moneyOwed, overdueOwed(m.owedByAge))).toBe("green");
    expect(overdueOwed(null)).toBeNull();
  });

  it("every fixture person: the late buckets' pence / 100, and the same text and light as adding pounds gave", () => {
    for (const [who, { rows, rpc }] of people) {
      const now = moneyTilesFromAggregate(rpc.owed);
      expect(overdueOwed(now.owedByAge), who).toBe((rpc.owed.late_1_30 + rpc.owed.late_31_60 + rpc.owed.late_60_plus) / 100);
      const old = moneyTilesFromRows(rows.unpaid, dates.today);
      expect(gbp(overdueOwed(now.owedByAge)!, 0), who).toBe(gbp(overdueInPounds(old)!, 0));
      expect(lights.moneyOwed(now.moneyOwed, overdueOwed(now.owedByAge)), who).toBe(lights.moneyOwed(old.moneyOwed, overdueInPounds(old)));
    }
  });
});

/**
 * A fake client: rpc answers from `answers` (or the given error); from() pages over the fixture rows like PostgREST with order+range.
 * `archived`: the ids archived by hand (record_archive_state), or an error for that read; none unless a test gives some. A read narrowed
 * with .ilike("status", ...) gets only the rows of that status in any case, as the database would answer.
 * An RFQ read narrowed with .eq() gets only the matching rows.
 */
function fakeClient(rows: Record<string, any[]>, answers: Record<string, any>, rpcError?: (fn: string) => { code: string; message: string } | null, archived: string[] | Error = [], quotesError?: Error) {
  const calls: string[] = [];
  const client: TileClient = {
    rpc: async (fn) => {
      calls.push(`rpc:${fn}`);
      const error = rpcError?.(fn) ?? null;
      return error ? { data: null, error } : { data: answers[fn], error: null };
    },
    from: (table: string) => {
      let source: any[] = table === "record_archive_state" ? (Array.isArray(archived) ? archived.map((record_id) => ({ record_id })) : [])
        : table === "quotes" ? rows.quotes : table === "quote_line_items" ? rows.declined : table === "rfqs" ? rows.rfqs : rows.unpaid;
      const error = table === "record_archive_state" && archived instanceof Error ? archived : table === "quotes" && quotesError ? quotesError : null;
      const chain: any = {
        select: () => chain, order: () => chain, neq: () => chain, or: () => chain,
        eq: (column: string, value: unknown) => { if (table === "rfqs") source = source.filter((row) => row[column] === value); return chain; },
        ilike: (column: string, value: string) => { source = source.filter((row) => String(row[column] ?? "").toLowerCase() === value); return chain; },
        range: async (from: number, to: number) => { calls.push(`read:${table}`); return error ? { data: null, error } : { data: source.slice(from, to + 1), error: null }; },
      };
      return chain;
    },
  };
  return { client, calls };
}
const rpcAnswers = (rpc: Record<string, any>) => ({
  dashboard_open_quotes: rpc.open, dashboard_quotes_sent: rpc.sent, dashboard_quotes_won: rpc.won,
  dashboard_quote_outcomes: rpc.outcomes, dashboard_rfqs_to_quote: rpc.rfqs, dashboard_money_owed: rpc.owed,
});

describe("132 loaders: one call per tile, the old reads while 132 is missing", () => {
  const { rows, rpc } = fixture.people.alpha_admin;
  const has068 = async () => true;

  it("132 applied: five quote calls and one money call, one read of what is archived by hand and one of the RFQs marked as lost (none of either: no other row is read)", async () => {
    const { client, calls } = fakeClient(rows, rpcAnswers(rpc));
    const quotes = await loadQuoteTiles(client, dates, has068);
    const money = await loadMoneyTiles(client, dates.today);
    expect(calls.filter((c) => c.startsWith("read:"))).toEqual(["read:record_archive_state", "read:rfqs"]);
    expect(calls.filter((c) => c.startsWith("rpc:")).sort()).toEqual(["rpc:dashboard_money_owed", "rpc:dashboard_open_quotes", "rpc:dashboard_quote_outcomes", "rpc:dashboard_quotes_sent", "rpc:dashboard_quotes_won", "rpc:dashboard_rfqs_to_quote"]);
    expect(quotes).toStrictEqual(quoteTilesFromRows(rows.quotes, rows.declined, rows.rfqs, dates));
    expect(money).toStrictEqual(moneyTilesFromAggregate(rpc.owed));
    expect(shown(quotes, money)).toEqual(shown(quotes, moneyTilesFromRows(rows.unpaid, dates.today)));
  });

  it("132 not applied (function missing): the old reads, same figures", async () => {
    const missing = () => ({ code: "PGRST202", message: "Could not find the function public.dashboard_open_quotes in the schema cache" });
    const { client, calls } = fakeClient(rows, {}, missing);
    const quotes = await loadQuoteTiles(client, dates, has068);
    const money = await loadMoneyTiles(client, dates.today);
    expect(calls).toEqual(expect.arrayContaining(["read:quotes", "read:quote_line_items", "read:rfqs", "read:invoices"]));
    expect(quotes).toStrictEqual(quoteTilesFromAggregates(aggregates(rpc)));
    expect(money).toStrictEqual(moneyTilesFromRows(rows.unpaid, dates.today));
    expect(shown(quotes, money)).toEqual(shown(quotes, moneyTilesFromAggregate(rpc.owed)));
  });

  it("another failure blanks only that tile (a dash), never falls back or fakes a number", async () => {
    const { client, calls } = fakeClient(rows, rpcAnswers(rpc), (fn) => (fn === "dashboard_quotes_won" || fn === "dashboard_money_owed" ? { code: "57014", message: "canceling statement due to statement timeout" } : null));
    const quotes = await loadQuoteTiles(client, dates, has068);
    const money = await loadMoneyTiles(client, dates.today);
    expect(calls.filter((c) => c.startsWith("read:"))).toEqual(["read:record_archive_state", "read:rfqs"]);
    expect(quotes.quotesWon).toBeNull();
    expect(quotes.openQuotes).toBe(6);
    expect(money).toEqual({ failed: true, toConfirm: null, unpaidInvoices: null, moneyOwed: null, owedByAge: null });
  });
});

describe("Open quotes leaves out the quotes archived by hand; every other quote figure still counts them", () => {
  const { rows, rpc } = fixture.people.alpha_admin;
  const has068 = async () => true;
  const isOpen = (row: any) => String(row.status).toLowerCase() === "sent" && (!row.valid_until || row.valid_until >= dates.today);
  const open = rows.quotes.filter(isOpen);
  const accepted = rows.quotes.filter((row: any) => row.status === "accepted");
  const archivedIds = [open[0].id, open[1].id, accepted[0].id].map(String);
  const pence = (list: any[]) => list.reduce((sum, row) => sum + Math.round(Number(row.total_value ?? 0) * 100), 0);
  const missing = () => ({ code: "PGRST202", message: "Could not find the function public.dashboard_open_quotes in the schema cache" });
  const everyQuote = quoteTilesFromAggregates(aggregates(rpc));

  for (const [side, rpcError] of [["132 applied", undefined], ["132 not applied", missing]] as const) {
    it(`${side}: two open quotes and an accepted one archived: only Open quotes and its value go down, by the two open ones`, async () => {
      const { client } = fakeClient(rows, rpcAnswers(rpc), rpcError, archivedIds);
      const tiles = await loadQuoteTiles(client, dates, has068);
      expect(open).toHaveLength(6);
      expect(tiles.openQuotes).toBe(4);
      expect(Math.round(tiles.pipelineValue! * 100)).toBe(pence(open.slice(2)));
      expect({ ...tiles, openQuotes: null, pipelineValue: null }).toStrictEqual({ ...everyQuote, openQuotes: null, pipelineValue: null });
    });

    it(`${side}: the archive can't be read: Open quotes and its value are dashes, the other tiles stay`, async () => {
      const { client } = fakeClient(rows, rpcAnswers(rpc), rpcError, new Error("boom"));
      expect(await loadQuoteTiles(client, dates, has068)).toStrictEqual({ ...everyQuote, openQuotes: null, pipelineValue: null });
    });
  }

  it("the archived quotes themselves can't be read: a dash too, never the figure with them in it", async () => {
    const { client } = fakeClient(rows, rpcAnswers(rpc), undefined, archivedIds, new Error("boom"));
    expect(await loadQuoteTiles(client, dates, has068)).toStrictEqual({ ...everyQuote, openQuotes: null, pipelineValue: null });
  });

  it("never below zero, and a figure that already failed stays a dash", () => {
    expect(withoutArchivedOpen({ ...everyQuote, openQuotes: 1, pipelineValue: 10 }, { count: 2, value: 25.5 })).toMatchObject({ openQuotes: 0, pipelineValue: 0 });
    expect(withoutArchivedOpen({ ...everyQuote, openQuotes: null, pipelineValue: null }, { count: 2, value: 25.5 })).toMatchObject({ openQuotes: null, pipelineValue: null });
    expect(withoutArchivedOpen({ ...everyQuote, openQuotes: 3, pipelineValue: 0.3 }, { count: 1, value: 0.1 })).toMatchObject({ openQuotes: 2, pipelineValue: 0.2 });
  });
});

describe("RFQs to quote leaves out the RFQs marked as lost, on either side of 132", () => {
  const { rpc } = fixture.people.alpha_admin;
  const has068 = async () => true;
  const missing = { code: "PGRST202", message: "Could not find the function public.dashboard_rfqs_to_quote in the schema cache" };
  // Two still to quote, 101 marked as lost with no quote (more than one batch), and one marked as lost that was quoted later.
  const lost = Array.from({ length: 101 }, (_, i) => ({ id: `lost-${i}`, status: "lost" }));
  const rfqs = [{ id: "new", status: "new" }, { id: "blank", status: null }, ...lost, { id: "quoted-later", status: "lost" }];
  const quotes = [{ id: "q1", rfq_id: "quoted-later", quote_ref: "QUO-1", status: "sent", total_value: 10, created_at: "2026-10-01" }];
  /** As fakeClient, but .eq and .in on the RFQ and quote reads narrow the rows, as the database would. `fails`: the table whose narrowed read fails. */
  const client = (with132: boolean, fails?: string) => {
    const batches: number[] = [];
    const db: TileClient = {
      // 132's own rule: no quote linked and not marked quoted, so the 101 lost ones are in it.
      rpc: async (fn) => (with132 ? { data: fn === "dashboard_rfqs_to_quote" ? { outstanding: 103 } : rpcAnswers(rpc)[fn as "dashboard_open_quotes"], error: null } : { data: null, error: missing }),
      from: (table: string) => {
        let rows: any[] = table === "rfqs" ? rfqs : table === "quotes" ? quotes : [];
        let narrowed = false;
        const chain: any = {
          select: () => chain, order: () => chain, neq: () => chain, or: () => chain, ilike: () => chain,
          eq: (column: string, value: unknown) => { narrowed = true; rows = rows.filter((row) => row[column] === value); return chain; },
          in: (column: string, values: unknown[]) => { narrowed = true; batches.push(values.length); rows = rows.filter((row) => values.includes(row[column])); return chain; },
          range: async (from: number, to: number) => (fails === table && narrowed ? { data: null, error: new Error("boom") } : { data: rows.slice(from, to + 1), error: null }),
        };
        return chain;
      },
    };
    return { db, batches };
  };

  it("132 applied: its count less the lost ones with no quote; one quoted later was never in it, so it is not taken off", async () => {
    const { db, batches } = client(true);
    expect((await loadQuoteTiles(db, dates, has068)).rfqsToQuote).toBe(2);
    expect([...new Set(batches)]).toEqual([100, 2]); // never one long list of ids
  });
  it("132 not applied: the old reads give the same figure", async () => {
    expect((await loadQuoteTiles(client(false).db, dates, has068)).rfqsToQuote).toBe(2);
  });
  it("either read failing: a dash for that figure only, never the count with the lost ones in it", async () => {
    for (const table of ["rfqs", "quotes"]) {
      const tiles = await loadQuoteTiles(client(true, table).db, dates, has068);
      expect(tiles.rfqsToQuote, table).toBeNull();
      expect(tiles.openQuotes, table).toBe(6);
    }
  });
  it("never below zero, and a figure that already failed stays a dash", () => {
    const tiles = quoteTilesFromAggregates(aggregates(rpc));
    expect(withoutLostRfqs(tiles, 0)).toBe(tiles);
    expect(withoutLostRfqs({ ...tiles, rfqsToQuote: 1 }, 2).rfqsToQuote).toBe(0);
    expect(withoutLostRfqs({ ...tiles, rfqsToQuote: null }, 2).rfqsToQuote).toBeNull();
  });
});
