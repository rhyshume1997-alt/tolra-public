// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shell): what an open page redraws when nothing has happened.
 * Inputs: a page using the shared clock (lib/use-now) and the offline status (lib/offline/scope), on React in jsdom.
 * Outputs: opening draws once; a hidden tab draws nothing; "loaded live again" while already online draws nothing; a real change is drawn.
 * Must not change: going offline, coming back online and coming back to the tab are always drawn at once.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { reportOffline, useOfflineStatus } from "@/lib/offline/scope";
import { useNow } from "@/lib/use-now";

let root: Root;
let draws: string[] = [];
let tab: DocumentVisibilityState = "visible";
function Page() {
  const now = useNow();
  const status = useOfflineStatus();
  draws.push(`${now.toISOString().slice(11, 16)} ${status.offline ? "offline" : "online"}`);
  return null;
}
const show = (state: DocumentVisibilityState) => act(async () => { tab = state; document.dispatchEvent(new Event("visibilitychange")); });
const minutes = (n: number) => act(async () => { vi.advanceTimersByTime(n * 60_000); });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-10-21T08:00:00Z"));
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => tab);
  tab = "visible";
  draws = [];
  root = createRoot(document.createElement("div"));
  await act(async () => { root.render(createElement(Page)); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); reportOffline(false); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("opening draws once, then once a minute; a hidden tab draws nothing until it is looked at again", async () => {
  expect(draws).toEqual(["08:00 online"]);
  await minutes(1);
  expect(draws).toEqual(["08:00 online", "08:01 online"]);
  await show("hidden");
  await minutes(30);
  expect(draws).toHaveLength(2);
  await show("visible");
  expect(draws.slice(2)).toEqual(["08:31 online"]);
});

it("a load that finds the connection as it was draws nothing; offline and back online are drawn", async () => {
  for (let i = 0; i < 5; i += 1) await act(async () => { reportOffline(false); });
  expect(draws).toHaveLength(1);
  await act(async () => { reportOffline(true, "2026-10-21T07:55:00Z"); });
  expect(draws.at(-1)).toBe("08:00 offline");
  const drawn = draws.length;
  await act(async () => { reportOffline(true, "2026-10-21T07:55:00Z"); });
  expect(draws).toHaveLength(drawn);
  await act(async () => { reportOffline(false); });
  expect(draws.at(-1)).toBe("08:00 online");
});
