/**
 * BOUNDARY (module 4, Purchase orders): proves lib/purchase-orders/read-purchase-orders reads past 1,000 orders, works on a database without the
 * link columns (migration 124), and never turns a link or a failure into "nothing". Inputs: a pretend database. Outputs: pass or fail.
 */
import { describe, expect, it } from "vitest";

import { linkColumns } from "@/lib/purchase-order-link";
import { namedLink, readLinkLabels, readPurchaseOrders } from "@/lib/purchase-orders/read-purchase-orders";

type Row = Record<string, unknown>;
type Answer = { data: Row[] | null; error: unknown };
const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };

/** `answer` is given the table, the columns, the range and the ids of each read. */
function database(answer: (table: string, columns: string, from: number, to: number, ids: string[]) => Answer) {
  const reads: Array<{ table: string; columns: string; from: number }> = [];
  const client = {
    from: (table: string) => {
      let columns = "";
      let range = [0, 0];
      let ids: string[] = [];
      const query: Record<string, unknown> = { then: (ok: (a: Answer) => unknown) => { reads.push({ table, columns, from: range[0] }); return Promise.resolve(answer(table, columns, range[0], range[1], ids)).then(ok); } };
      query.select = (value: string) => { columns = value; return query; };
      query.order = () => query;
      query.range = (from: number, to: number) => { range = [from, to]; return query; };
      query.in = (_: string, value: string[]) => { ids = value; return query; };
      return query;
    },
  };
  return { client: client as unknown as Parameters<typeof readPurchaseOrders>[0], reads };
}
const row = (n: number, fields: Row = {}): Row => ({ id: `p${n}`, po_ref: `PO-${n}`, supplier: "Steel Co", total_value: 10, status: "issued", quote_id: null, job_id: null, linked_net: null, ...fields });

describe("readPurchaseOrders", () => {
  it("reads every order past the 1,000 a request can answer", async () => {
    const all = Array.from({ length: 1_250 }, (_, n) => row(n));
    const { client } = database((_, __, from, to) => ({ data: all.slice(from, to + 1), error: null }));
    const { rows, truncated } = await readPurchaseOrders(client);
    expect(rows.map((po) => po.id)).toEqual(all.map((po) => po.id));
    expect(truncated).toBe(false);
  });

  it("a small list is one request: no check of the database first, and no quote or job read", async () => {
    const { client, reads } = database(() => ({ data: [row(1, { job_id: "j1" })], error: null }));
    await readPurchaseOrders(client);
    expect(reads.map((read) => read.table)).toEqual(["purchase_orders"]);
  });

  it("an order comes back with its link's kind and id before the number is known", async () => {
    const { client } = database(() => ({ data: [row(1, { job_id: "j1", linked_net: "4.50" }), row(2, { quote_id: "q1" }), row(3)], error: null }));
    const { rows, linked } = await readPurchaseOrders(client);
    expect(linked).toBe(true);
    expect(rows.map((po) => [po.link ? linkColumns(po.link) : po.link, po.linkedNet])).toEqual([
      [{ quote_id: null, job_id: "j1" }, 4.5], [{ quote_id: "q1", job_id: null }, null], [null, null],
    ]);
  });

  it("without migration 124 the orders are still read, and their link is not known rather than none", async () => {
    const { client } = database((_, columns) => (columns.includes("linked_net") ? { data: null, error: { code: "42703", message: "column purchase_orders.quote_id does not exist" } } : { data: [row(1)], error: null }));
    const { rows, linked } = await readPurchaseOrders(client);
    expect(linked).toBe(false);
    expect(rows).toHaveLength(1);
    expect(rows[0].link).toBeUndefined();
    expect(rows[0].linkedNet).toBeUndefined();
  });

  it("any other failure is thrown, not read as a database without links or as no orders", async () => {
    const { client, reads } = database(() => ({ data: null, error: TIMEOUT }));
    await expect(readPurchaseOrders(client)).rejects.toEqual(TIMEOUT);
    expect(reads).toHaveLength(1);
  });
});

describe("the linked quotes' and jobs' numbers", () => {
  it("jobs that can't be read are failed, quotes read at the same time are found", async () => {
    const { client } = database((table) => (table === "jobs" ? { data: null, error: TIMEOUT } : { data: [{ id: "q1", quote_ref: "Q-1", customer: "Example Ltd" }], error: null }));
    const { found, failed } = await readLinkLabels(client, ["quote:q1", "quote:q2", "job:j1"]);
    expect(found.get("quote:q1")).toEqual({ kind: "quote", id: "q1", ref: "Q-1", customer: "Example Ltd" });
    expect(found.has("quote:q2")).toBe(false);
    expect([...failed!]).toEqual(["job:j1"]);
  });

  it("a link always shows as a link: loading, without its number when it can't be read, and as picked on a form", () => {
    const job = { kind: "job", id: "j1", ref: "", customer: "" } as const;
    expect(namedLink(job, { state: "loading" }).ref).toBe("(loading…)");
    expect(namedLink(job, { state: "failed" }).ref).toBe("(job)");
    expect(namedLink({ ...job, kind: "quote" }, { state: "missing" }).ref).toBe("(quote)");
    const known = { ...job, ref: "J-1", customer: "Example Ltd" };
    expect(namedLink(job, { state: "found", value: known })).toEqual(known);
    expect(namedLink(known, { state: "loading" })).toBe(known);
    for (const state of ["loading", "failed", "missing"] as const) expect(linkColumns(namedLink(job, { state }))).toEqual({ quote_id: null, job_id: "j1" });
  });
});
