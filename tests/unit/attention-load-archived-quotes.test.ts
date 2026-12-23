/**
 * BOUNDARY (module 7, Dashboard): the two quote rules of "Needs attention" leave out quotes archived by hand, and "View all" on the
 * Quotes page (lib/list-filter) lists the same quotes. Input: made-up rows behind a stand-in Supabase client. Output: pass / fail only.
 * Must not change: a failed archive read is "couldn't load" for those sections, never a count; the other sections are not touched by it.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";

import { type AttentionSection } from "@/lib/attention-items";
import { loadAttention, withoutArchivedQuotes } from "@/lib/attention-load";
import { toDateInput } from "@/lib/dates";
import { quoteMatchesFilter } from "@/lib/list-filter";
import { attentionSummary, leaksFrom } from "@/lib/overview";
import { storedQuoteStatus } from "@/lib/quote-status";

// Noon UTC, whole days from today's London date, so "N days ago" is exact at any hour (as in tests/e2e/attention.spec.ts).
const TODAY = toDateInput(new Date());
const at = (days: number) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + days * 86_400_000).toISOString();
const date = (days: number) => at(days).slice(0, 10);

const quotes = [
  { id: "silent-1", quote_ref: "Q-1", customer: "Example Ltd", status: "sent", valid_until: null, sent_at: at(-300) },
  { id: "silent-2", quote_ref: "Q-2", customer: "Example Ltd", status: "sent", valid_until: date(30), sent_at: at(-20) },
  { id: "silent-3", quote_ref: "Q-3", customer: "Example Ltd", status: "sent", valid_until: null, sent_at: at(-200) },
  { id: "silent-old", quote_ref: "Q-4", customer: "Example Ltd", status: "sent", valid_until: null, sent_at: at(-900) }, // over the 365-day cutoff
  { id: "recent", quote_ref: "Q-5", customer: "Example Ltd", status: "sent", valid_until: null, sent_at: at(-3) },
  { id: "expired-1", quote_ref: "Q-6", customer: "Example Ltd", status: "sent", valid_until: date(-5), sent_at: at(-40) },
  { id: "expired-2", quote_ref: "Q-7", customer: "Example Ltd", status: "draft", valid_until: date(-90), sent_at: null },
  { id: "expired-old", quote_ref: "Q-8", customer: "Example Ltd", status: "sent", valid_until: date(-800), sent_at: at(-830) }, // over the cutoff
];
const ARCHIVE = [
  { record_table: "quotes", record_id: "silent-1", state: "archived" },
  { record_table: "quotes", record_id: "expired-2", state: "archived" },
  { record_table: "quotes", record_id: "silent-3", state: "active" }, // kept out of the archive by hand: still counted
  { record_table: "invoices", record_id: "silent-2", state: "archived" }, // another record's archive choice
];
const lateJob = { id: "j1", job_no: "J-1", customer: "Example Ltd", date_required: date(-2), finished_at: null };

/** Stand-in client: applies .eq() to the archive table (so the read's own table and state filters are tested) and can fail one table. */
function fakeDb(tables: Record<string, Record<string, unknown>[]>, fails: { table: string; recordTable?: string } | null = null) {
  const reads: string[] = [];
  const db = {
    rpc: async () => ({ data: [], error: null }),
    from(table: string) {
      let rows = tables[table] ?? [];
      const eqs: Record<string, unknown> = {};
      let offset = 0;
      const builder: any = new Proxy({}, {
        get: (_t, prop) => {
          if (prop === "then") {
            reads.push(table === "record_archive_state" ? `${table}:${eqs.record_table}` : table);
            const failed = fails?.table === table && (!fails.recordTable || fails.recordTable === eqs.record_table);
            return (resolve: (v: unknown) => void) => resolve(failed ? { data: null, error: new Error("boom") } : { data: offset === 0 ? rows : [], error: null });
          }
          if (prop === "range") return (from: number) => { offset = from; return builder; };
          if (prop === "eq") return (column: string, value: unknown) => {
            eqs[column] = value;
            if (table === "record_archive_state") rows = rows.filter((row) => row[column] === value);
            return builder;
          };
          return () => builder;
        },
      });
      return builder;
    },
  };
  return { db: db as any, reads };
}
const tables = { quotes, record_archive_state: ARCHIVE, jobs: [lateJob] };
const section = (sections: AttentionSection[], id: string) => sections.find((s) => s.id === id)!;

