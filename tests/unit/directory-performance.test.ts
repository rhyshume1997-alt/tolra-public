/**
 * BOUNDARY (module 5, Customers & Suppliers performance): verifies tenant isolation and invalidation in lib/directory-cache.ts,
 * incremental DOM pagination on CustomersRedesign and SuppliersRedesign, and non-blocking parallel reads on Customers and Suppliers pages.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/use-user", () => ({
  useUser: () => ({
    profile: { organization_id: "org-a" },
    user: { id: "user-1" },
    activeRole: "admin",
    loading: false,
    hasAnyRole: () => true,
    hasRole: () => true,
  }),
}));

import { CustomersRedesign } from "@/components/customers/customers-redesign";
import { SuppliersRedesign } from "@/components/suppliers/suppliers-redesign";
import {
  clearDirectoryCache,
  DIRECTORY_CACHE_TTL_MS,
  DIRECTORY_PAGE_SIZE,
  invalidateDirectoryCache,
  readDirectoryCache,
  writeDirectoryCache,
} from "@/lib/directory-cache";

describe("directory tenant-scoped SWR cache (Module 5)", () => {
  beforeEach(() => {
    clearDirectoryCache();
  });

  it("isolates cached snapshots strictly by organization_id and scope", () => {
    writeDirectoryCache("org-a", "customers", [{ name: "Alpha Co" }], 1_000);
    writeDirectoryCache("org-b", "customers", [{ name: "Beta Co" }], 1_000);
    writeDirectoryCache("org-a", "suppliers", [{ name: "Steel Co" }], 1_000);

    expect(readDirectoryCache("org-a", "customers", DIRECTORY_CACHE_TTL_MS, 2_000)).toEqual([{ name: "Alpha Co" }]);
    expect(readDirectoryCache("org-b", "customers", DIRECTORY_CACHE_TTL_MS, 2_000)).toEqual([{ name: "Beta Co" }]);
    expect(readDirectoryCache("org-a", "suppliers", DIRECTORY_CACHE_TTL_MS, 2_000)).toEqual([{ name: "Steel Co" }]);
    expect(readDirectoryCache("org-c", "customers", DIRECTORY_CACHE_TTL_MS, 2_000)).toBeNull();
  });

  it("never reads or writes when organization_id is missing", () => {
    writeDirectoryCache(null, "customers", [{ name: "No Org" }], 1_000);
    writeDirectoryCache(undefined, "suppliers", [{ name: "No Org" }], 1_000);
    writeDirectoryCache("", "customers", [{ name: "No Org" }], 1_000);

    expect(readDirectoryCache(null, "customers", DIRECTORY_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readDirectoryCache(undefined, "suppliers", DIRECTORY_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readDirectoryCache("", "customers", DIRECTORY_CACHE_TTL_MS, 1_500)).toBeNull();
  });

  it("expires stale entries past TTL and supports per-scope and per-org invalidation", () => {
    writeDirectoryCache("org-a", "customers", [{ name: "Alpha" }], 1_000);
    writeDirectoryCache("org-a", "suppliers", [{ name: "Metals" }], 1_000);
    writeDirectoryCache("org-b", "customers", [{ name: "Beta" }], 1_000);

    expect(readDirectoryCache("org-a", "customers", 60_000, 61_000)).toEqual([{ name: "Alpha" }]);
    expect(readDirectoryCache("org-a", "customers", 60_000, 61_001)).toBeNull();

    writeDirectoryCache("org-a", "customers", [{ name: "Alpha 2" }], 70_000);
    invalidateDirectoryCache("org-a", "customers");
    expect(readDirectoryCache("org-a", "customers", 60_000, 71_000)).toBeNull();
    expect(readDirectoryCache("org-a", "suppliers", 60_000, 10_000)).toEqual([{ name: "Metals" }]);

    clearDirectoryCache("org-a");
    expect(readDirectoryCache("org-a", "suppliers", 60_000, 10_000)).toBeNull();
    expect(readDirectoryCache("org-b", "customers", 60_000, 10_000)).toEqual([{ name: "Beta" }]);
  });
});

describe("directory DOM pagination caps initial rows for large imports", () => {
  it("renders DIRECTORY_PAGE_SIZE customer rows initially with a Show more footer when list exceeds page size", () => {
    const customers = Array.from({ length: DIRECTORY_PAGE_SIZE + 35 }, (_, i) => ({
      id: `c-${i}`,
      name: `Customer ${i + 1}`,
      contactName: "",
      email: "",
      phone: "",
      address: "",
      notes: "",
    }));

    const html = renderToStaticMarkup(
      createElement(CustomersRedesign, {
        customers,
        isVisible: () => true,
        view: "table",
        setView: () => undefined,
        loading: false,
        error: null,
        load: async () => undefined,
        emptyTitle: "No customers yet.",
        add: () => undefined,
        toolbar: null,
        phaseFilter: null,
        dialog: null,
        details: () => null,
        actions: () => null,
      }),
    );

    expect(html).toContain('data-testid="customers-pagination"');
    expect(html).toContain(`Showing ${DIRECTORY_PAGE_SIZE} of ${DIRECTORY_PAGE_SIZE + 35} customers`);
    expect(html).toContain("Show 35 more");
    expect(html).toContain("Customer 1");
    expect(html).not.toContain(`Customer ${DIRECTORY_PAGE_SIZE + 1}<`);
  });

  it("renders DIRECTORY_PAGE_SIZE supplier rows initially with a Show more footer when list exceeds page size", () => {
    const suppliers = Array.from({ length: DIRECTORY_PAGE_SIZE + 12 }, (_, i) => ({
      id: `s-${i}`,
      name: `Supplier ${i + 1}`,
      email: `s${i}@example.com`,
    }));

    const html = renderToStaticMarkup(
      createElement(SuppliersRedesign, {
        suppliers,
        loading: false,
        error: null,
        saving: false,
        fresh: true,
        statusAvailable: false,
        isVisible: () => true,
        view: "table",
        setView: () => undefined,
        load: async () => undefined,
        edit: () => undefined,
        remove: async () => undefined,
        toolbar: null,
        dialog: null,
      }),
    );

    expect(html).toContain('data-testid="suppliers-pagination"');
    expect(html).toContain(`Showing ${DIRECTORY_PAGE_SIZE} of ${DIRECTORY_PAGE_SIZE + 12} suppliers`);
    expect(html).toContain("Show 12 more");
    expect(html).toContain("Supplier 1");
    expect(html).not.toContain(`Supplier ${DIRECTORY_PAGE_SIZE + 1}<`);
  });
});

describe("Customers and Suppliers pages wire SWR cache and parallel non-blocking reads", () => {
  const root = path.resolve(__dirname, "../..");
  const customersPage = readFileSync(path.join(root, "app/(dashboard)/customers/page.tsx"), "utf8");
  const suppliersPage = readFileSync(path.join(root, "app/(dashboard)/suppliers/page.tsx"), "utf8");
  const customersLib = readFileSync(path.join(root, "lib/customers.ts"), "utf8");

  it("Customers page launches saved customers, document names and credits in parallel and caches by orgId", () => {
    expect(customersPage).toContain('readDirectoryCache<CachedCustomersSnapshot>(orgId, "customers")');
    expect(customersPage).toContain('writeDirectoryCache<CachedCustomersSnapshot>(orgId, "customers"');
    expect(customersPage).toContain('invalidateDirectoryCache(orgId, "customers")');
    expect(customersPage).toContain("const savedPromise = fetchCustomers();");
    expect(customersPage).toContain("const docNamesPromise =");
    expect(customersPage).toContain("const creditsPromise =");
  });

  it("Suppliers page reads, writes and invalidates the tenant-scoped suppliers cache", () => {
    expect(suppliersPage).toContain('readDirectoryCache<SupplierRecord[]>(orgId, "suppliers")');
    expect(suppliersPage).toContain('writeDirectoryCache(orgId, "suppliers", next)');
    expect(suppliersPage).toContain('invalidateDirectoryCache(orgId, "suppliers")');
  });

  it("lib/customers.ts runs customer rows and traceable defaults in parallel", () => {
    expect(customersLib).toContain("const [customers, traceable] = await Promise.all([");
    expect(customersLib).toContain("const [saved, { names, truncated, failedSources }] = await Promise.all([");
  });
});
