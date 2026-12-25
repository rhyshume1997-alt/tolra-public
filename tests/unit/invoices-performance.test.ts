/**
 * BOUNDARY (module 4, Invoices / Delivery Notes / Purchase Orders performance): verifies tenant isolation and TTL in lib/invoices/invoice-cache.ts,
 * lightweight invoice column projection (omitting heavy JSONB snapshots) with fallback, lazy snapshot loader, pagination bar, and page wiring.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InvoicePaginationBar } from "@/components/invoices/invoice-pagination";
import {
  clearInvoiceListCache,
  fetchInvoiceListRows,
  fetchInvoiceSnapshots,
  INVOICE_CACHE_TTL_MS,
  INVOICE_LIST_COLUMNS,
  INVOICE_PAGE_SIZE,
  invoiceAsIssued,
  InvoiceSnapshotError,
  readModule4Cache,
  SNAPSHOT_UNREAD_MESSAGE,
  writeModule4Cache,
} from "@/lib/invoices/invoice-cache";
import { pdfErrorMessage } from "@/lib/download-pdf";

const readInvoiceListCache = (orgId: string | null | undefined, maxAgeMs?: number, now?: number) => readModule4Cache(orgId, "invoices", maxAgeMs, now);
const writeInvoiceListCache = (orgId: string | null | undefined, value: unknown, now?: number) => writeModule4Cache(orgId, "invoices", value, now);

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

  describe("an issued invoice whose recorded details can't be read", () => {
    type Answer = { data: Record<string, unknown> | null; error: unknown };
    const clientAnswering = (answer: () => Promise<Answer>) => {
      const maybeSingle = vi.fn(answer);
      return { maybeSingle, from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }) };
    };
    const invoice = { id: "inv-7", rawStatus: "sent", customer: "Acme" } as Parameters<typeof invoiceAsIssued>[1];
    beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });
    afterEach(() => { vi.restoreAllMocks(); });

    it.each<[string, () => Promise<Answer>]>([
      ["the read is refused", async () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } })],
      ["the read finds no invoice", async () => ({ data: null, error: null })],
      ["the connection drops", async () => { throw new TypeError("Failed to fetch"); }],
    ])("is an error, never an empty snapshot, when %s", async (_, answer) => {
      const client = clientAnswering(answer);
      await expect(fetchInvoiceSnapshots(client, "inv-7")).rejects.toBeInstanceOf(InvoiceSnapshotError);
      await expect(invoiceAsIssued(client, invoice)).rejects.toThrow(SNAPSHOT_UNREAD_MESSAGE);
      // Not remembered: the next try reads again.
      expect(client.maybeSingle).toHaveBeenCalledTimes(2);
    });

    it("says so in the same plain words where a PDF failure is shown", () => {
      expect(pdfErrorMessage(new InvoiceSnapshotError())).toBe(SNAPSHOT_UNREAD_MESSAGE);
    });

    it("leaves an invoice that really has none, a draft and one that carries them as they are", async () => {
      const none = clientAnswering(async () => ({ data: { issuer_snapshot: null, customer_snapshot: null }, error: null }));
      expect(await invoiceAsIssued(none, invoice)).toBe(invoice);
      const unread = clientAnswering(async () => ({ data: null, error: null }));
      const draft = { ...invoice, rawStatus: "draft" };
      expect(await invoiceAsIssued(unread, draft)).toBe(draft);
      const carried = { ...invoice, issuerSnapshot: { name: "JNR" } };
      expect(await invoiceAsIssued(unread, carried)).toBe(carried);
      expect(unread.maybeSingle).not.toHaveBeenCalled();
    });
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

describe("Module 4 pages wire lightweight list load, the shared cached list, and pagination", () => {
  const root = path.resolve(__dirname, "../..");
  const page = (name: string) => readFileSync(path.join(root, `app/(dashboard)/${name}/page.tsx`), "utf8");
  const invoicesSrc = page("invoices");
  const deliveryNotesSrc = page("delivery-notes");

  it("Invoices page uses fetchInvoiceListRows, the details recorded at issue, and DOM pagination", () => {
    expect(invoicesSrc).toContain("fetchInvoiceListRows(");
    expect(invoicesSrc).toContain("invoiceAsIssued(supabase, rawInvoice)");
    expect(invoicesSrc).toContain("useInvoiceView(viewingInvoice,");
    expect(invoicesSrc).toContain("<RowsInParts rows={displayedInvoices}>{(drawn) => drawn.map((invoice)");
    expect(invoicesSrc).toContain("<InvoicePaginationBar");
  });

  it.each([["invoices", "invoices"], ["delivery-notes", "delivery_notes"], ["purchase-orders", "purchase_orders"]])("%s keeps its rows only through the shared list, inert while a cached copy is updating", (name, scope) => {
    const source = page(name);
    expect(source).toContain(`orgId, scope: "${scope}",`);
    expect(source).toContain("<UpdatingArea updating={updating}");
    expect(source).not.toMatch(/Module4Cache|setLoading\(/);
  });

  // What it reads and shows is proved on the real page in purchasing-long-lists.test.ts.
  it("Delivery Notes page takes the invoice links from its own rows; those it must still ask for are read in parallel chunks", () => {
    expect(deliveryNotesSrc).toContain("useInvoiceStates({ enabled: canEmail,");
    expect(readFileSync(path.join(root, "lib/delivery-notes/use-invoice-states.ts"), "utf8")).toContain("Promise.all(chunks.map(");
  });
});