describe("withoutArchivedQuotes", () => {
  it("drops the archived ones, sent or draft, and keeps the rest", () => {
    expect(withoutArchivedQuotes(quotes, new Set(["silent-1", "expired-2"])).map((row) => row.id)).toEqual(["silent-2", "silent-3", "silent-old", "recent", "expired-1", "expired-old"]);
  });
});

describe("the dashboard's quote rules leave out quotes archived by hand", () => {
  for (const role of ["admin", "office"] as const) {
    it(`${role}: counts without the archived ones; "active" and another record type's archive change nothing`, async () => {
      const sections = await loadAttention(fakeDb(tables).db, role);
      expect(section(sections, "quotes-no-decision")).toMatchObject({ count: 2, failed: false });
      expect(section(sections, "quotes-no-decision").items.map((item) => item.key)).toEqual(["qs-silent-3", "qs-silent-2"]);
      expect(section(sections, "quotes-expired")).toMatchObject({ count: 1, failed: false });
      expect(section(sections, "quotes-expired").items.map((item) => item.key)).toEqual(["qx-expired-1"]);
    });

    it(`${role}: a failed archive read is "couldn't load" for both quote rules, and only for them`, async () => {
      const sections = await loadAttention(fakeDb(tables, { table: "record_archive_state", recordTable: "quotes" }).db, role);
      for (const id of ["quotes-no-decision", "quotes-expired"]) expect(section(sections, id), id).toMatchObject({ failed: true, count: 0, items: [] });
      expect(sections.filter((s) => s.failed).map((s) => s.id).sort()).toEqual(["quotes-expired", "quotes-no-decision"]);
      expect(section(sections, "jobs-late").count).toBe(1);
      // On the Overview: the leak and the Today figure are dashes, not 0.
      const leak = leaksFrom(sections, { rfqsToQuote: 0, overdueOwed: 0, money: String }).find((l) => l.id === "quotes-no-decision")!;
      expect(leak).toMatchObject({ count: null, failed: true });
      expect(attentionSummary(sections, { count: 0, failed: false }).total).toBeNull();
    });
  }

  it("a failed quotes read still fails the quote rules", async () => {
    const sections = await loadAttention(fakeDb(tables, { table: "quotes" }).db, "office");
    expect(section(sections, "quotes-no-decision").failed).toBe(true);
    expect(section(sections, "quotes-expired").failed).toBe(true);
  });

  it("with nothing archived the counts are as before", async () => {
    const sections = await loadAttention(fakeDb({ ...tables, record_archive_state: [] }).db, "office");
    expect(section(sections, "quotes-no-decision").count).toBe(3);
    expect(section(sections, "quotes-expired").count).toBe(2);
  });

  it("workshop and viewer read neither the quotes nor their archive list", async () => {
    for (const role of ["workshop", "viewer"] as const) {
      const { db, reads } = fakeDb(tables);
      await loadAttention(db, role);
      expect(reads.filter((read) => read.startsWith("quotes") || read.startsWith("record_archive_state")), role).toEqual([]);
    }
  });
});

describe('"View all" lists the quotes the dashboard counted', () => {
  const archivedByHand = new Set(ARCHIVE.filter((row) => row.record_table === "quotes" && row.state === "archived").map((row) => row.record_id));
  const listed = (filter: string) => quotes
    .filter((q) => quoteMatchesFilter(filter, { rawStatus: storedQuoteStatus(q.status), validUntil: q.valid_until ?? "", sentAt: q.sent_at ?? undefined }, TODAY, archivedByHand.has(q.id)))
    .map((q) => q.id).sort();

  it("the same quotes for both rules: none archived by hand, none past the 365-day cutoff", async () => {
    const sections = await loadAttention(fakeDb(tables).db, "office");
    for (const [rule, filter] of [["quotes-no-decision", "no-decision"], ["quotes-expired", "expired"]]) {
      const sec = section(sections, rule);
      expect(sec.href).toBe(`/quotes?filter=${filter}`);
      expect(sec.count, "every counted quote is in items (under the top 5)").toBe(sec.items.length);
      expect(listed(filter), rule).toEqual(sec.items.map((item) => item.key.replace(/^q[sx]-/, "")).sort());
    }
  });
});
