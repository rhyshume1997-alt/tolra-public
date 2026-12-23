/**
 * BOUNDARY (module 7, shared loader performance): verifies parallel wave paging in lib/fetch-all.ts,
 * tenant-scoped archive caching in lib/archive.ts, and scoped customer lookup in components/chase/chase-pause.tsx.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { clearArchiveCache, readArchiveCache, writeArchiveCache } from "@/lib/archive";
import { fetchAll } from "@/lib/fetch-all";

describe("fetchAll parallel wave paging", () => {
  it("fetches large tables in parallel waves after page 1 fills pageSize", async () => {
    const total = 6_250;
    const all = Array.from({ length: total }, (_, i) => ({ id: `inv-${i}` }));
    let inFlight = 0;
    let peakInFlight = 0;

    const { rows, truncated } = await fetchAll(async (from, to) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return { data: all.slice(from, to + 1), error: null };
    });

    expect(rows).toHaveLength(total);
    expect(truncated).toBe(false);
    expect(peakInFlight).toBe(4);
  });

  it("handles exact multiples of pageSize without dropping or duplicating rows", async () => {
    const all = Array.from({ length: 5_000 }, (_, i) => ({ id: `r-${i}` }));
    const { rows, truncated } = await fetchAll(async (from, to) => ({
      data: all.slice(from, to + 1),
      error: null,
    }));
    expect(rows).toHaveLength(5_000);
    expect(truncated).toBe(false);
    expect(new Set(rows.map((r) => r.id)).size).toBe(5_000);
  });
});

/** A table read by overlapping requests: `insertAt` says before which numbered read a new record lands at the top of the list. */
async function loadWhileInserting(total: number, insertAt: number[], order: (wave: number[]) => number[]) {
  const all = Array.from({ length: total }, (_, i) => ({ id: `r-${i}` }));
  let reads = 0;
  let waiting: { from: number; to: number; done: (rows: { id: string }[]) => void }[] = [];
  const { rows, truncated } = await fetchAll((from, to) => new Promise<{ data: { id: string }[]; error: null }>((resolve) => {
    waiting.push({ from, to, done: (data) => resolve({ data, error: null }) });
    if (waiting.length > 1) return;
    setTimeout(() => {
      const wave = waiting;
      waiting = [];
      for (const index of order(wave.map((_, i) => i))) {
        reads += 1;
        if (insertAt.includes(reads)) all.unshift({ id: `new-${reads}` });
        const { from: start, to: end, done } = wave[index];
        done(all.slice(start, end + 1));
      }
    }, 0);
  }));
  return { ids: rows.map((row) => row.id), truncated };
}

describe("fetchAll while records are being added (tests/db/volume.test.ts, without a database)", () => {
  const orders: [string, (wave: number[]) => number[]][] = [
    ["first to last", (wave) => wave],
    ["last to first", (wave) => [...wave].reverse()],
    ["middle first", (wave) => [...wave].sort((a, b) => ((a + 2) % 4) - ((b + 2) % 4))],
  ];
  it.each(orders)("keeps every existing row, once, wherever the new record lands (pages answered %s)", async (_name, order) => {
    for (const total of [1_001, 2_300, 5_000, 6_250]) {
      for (let at = 1; at <= 9; at += 1) {
        for (const insertAt of [[at], [at, at + 1], [at, at + 3]]) {
          const { ids, truncated } = await loadWhileInserting(total, insertAt, order);
          const got = new Set(ids);
          expect(got.size).toBe(ids.length);
          expect(truncated).toBe(false);
          const missing = Array.from({ length: total }, (_, i) => `r-${i}`).filter((id) => !got.has(id));
          expect(missing, `total ${total}, new record before read ${insertAt.join(" and ")}`).toEqual([]);
        }
      }
    }
  });
});

describe("archive cache tenant isolation (lib/archive.ts)", () => {
  beforeEach(() => {
    clearArchiveCache();
  });

  it("isolates cached archive state by organization_id and table, expiring past TTL", () => {
    writeArchiveCache("org-a", "invoices", 18, new Map([["inv-1", "archived"]]), 1_000);
    writeArchiveCache("org-b", "invoices", 6, new Map([["inv-2", "active"]]), 1_000);

    expect(readArchiveCache("org-a", "invoices", 2_000)?.months).toBe(18);
    expect(readArchiveCache("org-a", "invoices", 2_000)?.manual.get("inv-1")).toBe("archived");
    expect(readArchiveCache("org-b", "invoices", 2_000)?.months).toBe(6);
    expect(readArchiveCache("org-a", "quotes", 2_000)).toBeNull();
    expect(readArchiveCache(null, "invoices", 2_000)).toBeNull();
    expect(readArchiveCache("org-a", "invoices", 62_000)).toBeNull();
  });
});

describe("useChasePauses avoids unconditional full customers table scans", () => {
  const src = readFileSync(path.resolve(__dirname, "../../components/chase/chase-pause.tsx"), "utf8");

  it("only queries customers with .in('id', customerIds) when active customer pauses exist", () => {
    expect(src).toContain('if (customerIds.length)');
    expect(src).toContain('.select("id, name").in("id", customerIds)');
  });
});
