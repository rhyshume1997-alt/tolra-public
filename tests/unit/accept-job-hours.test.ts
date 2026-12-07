/**
 * BOUNDARY: unit tests for lib/use-job-hours.ts (Track D, plan PR 7 + Track E's p197): after Confirm Accepted makes a job, the quote's
 * costing hours (setup + cycle × qty) are copied to the job, only with the `book-from-costing:on` switch, only for a job this acceptance
 * made, and never in a way that changes acceptance (no p197, no hours or a failure: nothing written, no error).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { BOOK_FROM_COSTING_ON_MARKER } from "@/lib/costing/book-from-costing-switch";
import { copyJobHoursAfterAcceptance } from "@/lib/use-job-hours";

type Call = { table: string; op: string; args: unknown[] };
/** A fake client: quote lines answer the read (or an error, as before p197); a jobs update answers the job id. */
function fakeClient(lines: Array<Record<string, unknown>> | { error: string }, options: { throws?: boolean } = {}) {
  const calls: Call[] = [];
  const from = (table: string) => {
    if (options.throws) throw new Error("network");
    const b: Record<string, unknown> = {};
    for (const op of ["select", "eq", "update", "is"]) b[op] = (...args: unknown[]) => { calls.push({ table, op, args }); return b; };
    b.then = (resolve: (v: unknown) => unknown) => {
      if (table === "jobs") return resolve({ data: [{ id: "job-1" }], error: null });
      return resolve(Array.isArray(lines) ? { data: lines, error: null } : { data: null, error: { code: "42703", message: lines.error } });
    };
    return b;
  };
  return { calls, client: { from } as never };
}

const ACCEPTED = { accepted: true, quote_id: "q-12", job_id: "job-1" };
const LINES = [
  { quantity: 50, setup_hours: 1.5, cycle_hours: 0.1, declined: false },
  { quantity: 20, setup_hours: 0.5, cycle_hours: 0.25, declined: false },
  { quantity: 99, setup_hours: 9, cycle_hours: 9, declined: true },
];
const writes = (calls: Call[]) => calls.filter((c) => c.table === "jobs");

describe("copying the quote's costing hours to the job at acceptance", () => {
  it("switch on, a job made, costed lines: setup 2 h and run 10 h (5 + 5) go on the job, only if its hours are empty", async () => {
    const { client, calls } = fakeClient(LINES);
    expect(await copyJobHoursAfterAcceptance(client, ACCEPTED, true)).toEqual({ copied: true, setup: 2, run: 10 });
    expect(calls.find((c) => c.table === "quote_line_items" && c.op === "eq")?.args).toEqual(["quote_id", "q-12"]);
    expect(writes(calls).map((c) => [c.op, c.args])).toEqual([
      ["update", [{ setup_time_hr: 2, run_time_hr: 10 }]],
      ["eq", ["id", "job-1"]],
      ["is", ["setup_time_hr", null]],
      ["is", ["run_time_hr", null]],
      ["select", ["id"]],
    ]);
  });

  it("the switch off (the default): nothing read, nothing written", async () => {
    const { client, calls } = fakeClient(LINES);
    expect(await copyJobHoursAfterAcceptance(client, ACCEPTED, false)).toEqual({ copied: false, setup: 0, run: 0 });
    expect(calls).toEqual([]);
    expect(BOOK_FROM_COSTING_ON_MARKER).toBe("book-from-costing:on");
  });

  it("no job made, a quote already accepted, or no answer: nothing written", async () => {
    for (const result of [{ ...ACCEPTED, job_id: null }, { ...ACCEPTED, accepted: false }, null]) {
      const { client, calls } = fakeClient(LINES);
      expect((await copyJobHoursAfterAcceptance(client, result, true)).copied).toBe(false);
      expect(calls).toEqual([]);
    }
  });

  it("no p197 columns, no costing hours on the lines, or a failure: nothing written and no error (acceptance as today)", async () => {
    for (const lines of [{ error: "column quote_line_items.setup_hours does not exist" }, [{ quantity: 50, setup_hours: null, cycle_hours: null }]]) {
      const { client, calls } = fakeClient(lines);
      expect((await copyJobHoursAfterAcceptance(client, ACCEPTED, true)).copied).toBe(false);
      expect(writes(calls)).toEqual([]);
    }
    const broken = fakeClient(LINES, { throws: true });
    await expect(copyJobHoursAfterAcceptance(broken.client, ACCEPTED, true)).resolves.toEqual({ copied: false, setup: 0, run: 0 });
    expect(await copyJobHoursAfterAcceptance(null, ACCEPTED, true)).toEqual({ copied: false, setup: 0, run: 0 });
  });

  it("the quotes page calls it right after accept_quote answers, without waiting on it", () => {
    const page = readFileSync("app/(dashboard)/quotes/page.tsx", "utf8").replace(/\r\n/g, "\n");
    expect(page).toContain("const result = data as AcceptQuoteResult;\n          void jobHours(result);\n");
    expect(page).toContain("const jobHours = useJobHours();");
  });
});
