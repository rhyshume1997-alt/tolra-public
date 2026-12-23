/**
 * BOUNDARY (module 4, Invoices performance): verifies tenant isolation and TTL in lib/invoices/invoice-cache.ts,
 * pagination bar rendering in components/invoices/invoice-pagination.tsx, and parallel SWR + DOM pagination wiring in invoices/page.tsx.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";

import { InvoicePaginationBar } from "@/components/invoices/invoice-pagination";
import {
  clearInvoiceListCache,
  INVOICE_CACHE_TTL_MS,
  INVOICE_PAGE_SIZE,
  readInvoiceListCache,
  writeInvoiceListCache,
} from "@/lib/invoices/invoice-cache";

describe("invoice list tenant-scoped SWR cache (Module 4)", () => {
  beforeEach(() => {
    clearInvoiceListCache();
  });

  it("isolates cached invoice snapshots strictly by organization_id", () => {
    const snapA = { rows: [], autoDrafted: new Map([["inv-1", "DN-1"]]), draftJobs: new Map() };
    const snapB = { rows: [], autoDrafted: new Map([["inv-2", "DN-2"]]), draftJobs: new Map() };
    writeInvoiceListCache("org-a", snapA, 1_000);
    writeInvoiceListCache("org-b", snapB, 1_000);

    expect(readInvoiceListCache("org-a", INVOICE_CACHE_TTL_MS, 2_000)).toBe(snapA);
    expect(readInvoiceListCache("org-b", INVOICE_CACHE_TTL_MS, 2_000)).toBe(snapB);
    expect(readInvoiceListCache("org-c", INVOICE_CACHE_TTL_MS, 2_000)).toBeNull();
  });

  it("never reads or writes when organization_id is missing and expires past TTL", () => {
    const snap = { rows: [], autoDrafted: new Map(), draftJobs: new Map() };
    writeInvoiceListCache(null, snap, 1_000);
    writeInvoiceListCache(undefined, snap, 1_000);
    writeInvoiceListCache("", snap, 1_000);
    expect(readInvoiceListCache(null, INVOICE_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readInvoiceListCache(undefined, INVOICE_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readInvoiceListCache("", INVOICE_CACHE_TTL_MS, 1_500)).toBeNull();

    writeInvoiceListCache("org-a", snap, 1_000);
    expect(readInvoiceListCache("org-a", 60_000, 61_000)).toBe(snap);
    expect(readInvoiceListCache("org-a", 60_000, 61_001)).toBeNull();
  });
});

describe("InvoicePaginationBar", () => {
  it("renders nothing when all invoices are shown and renders Show more / Show all when truncated", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(InvoicePaginationBar, {
        shownCount: 50,
        totalCount: 50,
        pageSize: INVOICE_PAGE_SIZE,
        onShowMore: () => undefined,
        onShowAll: () => undefined,
      }),
    );
    expect(emptyHtml).toBe("");

    const pagedHtml = renderToStaticMarkup(
      createElement(InvoicePaginationBar, {
        shownCount: INVOICE_PAGE_SIZE,
        totalCount: INVOICE_PAGE_SIZE + 42,
        pageSize: INVOICE_PAGE_SIZE,
        onShowMore: () => undefined,
        onShowAll: () => undefined,
      }),
    );
    expect(pagedHtml).toContain('data-testid="invoices-pagination"');
    expect(pagedHtml).toContain(`Showing ${INVOICE_PAGE_SIZE} of ${INVOICE_PAGE_SIZE + 42} invoices`);
    expect(pagedHtml).toContain("Show 42 more");
    expect(pagedHtml).toContain("Show all");
  });
});

describe("Invoices page wires SWR cache, parallel queue-events fetch, and DOM row pagination", () => {
  const src = readFileSync(path.resolve(__dirname, "../../app/(dashboard)/invoices/page.tsx"), "utf8");

  it("reads and writes tenant-scoped cache, fetches invoice_queue_events in parallel, and slices rendered rows", () => {
    expect(src).toContain("readInvoiceListCache(orgId)");
    expect(src).toContain("writeInvoiceListCache(orgId,");
    expect(src).toContain("Promise.all([");
    expect(src).toContain("displayedInvoices.map((invoice)");
    expect(src).toContain("<InvoicePaginationBar");
  });
});
