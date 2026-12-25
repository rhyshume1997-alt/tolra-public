// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shell): the number waiting in Needs Approval (lib/approval-count, lib/shared-count), shared by everything that shows it.
 * Proves: several places make one read of each count, with the queue's own rule; a failed read shows no number, never 0, and never takes a known
 * one away; an older answer never replaces a newer number; another company or person never sees the last one's; only admin and office ask.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = { count: number | null; error: { code?: string; message: string } | null };
const h = vi.hoisted(() => ({
  profile: { id: "person-a", organization_id: "company-a" } as { id: string; organization_id: string } | null,
  role: "admin",
  reads: [] as Array<{ table: string; filters: string[]; answer: (value: { count: number | null; error: { code?: string; message: string } | null }) => void; fail: (error: Error) => void }>,
}));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: h.profile, activeRole: h.role }) }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: (table: string) => {
      const filters: string[] = [];
      const pending = new Promise<Answer>((answer, fail) => { h.reads.push({ table, filters, answer, fail }); });
      const chain: Record<string, unknown> = { then: pending.then.bind(pending) };
      for (const name of ["select", "eq", "in", "or", "is", "not", "neq"]) chain[name] = (...args: unknown[]) => { filters.push(`${name}:${JSON.stringify(args)}`); return chain; };
      return chain;
    },
  },
}));

import { APPROVAL_COUNT_EVENT, useApprovalCount, usePendingReopenCount } from "@/lib/approval-count";
import { awaitingApproval } from "@/lib/approval-queue";
import { forgetKeptLists } from "@/lib/kept-lists";
import { REOPEN_COUNT_EVENT } from "@/lib/reopen-sign-off";
import { COUNT_FRESH_MS, createSharedCount } from "@/lib/shared-count";

let host: HTMLDivElement;
let root: Root;
const Menu = () => createElement("p", null, `${useApprovalCount() ?? "?"}/${usePendingReopenCount() ?? "?"}`);
const show = (menus = 1) => act(async () => root.render(createElement("div", null, ...Array.from({ length: menus }, (_, key) => createElement(Menu, { key })))));
const texts = () => Array.from(host.querySelectorAll("p")).map((p) => p.textContent);
const readsOf = (table: string) => h.reads.filter((read) => read.table === table);
/** What the queue page sends when it has read, or changed, its list. */
const queueSays = (count: number, owner = "company-a:person-a") => act(async () => { window.dispatchEvent(new CustomEvent(APPROVAL_COUNT_EVENT, { detail: { owner, count } })); });
const answer = (table: string, index: number, value: Partial<Answer>) => act(async () => readsOf(table)[index].answer({ count: null, error: null, ...value }));

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h, { profile: { id: "person-a", organization_id: "company-a" }, role: "admin", reads: [] });
  forgetKeptLists();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); forgetKeptLists(); });

