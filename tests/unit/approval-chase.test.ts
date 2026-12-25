/**
 * BOUNDARY (Needs Approval): lib/approval-chase.ts, the invoice and customer of each payment reminder.
 * Inputs: a fake client over in-memory rows of two companies. Output: pass/fail: the same answer for each reminder as looking it up on
 * its own (the rule written out in `alone` below), in one request for each hundred invoices and one for the customers.
 * Must not change: never weaken these to make a change pass. No network, no Supabase.
 */
import { describe, expect, it } from "vitest";

import { readChaseContexts } from "@/lib/approval-chase";

type Row = Record<string, unknown>;
function fake(tables: Record<string, Row[]>, failing: (table: string, ids: string[]) => boolean = () => false) {
  const asked: Array<{ table: string; org: unknown; ids: string[] }> = [];
  const client = {
    from: (table: string) => ({
      select: () => {
        const q = { table, org: undefined as unknown, ids: [] as string[] };
        let range = [0, Infinity];
        const query = {
          eq: (column: string, value: unknown) => { expect(column).toBe("organization_id"); q.org = value; return query; },
          in: (column: string, ids: string[]) => { expect(column).toBe("id"); q.ids = ids; return query; },
          order: () => query,
          range: (from: number, to: number) => { range = [from, to]; return query; },
          then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
            asked.push(q);
            if (failing(table, q.ids)) return Promise.resolve({ data: null, error: { message: "boom" } }).then(ok, bad);
            const rows = tables[table].filter((row) => row.organization_id === q.org && (!q.ids.length || q.ids.includes(String(row.id))));
            return Promise.resolve({ data: rows.slice(range[0], range[1] + 1), error: null }).then(ok, bad);
          },
        };
        return query;
      },
    }),
  };
  return { client: client as unknown as Parameters<typeof readChaseContexts>[0], asked };
}

/** One reminder looked up by itself: its invoice in this company, then the customers of this company with exactly that name. */
function alone(tables: Record<string, Row[]>, org: string, related: string) {
  const invoice = tables.invoices.find((row) => row.organization_id === org && row.id === related);
  if (!invoice || typeof invoice.customer !== "string") return null;
  const matches = tables.customers.filter((row) => row.organization_id === org && String(row.name).trim().toLowerCase() === (invoice.customer as string).trim().toLowerCase());
  return matches.length === 1 ? { customerId: matches[0].id, customerName: invoice.customer, invoiceNumber: invoice.invoice_ref } : null;
}

const tables = {
  invoices: [
    { id: "i1", organization_id: "a", customer: "Acme Ltd", invoice_ref: "INV-1" },
    { id: "i2", organization_id: "a", customer: "  ACME ltd", invoice_ref: "INV-2" },
    { id: "i3", organization_id: "a", customer: "Twice Ltd", invoice_ref: "INV-3" },
    { id: "i4", organization_id: "a", customer: "Nobody Ltd", invoice_ref: "INV-4" },
    { id: "i5", organization_id: "a", customer: null, invoice_ref: "INV-5" },
    { id: "i6", organization_id: "b", customer: "Acme Ltd", invoice_ref: "INV-6" },
  ],
  customers: [
    { id: "c1", organization_id: "a", name: "Acme Ltd " },
    { id: "c2", organization_id: "a", name: "Twice Ltd" },
    { id: "c3", organization_id: "a", name: "twice ltd" },
    { id: "c4", organization_id: "b", name: "Nobody Ltd" },
    { id: "c5", organization_id: "b", name: "Acme Ltd" },
  ],
};

describe("readChaseContexts", () => {
  it("gives each reminder what looking it up alone gives, never another company's record, in one request a list", async () => {
    const { client, asked } = fake(tables);
    const drafts = ["i1", "i2", "i3", "i4", "i5", "i6", "gone", ""].map((related, i) => ({ id: `d${i}`, related }));
    const got = await readChaseContexts(client, "a", drafts);
    for (const { id, related } of drafts) expect(got.get(id), related).toEqual(alone(tables, "a", related));
    expect([got.get("d0"), got.get("d2"), got.get("d5")]).toEqual([{ customerId: "c1", customerName: "Acme Ltd", invoiceNumber: "INV-1" }, null, null]);
    expect(asked.map((q) => [q.table, q.org])).toEqual([["invoices", "a"], ["customers", "a"]]);
  });

  it("finds a customer past the first thousand (one answer holds no more than that)", async () => {
    const customers = Array.from({ length: 1_500 }, (_, i) => ({ id: `c${i}`, organization_id: "a", name: `Customer ${i}` }));
    const { client } = fake({ invoices: [{ id: "i1", organization_id: "a", customer: "Customer 1400", invoice_ref: "INV-1" }], customers });
    expect((await readChaseContexts(client, "a", [{ id: "d", related: "i1" }])).get("d")).toMatchObject({ customerId: "c1400" });
  });

  it("asks for a hundred invoices at a time; a part that can't be read is null for its own reminders only", async () => {
    const invoices = Array.from({ length: 150 }, (_, i) => ({ id: `i${i}`, organization_id: "a", customer: "Acme Ltd", invoice_ref: `INV-${i}` }));
    const drafts = invoices.map(({ id }) => ({ id: `d-${id}`, related: id }));
    const { client, asked } = fake({ ...tables, invoices }, (_table, ids) => ids.includes("i120"));
    const got = await readChaseContexts(client, "a", drafts);
    expect(asked.filter((q) => q.table === "invoices").map((q) => q.ids.length)).toEqual([100, 50]);
    expect([got.get("d-i0"), got.get("d-i120")]).toEqual([{ customerId: "c1", customerName: "Acme Ltd", invoiceNumber: "INV-0" }, null]);
  });

  it("customers that can't be read, or not all of them: null for every reminder, never a guess", async () => {
    const drafts = [{ id: "d", related: "i1" }];
    const failed = fake(tables, (table) => table === "customers");
    expect((await readChaseContexts(failed.client, "a", drafts)).get("d")).toBeNull();
    const many = Array.from({ length: 20_001 }, (_, i) => ({ id: `c${i}`, organization_id: "a", name: i ? `Customer ${i}` : "Acme Ltd" }));
    expect((await readChaseContexts(fake({ ...tables, customers: many }).client, "a", drafts)).get("d")).toBeNull();
  });
});
