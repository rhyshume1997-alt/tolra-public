import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { fetchAll, SURE_ROWS } from "@/lib/fetch-all";

const table = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}` }));

describe("fetchAll (audit D10)", () => {
  it("pages past the server cap, even when the cap is smaller than the page size", async () => {
    const all = table(2_345);
    const calls: [number, number][] = [];
    const { rows, truncated } = await fetchAll(async (from, to) => {
      calls.push([from, to]);
      return { data: all.slice(from, Math.min(to + 1, from + 400)), error: null }; // server caps at 400
    });
    expect(rows).toHaveLength(2_345);
    expect(truncated).toBe(false);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2_345);
    expect(calls.at(-1)?.[0]).toBe(2_345);
  });

  it("drops duplicates caused by rows shifting between pages", async () => {
    const all = table(1_500);
    let pages = 0;
    const { rows } = await fetchAll(async (from, to) => {
      pages += 1;
      if (pages === 2) all.unshift({ id: "new" }); // inserted at the top while paging
      return { data: all.slice(from, to + 1), error: null };
    });
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(table(1_500).map((r) => r.id)));
  });

  it("reports when the upper bound is reached and surfaces errors", async () => {
    const { rows, truncated } = await fetchAll(async (from, to) => ({ data: table(50_000).slice(from, to + 1), error: null }), { maxRows: 2_500 });
    expect([rows.length, truncated]).toEqual([2_500, true]);
    await expect(fetchAll(async () => ({ data: null, error: new Error("boom") }))).rejects.toThrow("boom");
  });

  it("asks once for a short list, and once per page for a long one (no empty request at the end)", async () => {
    const count = async (n: number) => {
      const all = table(n);
      const calls: number[] = [];
      const { rows, truncated } = await fetchAll(async (from, to) => { calls.push(from); return { data: all.slice(from, to + 1), error: null }; });
      expect([rows.length, truncated]).toEqual([n, false]);
      return calls;
    };
    expect(await count(40)).toEqual([0]);
    expect(await count(1_500)).toEqual([0, 1000, 1999, 2998, 3997]);
    // A full page has been answered, so the server is known to give 1,000: 700 rows are all there is.
    expect(await count(700)).toEqual([0]);
  });

  it("a small server's round cap is never mistaken for a short list, and a careful read always asks to the end", async () => {
    vi.resetModules(); // a new tab: nothing has been learned about the server yet
    const { fetchAll } = await import("@/lib/fetch-all");
    const capped = (cap: number, n: number, calls: number[] = []) => async (from: number, to: number) => { calls.push(from); return { data: table(n).slice(from, Math.min(to + 1, from + cap)), error: null }; };
    for (const cap of [50, 100, 250]) expect((await fetchAll(capped(cap, 620))).rows).toHaveLength(620);
    const calls: number[] = [];
    expect((await fetchAll(capped(37, 90, calls), { untilEmpty: true })).rows).toHaveLength(90);
    expect(calls).toEqual([0, 37, 74, 90]);
  });

  it("a server that cuts at 400 rows is never mistaken for a short list", async () => {
    const { rows } = await fetchAll(async (from, to) => ({ data: table(900).slice(from, Math.min(to + 1, from + 400)), error: null }), { pageSize: 400 });
    expect(rows).toHaveLength(900);
    expect(Number(/max_rows = (\d+)/.exec(readFileSync(path.resolve(__dirname, "../../supabase/config.toml"), "utf8"))?.[1])).toBeGreaterThan(SURE_ROWS);
  });
});
