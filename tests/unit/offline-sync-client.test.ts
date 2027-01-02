// @vitest-environment jsdom
// The delayed replay engine must never outlive the shell or send a retry under a changed scope.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { syncNow, useOfflineSync } from "@/lib/offline/sync-client";

const mocks = vi.hoisted(() => ({ stop: vi.fn(), start: vi.fn(), run: vi.fn(), scope: vi.fn() }));
vi.mock("@/lib/offline/scope", () => ({ offlineScope: mocks.scope }));
vi.mock("@/lib/offline/sync", () => ({ startOfflineSync: mocks.start, syncNow: mocks.run }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  mocks.start.mockReturnValue(mocks.stop);
  mocks.scope.mockReturnValue({ userId: "one", orgId: "first" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
function mount() {
  function Shell() { useOfflineSync(); return null; }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Shell)));
  return () => act(() => root.unmount());
}

it("delays background replay, starts once and cleans up", async () => {
  const unmount = mount();
  await vi.advanceTimersByTimeAsync(1999);
  expect(mocks.start).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await vi.dynamicImportSettled();
  window.dispatchEvent(new Event("online"));
  unmount();
  expect(mocks.start).toHaveBeenCalledOnce();
  expect(mocks.stop).toHaveBeenCalledOnce();
});

it("does not attach a loop after the shell is gone", async () => {
  const unmount = mount();
  window.dispatchEvent(new Event("online"));
  unmount();
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(3000);
  expect(mocks.start).not.toHaveBeenCalled();
});

it("runs manual retry immediately but abandons it on company change", async () => {
  await syncNow();
  expect(mocks.run).toHaveBeenCalledOnce();
  const retry = syncNow();
  mocks.scope.mockReturnValue({ userId: "one", orgId: "second" });
  expect(await retry).toBeNull();
  expect(mocks.run).toHaveBeenCalledOnce();
});
