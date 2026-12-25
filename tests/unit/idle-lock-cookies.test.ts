// @vitest-environment jsdom
/**
 * BOUNDARY (tests, module 1, Sign-in): the sign-in is off the device for good once the idle lock has decided (lib/use-idle-sign-out.ts with
 * lib/ended-sign-in-cookies.ts). The cookies are written as the auth library writes them, with its own encoding and pieces.
 * Proves: cookies written back after the wait are taken off when the page goes away and when the late sign-out settles, however it ends; a sign-in
 * made after the lock keeps its cookies, at each of those moments; and cookies that can't be read are taken off.
 */
import { createChunks, stringToBase64URL } from "@supabase/ssr";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearEndedSignIns, signInsOnDevice } from "@/lib/ended-sign-in-cookies";
import { LAST_ACTIVE_KEY } from "@/lib/session-policy";
import { useIdleSignOut } from "@/lib/use-idle-sign-out";

const h = vi.hoisted(() => ({ settle: { answer: () => undefined as void, fail: () => undefined as void }, signedOut: 0 }));
vi.mock("@/lib/supabase", () => ({
  supabase: { auth: { signOut: () => { h.signedOut += 1; return new Promise((resolve, reject) => { h.settle = { answer: () => resolve({ error: null }), fail: () => reject(new Error("no connection")) }; }); } } },
}));

const KEY = "sb-test-auth-token";
const MIN = 60_000;
/** A session as the library stores it. `refresh` tells two tokens of one sign-in apart; `long` makes it need more than one cookie. */
function session(signIn: string, refresh = 1, long = false) {
  const token = [{ alg: "HS256" }, { sub: "ann", session_id: signIn, iat: refresh }].map((part) => stringToBase64URL(JSON.stringify(part))).join(".");
  return JSON.stringify({ access_token: `${token}.signature`, refresh_token: `r${refresh}`, user: { id: "ann", name: `é${"x".repeat(long ? 4000 : 0)}` } });
}
const stored = (signIn: string, refresh = 1, long = false) => `base64-${stringToBase64URL(session(signIn, refresh, long))}`;
const names = () => document.cookie.split(";").map((part) => part.split("=")[0].trim()).filter(Boolean).sort();
const clearAll = () => { for (const name of names()) document.cookie = `${name}=; Max-Age=0; path=/`; };
function write(value: string) {
  for (const name of names()) if (name.startsWith(KEY)) document.cookie = `${name}=; Max-Age=0; path=/`;
  for (const chunk of createChunks(KEY, value)) document.cookie = `${chunk.name}=${chunk.value}; path=/`;
}

const assign = vi.fn();
let root: Root;
let waits: Array<() => void> = [];
/** What this test's page does as it goes away: taken off again afterwards, so no test is helped by the page of another. */
let leaving: EventListener[] = [];
const flush = () => act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const Page = () => { useIdleSignOut("workshop", true); return null; };
const usedAgo = (minutes: number) => window.localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now() - minutes * MIN));
const open = async () => { await act(async () => { root.render(createElement(Page)); }); await flush(); };
/** Opened past the limit, and the sign-out has no answer within the wait. */
async function lock() {
  usedAgo(60);
  await open();
  await waitOver();
}
async function waitOver() {
  expect([h.signedOut, waits.length, assign.mock.calls.length]).toEqual([1, 1, 0]);
  waits[0]();
  await flush();
  expect(assign.mock.calls).toEqual([["/login?locked=1"]]);
}
const leave = () => window.dispatchEvent(new Event("pagehide"));

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  h.signedOut = 0;
  waits = [];
  leaving = [];
  assign.mockReset();
  clearAll();
  window.localStorage.clear();
  Object.defineProperty(window, "location", { configurable: true, value: { assign } });
  const wait = window.setTimeout;
  // Only the lock's own wait is held here, to be let go by hand.
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, after?: number) => { if (after === 5_000) { waits.push(run); return 0; } return wait(run, after); }) as typeof setTimeout);
  const listen = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(((name: string, run: EventListener, options?: AddEventListenerOptions) => { if (name === "pagehide") leaving.push(run); listen(name, run, options); }) as typeof window.addEventListener);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  for (const run of leaving) window.removeEventListener("pagehide", run);
  vi.restoreAllMocks();
});

