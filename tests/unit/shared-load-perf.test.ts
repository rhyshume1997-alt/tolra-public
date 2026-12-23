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
