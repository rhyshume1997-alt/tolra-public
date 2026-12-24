// Make RFQ guard (acceptance finding F1): finds an RFQ from the same sender and subject in the last 30 days; never blocks on a failed read.
import { describe, expect, it, vi } from "vitest";

import { findSimilarRfq } from "@/lib/integrations/microsoft/inbox-list";

function db(result: { data?: unknown; error?: unknown } | "throw") {
  const calls: Array<[string, ...unknown[]]> = [];
  const q: Record<string, unknown> = {};
  for (const m of ["select", "ilike", "gte"]) q[m] = (...a: unknown[]) => { calls.push([m, ...a]); return q; };
  q.limit = () => (result === "throw" ? Promise.reject(new Error("x")) : Promise.resolve({ data: null, error: null, ...result }));
  return { client: { from: vi.fn(() => q) } as never, calls };
}
const row = { from: "a_b@x.test", subject: "RFQ 100%", rfqId: null };

describe("findSimilarRfq", () => {
  it("returns the earlier RFQ and escapes wildcards in the match", async () => {
    const { client, calls } = db({ data: [{ id: "r1", customer: "Acme" }] });
    expect(await findSimilarRfq(client, row)).toEqual({ id: "r1", customer: "Acme" });
    expect(calls.find((c) => c[1] === "email")?.[2]).toBe("a\\_b@x.test");
    expect(calls.find((c) => c[1] === "description")?.[2]).toBe("RFQ 100\\%%");
  });
  it("names one still in play before one marked as lost, and says so when all were lost", async () => {
    const lost = { id: "r1", customer: "Acme", status: "lost" };
    expect(await findSimilarRfq(db({ data: [lost, { id: "r2", customer: "Acme", status: "new" }] }).client, row)).toEqual({ id: "r2", customer: "Acme" });
    expect(await findSimilarRfq(db({ data: [lost] }).client, row)).toEqual({ id: "r1", customer: "Acme", lost: true });
  });
  it("none when nothing matches, the mail already has an RFQ, or the read fails", async () => {
    expect(await findSimilarRfq(db({ data: [] }).client, row)).toBeNull();
    expect(await findSimilarRfq(db({ data: [{ id: "r1" }] }).client, { ...row, rfqId: "r0" })).toBeNull();
    expect(await findSimilarRfq(db({ error: { code: "x" } }).client, row)).toBeNull();
    expect(await findSimilarRfq(db("throw").client, row)).toBeNull();
  });
});
