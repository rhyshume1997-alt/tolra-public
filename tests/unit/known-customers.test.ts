/**
 * The Customers page shows saved customers plus names that exist only on RFQs, quotes, sales orders and invoices (which store the
 * customer as text), read page by page past the API's 1,000-row cap. Names with no record are marked, never written. The customer
 * pickers keep the saved list only.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null }));

import { type DocumentNameReader, formatFailedCustomerSources, mergeKnownCustomers, newCustomerDraft, readDocumentCustomerNames } from "@/lib/customers";
import { MAX_LIST_ROWS } from "@/lib/fetch-all";

const saved = (name: string, id = name) => ({ id, name, contactName: "", email: "", phone: "", address: "", notes: "" });

/** A fake API: each table's rows, at most `cap` per request (hosted Supabase answers at most 1,000), "error" or "throw". */
function reader(rows: Record<string, Array<{ customer: string | null; id?: string }> | "error" | "throw">, cap = 1_000): DocumentNameReader & { reads: string[] } {
  const reads: string[] = [];
  const ordered = (table: string, columns: string, by: string[]): ReturnType<ReturnType<DocumentNameReader["from"]>["select"]> => ({
    order: (column: string, options?: { ascending: boolean }) => {
      const order = [...by, options?.ascending === false ? `${column} desc` : column];
      return {
        ...ordered(table, columns, order),
        range: (from: number, to: number) => {
          reads.push(`${table}:${columns}:${order.join(", ")}:${from}-${to}`);
          const result = rows[table];
          if (result === "throw") throw new Error("boom");
          if (result === "error" || result === undefined) return Promise.resolve({ data: null, error: { message: "denied" } });
          const page = result.slice(from, Math.min(to + 1, from + cap)).map((row, i) => ({ id: `${table}-${from + i}`, ...row }));
          return Promise.resolve({ data: page, error: null });
        },
      };
    },
  });
  return { reads, from: (table: string) => ({ select: (columns: string) => ordered(table, columns, []) }) };
}

describe("mergeKnownCustomers", () => {
  it("lists a document-only name after the saved customers, marked not saved", () => {
    const merged = mergeKnownCustomers([saved("Acme Ltd")], ["ZZ TEST Customer"]);
    expect(merged.map((c) => c.name)).toEqual(["Acme Ltd", "ZZ TEST Customer"]);
    expect(merged[0].notSaved).toBeUndefined();
    expect(merged[1]).toMatchObject({ name: "ZZ TEST Customer", notSaved: true });
    expect(merged[1].id).toBeUndefined();
  });

  it("does not repeat a saved customer or a repeated document name (case and spaces ignored)", () => {
    const merged = mergeKnownCustomers([saved("Acme Ltd")], ["acme ltd ", "Test Company Ltd", " TEST COMPANY LTD", "", null, undefined]);
    expect(merged.map((c) => c.name)).toEqual(["Acme Ltd", "Test Company Ltd"]);
  });

  it("sorts the unsaved names and keeps the saved list as read", () => {
    const merged = mergeKnownCustomers([saved("B"), saved("A")], ["Zed Co", "Defence Manufacturing Co"]);
    expect(merged.map((c) => c.name)).toEqual(["B", "A", "Defence Manufacturing Co", "Zed Co"]);
  });
});

