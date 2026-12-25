// @vitest-environment jsdom
/**
 * BOUNDARY (module 3, Quotes; also on a job and an invoice): the room kept for a customer's progress while it is read.
 * Inputs: a stand-in database that answers, fails, or isn't asked yet. Output: pass / fail only.
 * Proves: the room says nothing about any stage, nothing is read while the panel is told to wait, and a failed read leaves nothing behind.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ asked: 0, fails: false }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase", () => {
  const query: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown) => { db.asked += 1; return new Promise((done) => setTimeout(done, 5)).then(() => ok(db.fails ? { data: null, error: { message: "boom" } } : { data: { id: "q1", quote_ref: "QUO-1", status: "sent" }, error: null })); },
  };
  for (const step of ["select", "eq", "in", "limit"]) query[step] = () => query;
  // The one quote; every list is empty.
  query.maybeSingle = () => query;
  const list = { select: () => list, eq: () => list, in: () => list, limit: () => list, then: (ok: (v: unknown) => unknown) => { db.asked += 1; return Promise.resolve({ data: [], error: null }).then(ok); } };
  return { supabase: { from: (table: string) => (table === "quotes" ? query : list) }, isSupabaseConfigured: true };
});

import { CustomerProgress } from "@/components/progress/customer-progress";

let root: Root;
let host: HTMLElement;
const draw = (wait: boolean) => act(async () => root.render(createElement(CustomerProgress, { quoteId: "q1", wait })));
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)); });
const room = () => host.querySelector("[data-testid='customer-progress-room']");
const stages = () => host.querySelector("section[aria-label='Customer progress']");

beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); Object.assign(db, { asked: 0, fails: false }); host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; });

it("keeps the room, with no stage in it, and reads nothing until it may; then the stages take the room's place", async () => {
  await draw(true);
  await settle();
  expect(room()!.textContent).toBe("Customer progress");
  expect(stages()).toBeNull();
  expect(db.asked).toBe(0);
  await draw(false);
  expect(room()).not.toBeNull();
  await settle();
  expect(room()).toBeNull();
  expect(stages()!.textContent).toContain("QUO-1");
});

it("a read that failed leaves neither the room nor a stage", async () => {
  db.fails = true;
  await draw(false);
  await settle();
  expect(db.asked).toBeGreaterThan(0);
  expect(host.textContent).toBe("");
});
