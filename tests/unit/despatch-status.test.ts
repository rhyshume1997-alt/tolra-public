/**
 * BOUNDARY (module 3, Sales Orders). Inputs: lib/sales-orders/despatch-status.ts over a small in-memory table that filters as the database does.
 * Output: pass / fail. Proves: only orders that are still open, confirmed or in production and have no job are despatched; only confirmed ids are
 * reported; ids go in parts, and a later part that fails keeps what was saved; only a despatched order without a job goes back, always to open.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { canPutBackToOpen } from "@/lib/sales-order-convert";
import { DESPATCH_PART, despatchSalesOrders, despatchShortfall, despatchTitle, refsWords, reopenSalesOrder } from "@/lib/sales-orders/despatch-status";

type Row = { id: string; status: string; converted_to_job_id: string | null };
const row = (id: string, status = "open", job: string | null = null): Row => ({ id, status, converted_to_job_id: job });

/** `failAt`: the number of the update that fails (1 is the first). */
function table(rows: Row[], failAt = 0) {
  const sizes: number[] = [];
  const from = () => {
    let change: Partial<Row> = {};
    const tests: Array<(r: Row) => boolean> = [];
    const q = {
      update: (values: Partial<Row>) => { change = values; return q; },
      in: (column: keyof Row, values: string[]) => { if (column === "id") sizes.push(values.length); tests.push((r) => values.includes(String(r[column]))); return q; },
      eq: (column: keyof Row, value: string) => { tests.push((r) => r[column] === value); return q; },
      is: (column: keyof Row, value: null) => { tests.push((r) => r[column] === value); return q; },
      select: async () => {
        if (failAt && sizes.length === failAt) return { data: null, error: { message: "boom" } };
        const hit = rows.filter((r) => tests.every((test) => test(r)));
        for (const r of hit) Object.assign(r, change);
        return { data: hit.map((r) => ({ id: r.id })), error: null };
      },
    };
    return q;
  };
  return { sizes, client: { from } as unknown as Pick<SupabaseClient, "from"> };
}

describe("despatchSalesOrders", () => {
  it("moves only orders still to be worked on that have no job, and reports only those", async () => {
    const rows = [row("a"), row("b", "confirmed"), row("c", "in_production"), row("d", "converted", "job"), row("e", "open", "job"), row("f", "closed"), row("g", "despatched")];
    expect(await despatchSalesOrders(table(rows).client, rows.map((r) => r.id))).toEqual({ saved: ["a", "b", "c"], failure: null });
    expect(rows.map((r) => r.status)).toEqual(["despatched", "despatched", "despatched", "converted", "open", "closed", "despatched"]);
  });

  it("sends the ids in parts", async () => {
    const rows = Array.from({ length: 230 }, (_, i) => row(`o${i}`));
    const { client, sizes } = table(rows);
    expect((await despatchSalesOrders(client, rows.map((r) => r.id))).saved).toHaveLength(230);
    expect(sizes).toEqual([DESPATCH_PART, DESPATCH_PART, 30]);
  });

  it("a later part that fails keeps the ones saved; a first part that fails throws", async () => {
    const rows = Array.from({ length: 150 }, (_, i) => row(`o${i}`));
    const ids = rows.map((r) => r.id);
    const result = await despatchSalesOrders(table(rows, 2).client, ids);
    expect(result.saved).toEqual(ids.slice(0, 100));
    expect(result.failure).toEqual({ message: "boom" });
    await expect(despatchSalesOrders(table([row("a")], 1).client, ["a"])).rejects.toEqual({ message: "boom" });
  });
});

describe("reopenSalesOrder", () => {
  it.each([["despatched", null, true], ["despatched", "job", false], ["open", null, false], ["closed", null, false], ["converted", "job", false]] as const)("%s with job %s: %s", async (status, job, done) => {
    const rows = [row("a", status, job), row("b", "despatched")];
    expect(await reopenSalesOrder(table(rows).client, "a")).toBe(done);
    expect(rows.map((r) => r.status)).toEqual([done ? "open" : status, "despatched"]);
  });
  it("is offered only for a saved, despatched order with no job", () => {
    expect(canPutBackToOpen({ id: "a", status: "despatched" })).toBe(true);
    expect(canPutBackToOpen({ status: "despatched" })).toBe(false);
    expect(canPutBackToOpen({ id: "a", status: "despatched", convertedJob: "J-1" })).toBe(false);
    for (const status of ["open", "confirmed", "in_production", "converted", "closed"]) expect(canPutBackToOpen({ id: "a", status }), status).toBe(false);
  });
});

describe("the wording", () => {
  it("names one order, counts several and lists ten", () => {
    expect(despatchTitle(["SO-0005"])).toBe("Mark SO-0005 as despatched?");
    expect(despatchTitle(["SO-1", "SO-2"])).toBe("Mark 2 sales orders as despatched?");
    expect(refsWords(Array.from({ length: 13 }, (_, i) => `S${i + 1}`))).toBe("S1, S2, S3, S4, S5, S6, S7, S8, S9, S10 and 3 more");
  });
  it("says how many were saved and names the rest", () => {
    expect(despatchShortfall(3, ["SO-0007"], false)).toBe("3 marked as despatched. 1 wasn't, because it was cancelled, closed or changed since you opened the list: SO-0007. Refresh and check.");
    expect(despatchShortfall(0, ["A", "B"], false)).toBe("A, B weren't marked as despatched, because they were cancelled, closed or changed since you opened the list. Refresh and check.");
    expect(despatchShortfall(100, ["A", "B"], true)).toBe("100 marked as despatched. 2 weren't, because the save stopped part way: A, B. Refresh and check.");
  });
});
