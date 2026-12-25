/**
 * BOUNDARY (tests, module 1, Sign-in): a page's read made while the person is being confirmed (lib/confirmed-reads.ts), by itself.
 * Proves: it is handed over once, only after somebody was let in, only to the same person, company, view, page and question, only while it is young,
 * and every other end drops it and stops the request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));

import { CONFIRMED_READ_MS, SAME_TAP_MS, createConfirmedReads } from "@/lib/confirmed-reads";
import type { EarlyVisit, PageRead } from "@/lib/early-read";

const person = { owner: "co-a:ann", orgId: "co-a", userId: "ann", role: "admin" };
const letIn = { owner: person.owner, role: person.role };
let clock: number;
let may: boolean;
let asked: Array<{ visit: EarlyVisit; signal: AbortSignal; answer: Promise<string> }>;
let reads: ReturnType<typeof createConfirmedReads>;
let answer: () => Promise<string>;
const page: PageRead = {
  question: ({ role, params }) => (params.get("none") ? null : `figures for ${role}`),
  ask: (visit, signal) => { const mine = { visit, signal, answer: answer() }; asked.push(mine); return mine; },
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const take = (path = "/list", owner: string | null = person.owner, question = "figures for admin") => reads.take(path, owner, question);

beforeEach(() => {
  clock = 1_000;
  may = true;
  asked = [];
  answer = async () => "rows";
  reads = createConfirmedReads({ "/list": async () => page, "/other": async () => page }, () => may, () => clock);
});
afterEach(() => { reads.drop(); vi.useRealTimers(); });
const started = async (href = "/list") => { reads.start(href, person); await settled(); };

describe("a read made while the person is being confirmed", () => {
  it("is handed over once, after that person was let in", async () => {
    await started();
    expect(asked).toHaveLength(1);
    reads.settle(letIn);
    const got = take();
    expect(got).toBe(asked[0]);
    expect(await got!.answer).toBe("rows");
    expect(asked[0].signal.aborted).toBe(false);
    expect(take()).toBeNull();
  });

  it("is never handed over before, and is gone for a page that asked before", async () => {
    await started();
    expect(take()).toBeNull();
    expect(asked[0].signal.aborted).toBe(true);
    reads.settle(letIn);
    expect(take()).toBeNull();
  });

  it.each([
    ["nobody was let in", null],
    ["another person was", { owner: "co-a:bob", role: "admin" }],
    ["the person is in another company", { owner: "co-b:ann", role: "admin" }],
    ["the person works in another view", { owner: person.owner, role: "workshop" }],
    ["no company is known", { owner: null, role: "admin" }],
  ])("is stopped and thrown away when %s", async (_what, end) => {
    await started();
    reads.settle(end);
    expect(asked[0].signal.aborted).toBe(true);
    expect(take()).toBeNull();
    // A later load that does let the person in brings nothing back.
    reads.settle(letIn);
    expect(take()).toBeNull();
  });

  it.each([
    ["another page", () => take("/other")],
    ["another person", () => take("/list", "co-a:bob")],
    ["nobody", () => take("/list", null)],
    ["another question", () => take("/list", person.owner, "figures for office")],
  ])("is not for %s", async (_who, ask) => {
    await started();
    reads.settle(letIn);
    expect(ask()).toBeNull();
  });

  it("is not handed over, let go or begun while the session is ending, the company is being switched or there is no connection", async () => {
    await started();
    may = false;
    reads.settle(letIn);
    may = true;
    expect(take()).toBeNull();

    await started();
    reads.settle(letIn);
    may = false;
    expect(take()).toBeNull();
    expect(asked[1].signal.aborted).toBe(true);

    await started();
    expect(asked).toHaveLength(2);
  });

  it("waits a limited time, counted from its start, and is stopped when that is over", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    reads.start("/list", person);
    await vi.advanceTimersByTimeAsync(0);
    clock += CONFIRMED_READ_MS;
    reads.settle(letIn);
    expect(take()).toBeNull();
    reads.start("/list", person);
    await vi.advanceTimersByTimeAsync(CONFIRMED_READ_MS);
    expect(asked[1].signal.aborted).toBe(true);
  });

  it("is made once for a tap that follows it closely, and again for a later one or for another view", async () => {
    await started();
    clock += SAME_TAP_MS - 1;
    await started();
    expect(asked).toHaveLength(1);
    clock += 1;
    await started();
    expect(asked).toHaveLength(2);
    expect(asked[0].signal.aborted).toBe(true);
    reads.start("/list", { ...person, role: "office" });
    await settled();
    expect(asked.map((one) => one.visit.role)).toEqual(["admin", "admin", "office"]);
    expect(asked[1].signal.aborted).toBe(true);
  });

  it("asks nothing for a page without such a read, or one with nothing to read ahead, and leaves the one on its way alone", async () => {
    await started();
    await started("/select-role");
    await started("/toString");
    expect(asked).toHaveLength(1);
    reads.settle(letIn);
    expect(take()).toBe(asked[0]);
    await started("/list?none=1");
    expect(asked).toHaveLength(1);
  });

  it("does not begin once it was dropped while its code was still on the way", async () => {
    reads.start("/list", person);
    reads.drop();
    await settled();
    expect(asked).toHaveLength(0);
  });

  it("a failure nobody takes is nobody's error, and the page that takes it hears of it", async () => {
    answer = async () => { throw new Error("no answer"); };
    await started();
    reads.settle(letIn);
    await expect(take()!.answer).rejects.toThrow("no answer");
  });
});