const MOMENTS: Array<[string, () => void]> = [
  ["the page goes away", leave],
  ["the late sign-out is answered", () => h.settle.answer()],
  ["the late sign-out fails", () => h.settle.fail()],
];

describe("cookies written back after the wait, by a refresh that was still on its way", () => {
  it.each(MOMENTS)("are off the device once %s", async (_moment, happens) => {
    write(stored("first"));
    await lock();
    expect(names()).toEqual([]);
    write(stored("first", 2, true));
    expect(names()).toEqual([`${KEY}.0`, `${KEY}.1`]);
    happens();
    await flush();
    expect(names()).toEqual([]);
  });

  it("each time, for a person who chose to stay on the page", async () => {
    write(stored("first"));
    await lock();
    for (const refresh of [2, 3]) {
      write(stored("first", refresh));
      leave();
      expect(names()).toEqual([]);
    }
  });

  it("also when another tab had already cleared them as this page locked", async () => {
    write(stored("first"));
    usedAgo(1);
    await open();
    clearAll();
    usedAgo(60);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await flush();
    await waitOver();
    write(stored("first", 2));
    leave();
    expect(names()).toEqual([]);
  });
});

describe("a person who signed in again in another tab while this page stayed open", () => {
  it("has that sign-in ended by this page's lock too, also when the other tab had already cleared it", async () => {
    write(stored("first"));
    usedAgo(1);
    await open();
    write(stored("second"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    clearAll();
    usedAgo(60);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await flush();
    await waitOver();
    write(stored("second", 2));
    leave();
    expect(names()).toEqual([]);
  });
});

describe("a sign-in made after the lock", () => {
  it.each(MOMENTS)("keeps its cookies when %s", async (_moment, happens) => {
    write(stored("first"));
    await lock();
    const next = stored("second", 1, true);
    write(next);
    const before = document.cookie;
    happens();
    await flush();
    expect(document.cookie).toBe(before);
    expect(signInsOnDevice()).toEqual(["second"]);
  });

  it("keeps them when it is made in another tab before the wait is over", async () => {
    write(stored("first"));
    usedAgo(60);
    await open();
    write(stored("second"));
    await waitOver();
    expect(signInsOnDevice()).toEqual(["second"]);
  });
});

describe("what the cookies say", () => {
  it("a sign-in is told by its session, in one cookie or in pieces, also stored as plain JSON", () => {
    write(stored("first"));
    expect(signInsOnDevice()).toEqual(["first"]);
    write(stored("first", 2, true));
    expect(signInsOnDevice()).toEqual(["first"]);
    clearAll();
    document.cookie = `${KEY}=${encodeURIComponent(session("third"))}; path=/`;
    expect(signInsOnDevice()).toEqual(["third"]);
  });

  it("a piece left over after a gap changes nothing, and goes with the rest", () => {
    write(stored("first", 1, true));
    document.cookie = `${KEY}.7=left-over; path=/`;
    expect(signInsOnDevice()).toEqual(["first"]);
    clearEndedSignIns(new Set(["other"]));
    expect(names()).toHaveLength(3);
    clearEndedSignIns(new Set(["first"]));
    expect(names()).toEqual([]);
  });

  it.each(["", "t1", "base64-%%%", `base64-${stringToBase64URL("{}")}`, stored("")])("cookies that can't be read are taken off (%#)", (value) => {
    document.cookie = `${KEY}=${value}; path=/`;
    expect(signInsOnDevice()).toEqual([]);
    clearEndedSignIns(new Set(["first"]));
    expect(names()).toEqual([]);
  });

  it("no other cookie is touched", () => {
    document.cookie = "tolra_expired=1; path=/";
    document.cookie = `${KEY}-code-verifier=v; path=/`;
    write(stored("first"));
    document.cookie = `${KEY}-code-verifier=v; path=/`;
    clearEndedSignIns(new Set(["first"]));
    expect(names()).toEqual([`${KEY}-code-verifier`, "tolra_expired"]);
  });
});
