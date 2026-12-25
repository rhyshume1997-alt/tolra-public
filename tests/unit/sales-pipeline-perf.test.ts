/**
 * BOUNDARY (module 3, Quotes / Sales Orders / RFQs performance): verifies tenant isolation, TTL and the read-order guard in
 * lib/quotes/sales-cache.ts, parallelized loads on Quotes, RFQs, and Sales Orders, and DOM row pagination on Quotes.
 * What a person sees on the pages is in sales-list-refresh.test.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearSalesCache,
  readNewest,
  readSalesCache,
  SALES_CACHE_TTL_MS,
  SUPERSEDED,
  writeSalesCache,
} from "@/lib/quotes/sales-cache";

describe("Module 3 tenant-scoped SWR cache (lib/quotes/sales-cache.ts)", () => {
  beforeEach(() => {
    clearSalesCache();
  });

  it("isolates cached snapshots strictly by organization_id and scope", () => {
    writeSalesCache("org-a", "quotes", [{ ref: "QUO-1" }], 1_000);
    writeSalesCache("org-b", "quotes", [{ ref: "QUO-2" }], 1_000);
    writeSalesCache("org-a", "sales_orders", [{ ref: "SO-1" }], 1_000);
    writeSalesCache("org-a", "rfqs", { rfqs: [{ id: "r-1" }] }, 1_000);

    expect(readSalesCache("org-a", "quotes", SALES_CACHE_TTL_MS, 2_000)).toEqual([{ ref: "QUO-1" }]);
    expect(readSalesCache("org-b", "quotes", SALES_CACHE_TTL_MS, 2_000)).toEqual([{ ref: "QUO-2" }]);
    expect(readSalesCache("org-a", "sales_orders", SALES_CACHE_TTL_MS, 2_000)).toEqual([{ ref: "SO-1" }]);
    expect(readSalesCache("org-a", "rfqs", SALES_CACHE_TTL_MS, 2_000)).toEqual({ rfqs: [{ id: "r-1" }] });
    expect(readSalesCache("org-c", "quotes", SALES_CACHE_TTL_MS, 2_000)).toBeNull();
  });

  it("never reads or writes when organization_id is missing and expires past TTL", () => {
    writeSalesCache(null, "quotes", [{ ref: "X" }], 1_000);
    writeSalesCache(undefined, "rfqs", [], 1_000);
    writeSalesCache("", "sales_orders", [], 1_000);
    expect(readSalesCache(null, "quotes", SALES_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readSalesCache(undefined, "rfqs", SALES_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readSalesCache("", "sales_orders", SALES_CACHE_TTL_MS, 1_500)).toBeNull();

    writeSalesCache("org-a", "quotes", [{ ref: "QUO-1" }], 1_000);
    expect(readSalesCache("org-a", "quotes", 60_000, 61_000)).toEqual([{ ref: "QUO-1" }]);
    expect(readSalesCache("org-a", "quotes", 60_000, 61_001)).toBeNull();
  });
});

describe("readNewest and clearSalesCache (lib/quotes/sales-cache.ts)", () => {
  /** A read whose answers are given by hand, one per call. */
  const manualRead = () => {
    const calls: Array<{ answer: (value: string) => void; fail: (error: Error) => void }> = [];
    return { calls, read: () => new Promise<string>((answer, fail) => { calls.push({ answer, fail }); }) };
  };
  const tick = () => new Promise((done) => setTimeout(done, 0));

  it("gives the answer, or throws the failure, of a read nothing overtook", async () => {
    expect(await readNewest("quotes", async () => "rows")).toBe("rows");
    await expect(readNewest("quotes", async () => { throw new Error("offline"); })).rejects.toThrow("offline");
  });

  it("an older read is superseded by a newer one of the same list, whichever finishes first and also when it fails", async () => {
    const { calls, read } = manualRead();
    const oldest = readNewest("quotes", read);
    const failing = readNewest("quotes", read);
    const newest = readNewest("quotes", read);
    calls[0].answer("oldest");
    expect(await oldest).toBe(SUPERSEDED);
    calls[2].answer("newest");
    expect(await newest).toBe("newest");
    calls[1].fail(new Error("offline"));
    expect(await failing).toBe(SUPERSEDED);
  });

  it("reads of different lists don't supersede each other", async () => {
    const { calls, read } = manualRead();
    const quotes = readNewest("quotes", read);
    const orders = readNewest("sales_orders", read);
    calls[1].answer("orders");
    calls[0].answer("quotes");
    expect([await quotes, await orders]).toEqual(["quotes", "orders"]);
  });

  it("a change saved while it runs makes it read again, as often as that happens", async () => {
    const { calls, read } = manualRead();
    const result = readNewest("quotes", read);
    clearSalesCache("org-a");
    calls[0].answer("before the change");
    await tick();
    expect(calls).toHaveLength(2);
    clearSalesCache("org-a");
    calls[1].answer("before the second change");
    await tick();
    expect(calls).toHaveLength(3);
    calls[2].answer("after both");
    expect(await result).toBe("after both");
  });

  it("a page that has closed reads nothing, and doesn't overtake the read of the page that is open", async () => {
    const closed = vi.fn(async () => "for nobody");
    let answer!: (rows: string) => void;
    const open = readNewest("quotes", () => new Promise<string>((resolve) => { answer = resolve; }), { current: true });
    expect(await readNewest("quotes", closed, { current: false })).toBe(SUPERSEDED);
    expect(closed).not.toHaveBeenCalled();
    answer("rows");
    expect(await open).toBe("rows");
  });

  it("clearSalesCache drops all three lists of one company and leaves another's", () => {
    clearSalesCache();
    for (const org of ["org-a", "org-b"]) for (const scope of ["quotes", "sales_orders", "rfqs"] as const) writeSalesCache(org, scope, [org]);
    clearSalesCache("org-a");
    for (const scope of ["quotes", "sales_orders", "rfqs"] as const) {
      expect(readSalesCache("org-a", scope)).toBeNull();
      expect(readSalesCache("org-b", scope)).toEqual(["org-b"]);
    }
    clearSalesCache();
    expect(readSalesCache("org-b", "quotes")).toBeNull();
  });
});

