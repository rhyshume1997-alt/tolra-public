// @vitest-environment jsdom
/**
 * BOUNDARY (Tooly, scripted tours): the tour is downloaded only when it is about to show (components/tooly/tour/tour-host.tsx).
 * Proves, with the real tour: nobody who has seen it, no viewer and nobody with the emergency switch off downloads it; a person who has not seen it
 * gets it from step 1; a replay asked for downloads it and starts it at once; a tour that was running when Settings reloaded goes on where it was;
 * a download that fails shows nothing and can be asked for again; the shell mounts this and the menu holds none of the tour's words.
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = { role: "office" as string, done: false, reloaded: false };
vi.mock("@/lib/full-document-load", async (original) => ({ ...(await original<object>()), consumeBoundaryReload: () => { const was = state.reloaded; state.reloaded = false; return was; } }));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ user: { id: "u1", user_metadata: {} }, activeRole: state.role, hiddenSections: [] as string[] }) }));
vi.mock("@/lib/org-settings", () => ({ useOrgSettings: () => ({ hiddenNav: [] as string[] }) }));
vi.mock("@/lib/view-mode", () => ({ useIsWide: () => true }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/auth/tour-flag", () => ({ isTourDone: () => state.done, markTourDone: () => { state.done = true; } }));

import { AdminTour as Tour } from "@/components/tooly/tour/admin-tour";
import { AdminTour as Host } from "@/components/tooly/tour/tour-host";
import { requestTourReplay, tourReplayAvailable } from "@/components/tooly/tour/tour-replay";
import { readTourResume, writeTourResume } from "@/components/tooly/tour/tour-resume";

let host: HTMLDivElement;
let root: Root;
const load = vi.fn(async () => Tour);
const show = (envOn = true) => act(async () => { root.render(createElement(Host, { envOn, load })); });
const count = () => host.querySelector('[data-testid="tooly-tour-count"]')?.textContent ?? null;
const press = (id: string) => act(async () => { (host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement).click(); });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(state, { role: "office", done: false, reloaded: false });
  window.sessionStorage.clear();
  load.mockReset().mockImplementation(async () => Tour);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it("downloads nothing for a person who has seen it, a viewer, or with the emergency switch off", async () => {
  await show(false);
  expect(tourReplayAvailable()).toBe(false);
  state.done = true;
  await show();
  expect(tourReplayAvailable()).toBe(true);
  state.role = "viewer";
  await show();
  expect(tourReplayAvailable()).toBe(false);
  expect(load).not.toHaveBeenCalled();
  expect(host.textContent).toBe("");
});

it("opens by itself from step 1 for a person who has not seen it", async () => {
  await show();
  expect(count()).toBe("Step 1 of 17");
  expect(load).toHaveBeenCalledTimes(1);
  expect(tourReplayAvailable()).toBe(false);
});

it("a replay downloads the tour, starts at step 1, and can be asked for again afterwards without another download", async () => {
  state.done = true;
  await show();
  await act(async () => { expect(requestTourReplay()).toBe(true); });
  expect(count()).toBe("Step 1 of 17");
  await press("tooly-tour-next");
  await press("tooly-tour-stop");
  expect(count()).toBeNull();
  await act(async () => { expect(requestTourReplay()).toBe(true); });
  expect(count()).toBe("Step 1 of 17");
  expect(load).toHaveBeenCalledTimes(1);
});

it("goes on where it was after the Settings page's own reload, for a first tour and a replay", async () => {
  writeTourResume({ index: 4, replay: false });
  state.reloaded = true;
  await show();
  expect(count()).toBe("Step 5 of 17");
  await act(async () => root.unmount());
  root = createRoot(host);
  state.done = true;
  writeTourResume({ index: 2, replay: true });
  state.reloaded = true;
  await show();
  expect(count()).toBe("Step 3 of 17");
});

it("a step kept by a tour that has since been finished is dropped and downloads nothing", async () => {
  state.done = true;
  writeTourResume({ index: 4, replay: false });
  await show();
  expect(load).not.toHaveBeenCalled();
  state.reloaded = true;
  expect(readTourResume()).toBeNull();
});

it("a download that fails shows nothing, and the replay can be asked for again", async () => {
  state.done = true;
  load.mockRejectedValueOnce(new Error("offline"));
  await show();
  await act(async () => { requestTourReplay(); });
  expect(host.textContent).toBe("");
  expect(tourReplayAvailable()).toBe(true);
  await act(async () => { requestTourReplay(); });
  expect(count()).toBe("Step 1 of 17");
});

it("the shell mounts the host, and the host holds none of the tour itself", () => {
  expect(readFileSync("components/dashboard-shell.tsx", "utf8")).toContain('import { AdminTour } from "@/components/tooly/tour/tour-host";');
  const source = readFileSync("components/tooly/tour/tour-host.tsx", "utf8");
  expect(source).toContain('import("@/components/tooly/tour/admin-tour")');
  expect(source).not.toMatch(/from "@\/components\/tooly\/tour\/(admin-tour|tour-plan|tour-steps|role-tour-steps|tour-notes|tour-stage)"/);
});