describe("the counts on the screen", () => {
  it("both menus share one read of each count, made with the queue's own filter", async () => {
    await show(2);
    expect(texts()).toEqual(["?/?", "?/?"]);
    expect(readsOf("email_history")).toHaveLength(1);
    expect(readsOf("reopen_requests")).toHaveLength(1);
    const expected: string[] = [];
    const recorder: Record<string, unknown> = {};
    for (const name of ["select", "eq", "in", "or", "is", "not", "neq"]) recorder[name] = (...args: unknown[]) => { expected.push(`${name}:${JSON.stringify(args)}`); return recorder; };
    awaitingApproval((recorder as { select: (...args: unknown[]) => never }).select("*", { count: "exact", head: true }));
    // The rule holds the time it was made; the rest is compared as it is.
    const untimed = (filters: string[]) => filters.map((filter) => filter.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/, "now"));
    expect(untimed(readsOf("email_history")[0].filters)).toEqual(untimed(expected));
    await answer("email_history", 0, { count: 4 });
    await answer("reopen_requests", 0, { count: 0 });
    expect(texts()).toEqual(["4/0", "4/0"]);
  });

  it("a menu opened soon after shows the number at once and asks nothing", async () => {
    await show(1);
    await answer("email_history", 0, { count: 4 });
    await answer("reopen_requests", 0, { count: 1 });
    await show(2);
    expect(texts()).toEqual(["4/1", "4/1"]);
    expect(h.reads).toHaveLength(2);
  });

  it("a failed read shows no number, never 0, and leaves a known one alone", async () => {
    await show();
    await answer("email_history", 0, { error: { message: "timeout" } });
    await answer("reopen_requests", 0, { error: { message: "timeout" } });
    expect(texts()).toEqual(["?/?"]);
    await queueSays(3);
    await act(async () => { window.dispatchEvent(new Event(REOPEN_COUNT_EVENT)); });
    await answer("reopen_requests", 1, { count: 2 });
    expect(texts()).toEqual(["3/2"]);
    await act(async () => { window.dispatchEvent(new Event(REOPEN_COUNT_EVENT)); });
    await act(async () => readsOf("reopen_requests")[2].fail(new Error("offline")));
    expect(texts()).toEqual(["3/2"]);
  });

  it("the queue page's own count is right at once, and the menu's older read that answers later is dropped", async () => {
    await show();
    await queueSays(1);
    await answer("email_history", 0, { count: 9 });
    expect(texts()[0]).toBe("1/?");
    await queueSays(2);
    expect(texts()[0]).toBe("2/?");
  });

  it("the queue's count for one person or company is never shown to the next one, however late it comes", async () => {
    await show();
    for (const next of [{ id: "person-b", organization_id: "company-a" }, { id: "person-a", organization_id: "company-b" }]) {
      forgetKeptLists();
      h.profile = next;
      await show();
      await queueSays(7);
      expect(texts()).toEqual(["?/?"]);
      await queueSays(3, `${next.organization_id}:${next.id}`);
      expect(texts()).toEqual(["3/?"]);
    }
  });

  it("another company: the last company's number is gone at once, its late answer is ignored, and a fresh read is made", async () => {
    await show();
    await answer("reopen_requests", 0, { count: 7 });
    h.profile = { id: "person-a", organization_id: "company-b" };
    await show();
    expect(texts()).toEqual(["?/?"]);
    await answer("email_history", 0, { count: 5 });
    expect(texts()).toEqual(["?/?"]);
    await answer("email_history", 1, { count: 2 });
    expect(texts()).toEqual(["2/?"]);
  });

  it("signing out forgets it, and nothing can be handed over while nobody is known", async () => {
    await show();
    await answer("email_history", 0, { count: 5 });
    await act(async () => { forgetKeptLists(); });
    await queueSays(5);
    expect(texts()).toEqual(["?/?"]);
  });

  it.each(["workshop", "viewer"])("%s asks nothing and is shown nothing, even when a number is known", async (role) => {
    await show();
    await answer("email_history", 0, { count: 5 });
    h.role = role;
    const before = h.reads.length;
    await show();
    expect(texts()).toEqual(["?/?"]);
    expect(h.reads).toHaveLength(before);
  });

  it("a database without the reopen table (113) counts no reopens", async () => {
    await show();
    await answer("reopen_requests", 0, { error: { code: "42P01", message: 'relation "reopen_requests" does not exist' } });
    expect(texts()).toEqual(["?/0"]);
  });
});

describe("lib/shared-count", () => {
  it("asks again only when the answer is old, and a number that is not one is ignored", async () => {
    let now = 0;
    const read = vi.fn(async () => 1);
    const count = createSharedCount(read, () => now);
    count.publish("a", 5);
    count.ask("a");
    await vi.waitFor(() => expect(count.get("a")).toBe(1));
    now = COUNT_FRESH_MS - 1;
    count.ask("a");
    expect(read).toHaveBeenCalledTimes(1);
    for (const wrong of [NaN, -1, "3", null, undefined]) count.publish("a", wrong);
    count.publish("b", 9);
    expect(count.get("a")).toBe(1);
    now = COUNT_FRESH_MS;
    count.ask("a");
    expect(read).toHaveBeenCalledTimes(2);
    expect(count.get("b")).toBeNull();
    expect(count.get(null)).toBeNull();
  });
});