describe("Quotes, RFQs, and Sales Orders wire parallel queries and SWR caching", () => {
  const root = path.resolve(__dirname, "../..");
  const quotesSrc = readFileSync(path.join(root, "app/(dashboard)/quotes/page.tsx"), "utf8");
  const rfqSrc = readFileSync(path.join(root, "app/(dashboard)/rfq/page.tsx"), "utf8");
  const soSrc = readFileSync(path.join(root, "app/(dashboard)/sales-orders/page.tsx"), "utf8");

  it("Quotes runs quotes + declined lines in parallel, caches by orgId, and paginates desktop rows", () => {
    expect(quotesSrc).toContain('readSalesCache<QuoteRow[]>(orgId, "quotes")');
    expect(quotesSrc).toContain('writeSalesCache(orgId, "quotes", markQuotes(rows, found))');
    expect(quotesSrc).toContain("Promise.all([");
    expect(quotesSrc).toContain("<RowsInParts rows={displayedQuotes}>{(part) => part.map((quote) => (");
  });

  it("RFQs runs rfqs, quotes, and inbound_emails in parallel and caches by orgId", () => {
    expect(rfqSrc).toContain('readSalesCache<CachedRfqSnapshot>(orgId, "rfqs")');
    expect(rfqSrc).toContain('writeSalesCache(orgId, "rfqs"');
    expect(rfqSrc).toContain('readNewest("rfqs", () => Promise.all([');
    expect(rfqSrc).toContain("const [{ rows: data, truncated }, quoteRes, { data: inboundRows, error: inboundError }] = read;");
  });

  it("Sales Orders caches by orgId", () => {
    expect(soSrc).toContain('readSalesCache<SalesOrder[]>(orgId, "sales_orders")');
    expect(soSrc).toContain('writeSalesCache(orgId, "sales_orders", next)');
  });
});