describe("readDocumentCustomerNames", () => {
  it("reads the customer column of RFQs, quotes, sales orders, invoices, jobs, delivery notes and credit notes, page by page in an order that ends in id (CR-040)", async () => {
    const client = reader({
      rfqs: [{ customer: "R" }],
      quotes: [{ customer: "Q" }],
      sales_orders: [{ customer: "S" }],
      invoices: [{ customer: "I" }],
      jobs: [{ customer: "J" }],
      delivery_notes: [{ customer: "D" }],
      credit_notes: [{ customer: "C" }],
    });
    const { names, truncated, failedSources } = await readDocumentCustomerNames(client);
    expect(names.sort()).toEqual(["C", "D", "I", "J", "Q", "R", "S"]);
    expect(truncated).toBe(false);
    expect(failedSources).toEqual([]);
    expect(client.reads.filter((read) => read.endsWith(":0-999")).sort()).toEqual([
      "credit_notes:id, customer:id:0-999",
      "delivery_notes:id, customer:delivery_date desc, id:0-999",
      "invoices:id, customer:created_at desc, id:0-999",
      "jobs:id, customer:created_at desc, id:0-999",
      "quotes:id, customer:created_at desc, id:0-999",
      "rfqs:id, customer:id:0-999",
      "sales_orders:id, customer:id:0-999",
    ]);
  });

  it("finds a name that is only past row 1,000 (the API answers at most 1,000 rows a request)", async () => {
    const quotes = Array.from({ length: 1_500 }, (_, i) => ({ customer: i === 1_249 ? "Late Row Ltd" : "Common Co" }));
    const { names, failedSources } = await readDocumentCustomerNames(reader({ rfqs: [], quotes, sales_orders: [], invoices: [], jobs: [], delivery_notes: [], credit_notes: [] }));
    expect(names).toContain("Late Row Ltd");
    expect(names).toHaveLength(1_500);
    expect(failedSources).toEqual([]);
    expect(mergeKnownCustomers([saved("Common Co")], names).map((c) => c.name)).toEqual(["Common Co", "Late Row Ltd"]);
  });

  it("of two spellings of one name shows the same one whatever order the rows came in", async () => {
    const rest = { rfqs: [], sales_orders: [], invoices: [], jobs: [], delivery_notes: [], credit_notes: [] };
    const quotes = [{ id: "c", customer: "ACME LTD" }, { id: "a", customer: "Acme Ltd" }, { id: "b", customer: "acme ltd" }];
    for (const order of [quotes, [...quotes].reverse()]) {
      const { names } = await readDocumentCustomerNames(reader({ ...rest, quotes: order }));
      expect(names).toEqual(["Acme Ltd", "acme ltd", "ACME LTD"]);
      expect(mergeKnownCustomers([], names).map((c) => c.name)).toEqual(["Acme Ltd"]);
    }
  });

  it("says so when a table has more rows than the list reads", async () => {
    const invoices = Array.from({ length: MAX_LIST_ROWS + 5 }, () => ({ customer: "Busy Co" }));
    const { truncated } = await readDocumentCustomerNames(reader({ rfqs: [], quotes: [], sales_orders: [], invoices, jobs: [], delivery_notes: [], credit_notes: [] }));
    expect(truncated).toBe(true);
  });

  it("reports unreadable tables in failedSources instead of silently omitting them, while still returning partial names (CR-040)", async () => {
    const client = reader({
      rfqs: "error",
      quotes: "throw",
      sales_orders: [{ customer: null }, { customer: "S" }],
      invoices: [],
      jobs: [{ customer: "J" }],
      delivery_notes: "error",
      credit_notes: [],
    });
    const res = await readDocumentCustomerNames(client);
    expect(res.names).toEqual(["", "S", "J"]);
    expect(res.failedSources).toEqual(["rfqs", "quotes", "delivery_notes"]);
    expect(formatFailedCustomerSources(res.failedSources)).toContain("RFQs, quotes, delivery notes");
    expect(formatFailedCustomerSources([])).toBeUndefined();
  });
});

describe("customer pickers", () => {
  it("keep the saved customer list: only the Customers page reads names from documents", () => {
    const picker = readFileSync("components/customer-select.tsx", "utf8");
    // The saved list less archived customers (100): fetchPickerCustomers reads fetchCustomers, never document names.
    expect(picker).toContain("loadPickerNames(fetchPickerCustomers)");
    // Line endings normalised, so the "\n}\n" slice also finds the function's end in a Windows (CRLF) checkout.
    const lib = readFileSync("lib/customers.ts", "utf8").replace(/\r\n/g, "\n");
    // From the read itself to the end of the exported function that shares it between pickers opened together.
    const fn = lib.slice(lib.indexOf("async function readPickerCustomers"), lib.indexOf("\n}\n", lib.indexOf("export async function fetchPickerCustomers")));
    expect(fn).toContain("await Promise.all([fetchCustomers(), ");
    expect(fn).toContain("export async function fetchPickerCustomers");
    expect(fn).not.toMatch(/fetchKnownCustomers|readDocumentCustomerNames/);
    expect(picker).not.toMatch(/fetchKnownCustomers|readDocumentCustomerNames/);
  });
});

describe("newCustomerDraft (opening a not-saved name uses the Add customer form)", () => {
  it("prefills the name, has no id, and offers the mobile only when the database has it", () => {
    expect(newCustomerDraft("ZZ TEST Customer")).toEqual({ name: "ZZ TEST Customer", contactName: "", email: "", phone: "", address: "", notes: "" });
    expect(newCustomerDraft("ZZ TEST Customer", true)).toMatchObject({ name: "ZZ TEST Customer", mobile: "" });
    expect(newCustomerDraft("X").id).toBeUndefined();
  });
});
