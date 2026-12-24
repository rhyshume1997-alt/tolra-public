/**
 * BOUNDARY (module 3, RFQ): Mark as lost and Put back (lib/rfq-lost). Inputs: made-up RFQs behind a stand-in client that applies the
 * filters it is given. Output: pass / fail only. Must not change: a row that is not as the person saw it is never written, only the
 * status is written, and only the quotes and rfqs tables are touched (no e-mail, no server route).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { type RfqLostDb, canMarkLost, canPutBack, moveRfq, rfqMoveWords } from "@/lib/rfq-lost";

type Row = { id: string; status: string | null; updated_at: string };
const T0 = "2026-12-01T09:00:00.123456+00:00";
const T1 = "2026-12-02T09:00:00.654321+00:00";

function fakeDb(rows: Row[], quotes: { id: string; rfq_id: string }[] = [], fails?: "quotes" | "rfqs") {
  const writes: unknown[] = [];
  const tables = new Set<string>();
  const db = {
    from(table: string) {
      tables.add(table);
      const chain = (source: Record<string, unknown>[], values?: { status: string }) => {
        let found = source;
        const self: Record<string, unknown> = {
          select: () => self, limit: () => self,
          eq: (column: string, value: string) => { found = found.filter((row) => row[column] === value); return self; },
          is: (column: string, value: null) => { found = found.filter((row) => row[column] === value); return self; },
          then: (resolve: (answer: unknown) => void) => {
            if (fails === table) return resolve({ data: null, error: new Error("boom") });
            if (values) for (const row of found) { writes.push(values); Object.assign(row, values, { updated_at: T1 }); }
            resolve({ data: found.map((row) => ({ ...row })), error: null });
          },
        };
        return self;
      };
      return {
        select: () => chain(table === "quotes" ? quotes : rows),
        update: (values: { status: string }) => chain(rows, values),
      };
    },
  } as unknown as RfqLostDb;
  return { db, writes, tables };
}

describe("who has which button", () => {
  it("Mark as lost: outstanding with no quote; Put back: marked as lost with no quote; an RFQ with a quote has neither", () => {
    for (const status of ["new", "clarification", "ready"]) expect([canMarkLost({ status }, undefined), canPutBack({ status }, undefined)], status).toEqual([true, false]);
    expect([canMarkLost({ status: "lost" }, undefined), canPutBack({ status: "lost" }, undefined)]).toEqual([false, true]);
    // A status this version doesn't know is never moved, as with "Move to".
    expect([canMarkLost({ status: "on_hold" }, undefined), canPutBack({ status: "on_hold" }, undefined)]).toEqual([false, false]);
    expect([canMarkLost({ status: "quoted" }, undefined), canPutBack({ status: "quoted" }, undefined)]).toEqual([false, false]);
    for (const quote of ["draft", "sent", "accepted", "rejected"]) for (const status of ["new", "lost"]) {
      expect([canMarkLost({ status }, { ref: "QUO-1", status: quote }), canPutBack({ status }, { ref: "QUO-1", status: quote })], `${status} ${quote}`).toEqual([false, false]);
    }
  });
});

describe("moveRfq", () => {
  it("marks each kind of outstanding RFQ as lost: one write, the status only, on that RFQ only", async () => {
    for (const status of ["new", "clarification", "ready"]) {
      const rows = [{ id: "r1", status, updated_at: T0 }, { id: "r2", status, updated_at: T0 }];
      const { db, writes, tables } = fakeDb(rows);
      expect(await moveRfq(db, { id: "r1", status, stored: { status, updatedAt: T0 } }, "lost")).toEqual({ saved: true, status: "lost", updatedAt: T1 });
      expect(writes).toEqual([{ status: "lost" }]);
      expect(rows[1].status).toBe(status);
      expect([...tables].sort()).toEqual(["quotes", "rfqs"]);
    }
  });
  it("a blank status is New, so it can be marked too", async () => {
    for (const status of [null, ""]) {
      const { db } = fakeDb([{ id: "r1", status, updated_at: T0 }]);
      expect(await moveRfq(db, { id: "r1", status: "new", stored: { status, updatedAt: T0 } }, "lost")).toMatchObject({ saved: true });
      const moved = fakeDb([{ id: "r1", status, updated_at: T1 }]);
      expect(await moveRfq(moved.db, { id: "r1", status: "new", stored: { status, updatedAt: T0 } }, "lost")).toEqual({ saved: false, reason: "changed" });
      expect(moved.writes).toEqual([]);
    }
  });
  it("puts a lost one back to New", async () => {
    const { db, writes } = fakeDb([{ id: "r1", status: "lost", updated_at: T0 }]);
    expect(await moveRfq(db, { id: "r1", status: "lost", stored: { status: "lost", updatedAt: T0 } }, "new")).toEqual({ saved: true, status: "new", updatedAt: T1 });
    expect(writes).toEqual([{ status: "new" }]);
  });
  it("saves nothing when the row moved on, was edited since, is gone, or isn't one this person may change (no row comes back)", async () => {
    const seen = { id: "r1", status: "new", stored: { status: "new", updatedAt: T0 } };
    for (const rows of [[{ id: "r1", status: "ready", updated_at: T0 }], [{ id: "r1", status: "new", updated_at: T1 }], []]) {
      const { db, writes } = fakeDb(rows);
      expect(await moveRfq(db, seen, "lost")).toEqual({ saved: false, reason: "changed" });
      expect(writes).toEqual([]);
    }
    const back = fakeDb([{ id: "r1", status: "ready", updated_at: T1 }]);
    expect(await moveRfq(back.db, { id: "r1", status: "lost", stored: { status: "lost", updatedAt: T0 } }, "new")).toEqual({ saved: false, reason: "changed" });
    expect(back.writes).toEqual([]);
  });
  it("pressed again after the first answer was lost: it is already there, so it says saved and writes nothing more", async () => {
    for (const [from, to] of [["new", "lost"], ["lost", "new"]] as const) {
      const { db, writes } = fakeDb([{ id: "r1", status: to, updated_at: T1 }]);
      expect(await moveRfq(db, { id: "r1", status: from, stored: { status: from, updatedAt: T0 } }, to)).toEqual({ saved: true, status: to, updatedAt: T1 });
      expect(writes).toEqual([]);
    }
  });
  it("after a change made on this screen (no stored row) the status is still checked", async () => {
    const ok = fakeDb([{ id: "r1", status: "clarification", updated_at: T1 }]);
    expect(await moveRfq(ok.db, { id: "r1", status: "clarification" }, "lost")).toMatchObject({ saved: true });
    const no = fakeDb([{ id: "r1", status: "ready", updated_at: T1 }]);
    expect(await moveRfq(no.db, { id: "r1", status: "clarification" }, "lost")).toEqual({ saved: false, reason: "changed" });
  });
  it("a quote made since the list loaded: nothing is written, either way", async () => {
    for (const [status, to] of [["new", "lost"], ["lost", "new"]] as const) {
      const { db, writes } = fakeDb([{ id: "r1", status, updated_at: T0 }], [{ id: "q1", rfq_id: "r1" }]);
      expect(await moveRfq(db, { id: "r1", status, stored: { status, updatedAt: T0 } }, to)).toEqual({ saved: false, reason: "quoted" });
      expect(writes).toEqual([]);
    }
  });
  it("never moves the wrong way: a quoted or already lost RFQ is not marked, one that isn't lost is not put back", async () => {
    for (const [status, to] of [["quoted", "lost"], ["lost", "lost"], ["ready", "new"]] as const) {
      const { db, writes, tables } = fakeDb([{ id: "r1", status, updated_at: T0 }]);
      expect(await moveRfq(db, { id: "r1", status, stored: { status, updatedAt: T0 } }, to)).toEqual({ saved: false, reason: "changed" });
      expect([writes, [...tables]]).toEqual([[], []]);
    }
  });
  it("a failed read or write throws the database's error, and a failed quote check writes nothing", async () => {
    for (const table of ["quotes", "rfqs"] as const) {
      const { db, writes } = fakeDb([{ id: "r1", status: "new", updated_at: T0 }], [], table);
      await expect(moveRfq(db, { id: "r1", status: "new", stored: { status: "new", updatedAt: T0 } }, "lost")).rejects.toThrow("boom");
      expect(writes).toEqual([]);
    }
  });
});

describe("the words", () => {
  it("say what happened, and plainly when it wasn't saved", () => {
    expect(rfqMoveWords({ saved: true, status: "lost" }, "lost", "Example Ltd")).toBe("Example Ltd: marked as lost. It's under Lost if you need it back.");
    expect(rfqMoveWords({ saved: true, status: "new" }, "new", " ")).toBe("This RFQ: put back. It's under Outstanding as New.");
    expect(rfqMoveWords({ saved: false, reason: "quoted" }, "lost", "Example Ltd")).toMatch(/^Not saved\. This RFQ has a quote now/);
    expect(rfqMoveWords({ saved: false, reason: "changed" }, "new", "Example Ltd")).toMatch(/^Not saved\. .*changed or removed/);
  });
  it("the write has no .or() filter: the database's API would apply it to the changed row too and report a saved change as not saved", () => {
    expect(readFileSync(path.resolve(__dirname, "../../lib/rfq-lost.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/\.or\(/);
  });
  it("neither file can send an e-mail or call a server route", () => {
    for (const file of ["lib/rfq-lost.ts", "components/rfq/mark-lost.tsx"]) {
      expect(readFileSync(path.resolve(__dirname, "../..", file), "utf8"), file).not.toMatch(/fetch\(|\/api\/|mailto:|\.rpc\(/);
    }
  });
});
