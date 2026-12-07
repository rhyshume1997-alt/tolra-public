/**
 * The p197 probe (databaseHas197): "does quote_line_items have setup_hours / cycle_hours?". It must FAIL TRUE like databaseHas068: a failed or
 * timed-out probe that answered false would leave the costing hours out of a draft's re-save (freshDraft) and replace_draft_quote would store NULL
 * over them. A really missing column answers false and is asked again next time (p197 can be applied while a tab is open); a real answer true is remembered; an inconclusive one is asked again.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const probe = vi.hoisted(() => ({ next: { error: null } as { error: { code?: string; message?: string } | null } | Error, asked: 0 }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        limit: () => {
          probe.asked += 1;
          return probe.next instanceof Error ? Promise.reject(probe.next) : Promise.resolve(probe.next);
        },
      }),
    }),
  },
}));

import { lineHoursSaver } from "@/lib/costing/quote-line-hours";
import { databaseHas197, forgetDatabaseHas197IfMissing, resetDatabaseFeatureCache } from "@/lib/db-features";

describe("databaseHas197 fails true", () => {
  beforeEach(() => { resetDatabaseFeatureCache(); probe.asked = 0; });

  it("a network failure or timeout (no database code) answers true, and is asked again next time", async () => {
    probe.next = { error: { message: "Failed to fetch" } };
    expect(await databaseHas197()).toBe(true);
    probe.next = new Error("timeout");
    expect(await databaseHas197()).toBe(true);
    expect(probe.asked).toBe(2);
  });
  it("a server error (5xx-style, code not about a missing column) answers true", async () => {
    probe.next = { error: { code: "57014", message: "canceling statement due to statement timeout" } };
    expect(await databaseHas197()).toBe(true);
  });
  it("a really missing column answers false, and is asked again (p197 may be applied while the tab is open)", async () => {
    probe.next = { error: { code: "42703", message: "column quote_line_items.setup_hours does not exist" } };
    expect(await databaseHas197()).toBe(false);
    expect(await databaseHas197()).toBe(false);
    expect(probe.asked).toBe(2);
  });
  it("false and then, after p197 is applied, true: the next save of the same open tab includes the hours", async () => {
    const rows = [{ setupHours: 1, cycleHours: 0.2 }];
    probe.next = { error: { code: "42703", message: "column quote_line_items.setup_hours does not exist" } };
    expect((await lineHoursSaver(rows))(rows[0])).toEqual({});
    probe.next = { error: null }; // p197 applied meanwhile
    expect((await lineHoursSaver(rows))(rows[0])).toEqual({ setup_hours: 1, cycle_hours: 0.2 });
    probe.next = { error: { code: "42703", message: "x" } }; // a later answer is no longer consulted: yes is remembered
    expect(await databaseHas197()).toBe(true);
    expect(probe.asked).toBe(2);
  });
  it("a remembered yes is forgotten when a save or read finds the column missing (p197 rolled back), and only then", async () => {
    probe.next = { error: null };
    expect(await databaseHas197()).toBe(true);
    forgetDatabaseHas197IfMissing(new Error("Failed to fetch"));
    forgetDatabaseHas197IfMissing({ code: "23514", message: "check violation" });
    forgetDatabaseHas197IfMissing(null);
    expect(await databaseHas197()).toBe(true);
    expect(probe.asked).toBe(1);
    for (const gone of [{ code: "42703", message: "column does not exist" }, { code: "PGRST204", message: "Could not find the 'setup_hours' column of 'quote_line_items' in the schema cache" }]) {
      forgetDatabaseHas197IfMissing(gone);
      probe.next = { error: { code: "42703", message: "missing" } };
      expect(await databaseHas197()).toBe(false);
      probe.next = { error: null };
      expect(await databaseHas197()).toBe(true);
    }
  });
  it("concurrent callers share one read while the answer is no", async () => {
    probe.next = { error: { code: "42703", message: "missing" } };
    expect(await Promise.all([databaseHas197(), databaseHas197(), databaseHas197()])).toEqual([false, false, false]);
    expect(probe.asked).toBe(1);
  });
  it("a present column answers true and is remembered", async () => {
    probe.next = { error: null };
    expect(await databaseHas197()).toBe(true);
    expect(await databaseHas197()).toBe(true);
    expect(probe.asked).toBe(1);
  });
});

describe("the readers forget a remembered yes before they throw", () => {
  const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");
  it("fetchQuoteItems and freshDraft on the quotes page, and the preview loader's loadQuoteLines", () => {
    const page = read("app/(dashboard)/quotes/page.tsx");
    expect(page.match(/if \(error\) throw forget197\(error\);/g)?.length).toBe(2);
    expect(read("lib/quote-list-load.ts")).toContain("if (error) throw forget197(error);");
  });
  it("returns the error it was given", () => {
    const err = { code: "42703", message: "x" };
    expect(forgetDatabaseHas197IfMissing(err)).toBe(err);
  });
});
