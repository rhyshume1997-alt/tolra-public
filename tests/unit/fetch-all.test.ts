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

  it("the last page of a list doesn't wait for the empty ones asked for with it, nor fail with them; a failed page before the end still does", async () => {
    const read = (n: number, stuck: (from: number) => "never" | "fails" | null) => fetchAll(async (from, to) => {
      const how = stuck(from);
      if (how === "never") await new Promise(() => {});
      if (how === "fails") throw new Error("lost");
      return { data: table(n).slice(from, to + 1), error: null };
    });
    expect((await read(1_438, (from) => (from > 1_438 ? "never" : null))).rows).toHaveLength(1_438);
    expect((await read(1_438, (from) => (from > 1_438 ? "fails" : null))).rows).toHaveLength(1_438);
    await expect(read(3_500, (from) => (from === 1_999 ? "fails" : null))).rejects.toThrow("lost");
  });

  it("in a new tab a list that is complete with page 1 says so itself; a server that cuts it shorter is still read to the end", async () => {
    vi.resetModules();
    const { countIfUnsure, fetchAll: fresh } = await import("@/lib/fetch-all");
    const read = async (n: number, cap = 1_000) => {
      const calls: Array<[number, boolean]> = [];
      const { rows } = await fresh(async (from, to) => {
        const counted = countIfUnsure(from)?.count === "exact";
        calls.push([from, counted]);
        return { data: table(n).slice(from, Math.min(to + 1, from + cap)), error: null, count: counted ? n : null };
      });
      return { rows: rows.length, calls };
    };
    expect(await read(700)).toEqual({ rows: 700, calls: [[0, true]] });
    expect(await read(700, 400)).toEqual({ rows: 700, calls: [[0, true], [400, false], [700, false]] });
    expect((await read(1_438)).rows).toBe(1_438);
    expect(await read(700)).toEqual({ rows: 700, calls: [[0, false]] }); // a full page has been seen: nothing to count any more
  });

  it("a shorter first page is handed over sooner; every row still comes, whatever the server's cap, and a short list is asked for once", async () => {
    vi.resetModules();
    const { fetchAll: fresh } = await import("@/lib/fetch-all");
    for (const cap of [50, 100, 250, 400, 1_000]) {
      for (const n of [0, 37, 100, 101, 350, 500, 1_000, 1_438, 2_345]) {
        const asked: Array<[number, number]> = [];
        const firsts: number[] = [];
        const { rows, truncated } = await fresh(async (from, to) => { asked.push([from, to]); return { data: table(n).slice(from, Math.min(to + 1, from + cap)), error: null }; }, { firstPage: 100, onFirst: (part) => { firsts.push(part.length); } });
        expect([cap, n, rows.map((row) => row.id), truncated]).toEqual([cap, n, table(n).map((row) => row.id), false]);
        expect(asked[0]).toEqual([0, 99]);
        if (n === 37) expect([asked.length, firsts]).toEqual([1, []]);
        if (n >= 1_000 && cap === 1_000) expect([firsts, asked[1]]).toEqual([[100], [100, 1_099]]);
      }
    }
  });

  it("a read that stops at its first full answer still shows how much the server answers, so a later short list isn't asked for twice", async () => {
    vi.resetModules();
    const { fetchAll: fresh } = await import("@/lib/fetch-all");
    let calls = 0;
    const read = (n: number, maxRows?: number) => fresh(async (from, to) => { calls += 1; return { data: table(n).slice(from, to + 1), error: null }; }, { maxRows });
    expect((await read(2_000, 1_000)).truncated).toBe(true);
    calls = 0;
    expect((await read(700)).rows).toHaveLength(700);
    expect(calls).toBe(1);
  });

  it("hands over page 1 once when more may follow, and never for a list that is complete with it", async () => {
    const firsts: number[] = [];
    const read = (n: number) => fetchAll(async (from, to) => ({ data: table(n).slice(from, to + 1), error: null }), { onFirst: (rows) => { firsts.push(rows.length); } });
    await read(700);
    expect(firsts).toEqual([]);
    expect((await read(2_500)).rows).toHaveLength(2_500);
    expect(firsts).toEqual([1_000]);
  });

  it("asks for the expected pages together with page 1; a wrong guess never costs a row", async () => {
    const read = async (n: number, expected: number, change?: (all: { id: string }[]) => void) => {
      const all = table(n);
      const waves: number[][] = [[]];
      const { rows, truncated } = await fetchAll(async (from, to) => {
        waves.at(-1)!.push(from);
        const data = all.slice(from, to + 1);
        if (from === 0) change?.(all);
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (waves.at(-1)!.length) waves.push([]);
        return { data, error: null };
      }, { expect: expected });
      expect(truncated).toBe(false);
      expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
      return { ids: rows.map((row) => row.id), waves: waves.filter((wave) => wave.length) };
    };
    const ids = (n: number) => table(n).map((row) => row.id);
    const right = await read(1_500, 1_500);
    expect([right.ids, right.waves]).toEqual([ids(1_500), [[0, 999]]]);
    expect((await read(1_500, 0)).waves[0]).toEqual([0]);
    // Fewer rows than before, more rows than before, and a row added between the two answers.
    expect((await read(400, 1_500)).ids).toEqual(ids(400));
    expect((await read(4_600, 1_500)).ids).toEqual(ids(4_600));
    // Page 2 answered first, then three rows added, then page 1 answered: the two don't meet, so the rows between them are read again.
    const all = table(2_600);
    const { rows } = await fetchAll(async (from, to) => {
      if (from > 0) return { data: all.slice(from, to + 1), error: null };
      await new Promise((resolve) => setTimeout(resolve, 1));
      all.unshift({ id: "new-1" }, { id: "new-2" }, { id: "new-3" });
      return { data: all.slice(from, to + 1), error: null };
    }, { expect: 2_600 });
    expect(rows.map((row) => row.id)).toEqual(expect.arrayContaining(ids(2_600)));
    expect((await read(2_600, 2_600, (all) => { all.unshift({ id: "new" }); })).ids).toEqual(expect.arrayContaining(ids(2_600)));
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
