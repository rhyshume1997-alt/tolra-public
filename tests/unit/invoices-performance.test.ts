/**
 * BOUNDARY (module 4, Invoices / Delivery Notes / Purchase Orders performance): verifies tenant isolation and TTL in lib/invoices/invoice-cache.ts,
 * lightweight invoice column projection (omitting heavy JSONB snapshots) with fallback, lazy snapshot loader, pagination bar, and page wiring.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InvoicePaginationBar } from "@/components/invoices/invoice-pagination";
import {
  clearInvoiceListCache,
  fetchInvoiceListRows,
  fetchInvoiceSnapshots,
  INVOICE_CACHE_TTL_MS,
  INVOICE_LIST_COLUMNS,
  INVOICE_PAGE_SIZE,
  readInvoiceListCache,
  readModule4Cache,
  writeInvoiceListCache,
  writeModule4Cache,
} from "@/lib/invoices/invoice-cache";

describe("invoice & Module 4 tenant-scoped SWR cache", () => {
  beforeEach(() => {
    clearInvoiceListCache();
  });

  it("isolates cached snapshots strictly by organization_id and scope", () => {
    const snapA = { rows: [], autoDrafted: new Map([["inv-1", "DN-1"]]), draftJobs: new Map() };
    const snapB = { rows: [], autoDrafted: new Map([["inv-2", "DN-2"]]), draftJobs: new Map() };
    writeInvoiceListCache("org-a", snapA, 1_000);
    writeInvoiceListCache("org-b", snapB, 1_000);
    writeModule4Cache("org-a", "delivery_notes", [{ id: "dn-1" }], 1_000);

    expect(readInvoiceListCache("org-a", INVOICE_CACHE_TTL_MS, 2_000)).toBe(snapA);
    expect(readInvoiceListCache("org-b", INVOICE_CACHE_TTL_MS, 2_000)).toBe(snapB);
    expect(readModule4Cache("org-a", "delivery_notes", INVOICE_CACHE_TTL_MS, 2_000)).toEqual([{ id: "dn-1" }]);
    expect(readModule4Cache("org-b", "delivery_notes", INVOICE_CACHE_TTL_MS, 2_000)).toBeNull();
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

describe("lightweight invoice list projection and lazy snapshots", () => {
  beforeEach(() => {
    clearInvoiceListCache();
  });

  it("omits heavy issuer_snapshot and customer_snapshot columns from INVOICE_LIST_COLUMNS", () => {
    expect(INVOICE_LIST_COLUMNS).not.toContain("issuer_snapshot");
    expect(INVOICE_LIST_COLUMNS).not.toContain("customer_snapshot");
    expect(INVOICE_LIST_COLUMNS).toContain("invoice_ref");
    expect(INVOICE_LIST_COLUMNS).toContain("payment_unverified");
  });

  it("falls back to select('*') only when an older database lacks a projected column", async () => {
    const selects: string[] = [];
    const client = {
      from: () => ({
        select: (cols: string) => {
          selects.push(cols);
          return {
            order: () => ({
              order: () => ({
                range: (from: number) => {
                  if (cols !== "*") return Promise.resolve({ data: null, error: { code: "42703", message: "column payment_claimed_at does not exist" } });
                  return Promise.resolve({ data: from === 0 ? [{ id: "inv-1", total: 100 }] : [], error: null });
                },
              }),
            }),
          };
        },
      }),
    };
    const { rows } = await fetchInvoiceListRows(client);
    expect(rows).toEqual([{ id: "inv-1", total: 100 }]);
    expect(selects[0]).toBe(INVOICE_LIST_COLUMNS);
    expect(selects).toContain("*");
  });

  it("memoises single-invoice snapshots by invoice id", async () => {
    const maybeSingle = vi.fn(async () => ({
      data: { issuer_snapshot: { name: "JNR" }, customer_snapshot: { name: "Acme" } },
      error: null,
    }));
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle }),
        }),
      }),
    };
    const first = await fetchInvoiceSnapshots(client, "inv-42");
    const second = await fetchInvoiceSnapshots(client, "inv-42");
    expect(first).toEqual({ issuerSnapshot: { name: "JNR" }, customerSnapshot: { name: "Acme" } });
    expect(second).toBe(first);
    expect(maybeSingle).toHaveBeenCalledTimes(1);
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

describe("Module 4 pages wire lightweight list load, SWR cache, and pagination", () => {
  const root = path.resolve(__dirname, "../..");
  const invoicesSrc = readFileSync(path.join(root, "app/(dashboard)/invoices/page.tsx"), "utf8");
  const deliveryNotesSrc = readFileSync(path.join(root, "app/(dashboard)/delivery-notes/page.tsx"), "utf8");

  it("Invoices page uses fetchInvoiceListRows, lazy fetchInvoiceSnapshots, SWR cache, and DOM pagination", () => {
    expect(invoicesSrc).toContain("fetchInvoiceListRows(");
    expect(invoicesSrc).toContain("fetchInvoiceSnapshots(");
    expect(invoicesSrc).toContain("readInvoiceListCache(orgId)");
    expect(invoicesSrc).toContain("writeInvoiceListCache(orgId,");
    expect(invoicesSrc).toContain("displayedInvoices.map((invoice)");
    expect(invoicesSrc).toContain("<InvoicePaginationBar");
  });

  it("Delivery Notes page wires Module 4 SWR cache and parallel chunk reads", () => {
    expect(deliveryNotesSrc).toContain('readModule4Cache<DeliveryNoteRow[]>(orgId, "delivery_notes")');
    expect(deliveryNotesSrc).toContain('writeModule4Cache(orgId, "delivery_notes", next)');
    expect(deliveryNotesSrc).toContain("Promise.all(idChunks.map(");
  });
});
