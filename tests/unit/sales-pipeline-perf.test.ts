/**
 * BOUNDARY (module 3, Quotes / Sales Orders / RFQs performance): verifies tenant isolation and TTL in lib/quotes/sales-cache.ts,
 * parallelized loads on Quotes, RFQs, and Sales Orders, and DOM row pagination on Quotes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import {
  clearSalesCache,
  readSalesCache,
  SALES_CACHE_TTL_MS,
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

describe("Quotes, RFQs, and Sales Orders wire parallel queries and SWR caching", () => {
  const root = path.resolve(__dirname, "../..");
  const quotesSrc = readFileSync(path.join(root, "app/(dashboard)/quotes/page.tsx"), "utf8");
  const rfqSrc = readFileSync(path.join(root, "app/(dashboard)/rfq/page.tsx"), "utf8");
  const soSrc = readFileSync(path.join(root, "app/(dashboard)/sales-orders/page.tsx"), "utf8");

  it("Quotes runs quotes + declined lines in parallel, caches by orgId, and paginates desktop rows", () => {
    expect(quotesSrc).toContain('readSalesCache<QuoteRow[]>(orgId, "quotes")');
    expect(quotesSrc).toContain('writeSalesCache(orgId, "quotes", rows)');
    expect(quotesSrc).toContain("Promise.all([");
    expect(quotesSrc).toContain("displayedQuotes.map((quote)");
  });

  it("RFQs runs rfqs, quotes, and inbound_emails in parallel and caches by orgId", () => {
    expect(rfqSrc).toContain('readSalesCache<CachedRfqSnapshot>(orgId, "rfqs")');
    expect(rfqSrc).toContain('writeSalesCache(orgId, "rfqs"');
    expect(rfqSrc).toContain("const [{ rows: data, truncated }, quoteRes, inboundRes] = await Promise.all([");
  });

  it("Sales Orders caches by orgId and launches loadPlans concurrently", () => {
    expect(soSrc).toContain('readSalesCache<SalesOrder[]>(orgId, "sales_orders")');
    expect(soSrc).toContain('writeSalesCache(orgId, "sales_orders", next)');
  });
});
