// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, shared list bulk action): components/archive-selected.tsx as an office user meets it.
 * Pins: it always asks first; the counts are exact; a second press does nothing; only confirmed records are handed back; failed ones are named;
 * records without an id are left out and said so; a page whose ticks change during the run doesn't disturb it. No network.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toasts = vi.hoisted(() => ({ success: [] as string[], error: [] as string[] }));
vi.mock("sonner", () => ({ toast: { success: (m: string) => toasts.success.push(m), error: (m: string) => toasts.error.push(m), dismiss: () => undefined } }));
vi.mock("@/lib/supabase", () => ({ supabase: null }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: "office", profile: null }) }));

import { archivePlan, ArchiveSelected, type ArchiveSelectedProps, type ArchiveSelectedRecord, labelList } from "@/components/archive-selected";
import type { ArchiveManyResult, SetArchiveMany } from "@/lib/archive";

const record = (n: number, more: Partial<ArchiveSelectedRecord> = {}): ArchiveSelectedRecord => ({ id: `id-${n}`, label: `INV-${n}`, tickKey: `ref-${n}`, phase: "done", manual: undefined, ageArchived: false, ...more });
const many = (n: number) => Array.from({ length: n }, (_, i) => record(i + 1));

let root: Root;
let answer: (result: ArchiveManyResult) => Promise<void>;
let refuse: (error: Error) => Promise<void>;
const setMany = vi.fn<SetArchiveMany>();
const onConfirmed = vi.fn();
const show = (props: Partial<ArchiveSelectedProps> = {}) => act(async () => {
  root.render(createElement(ArchiveSelected, { records: [], noun: { one: "invoice", many: "invoices" }, canManage: true, fresh: true, setMany, onConfirmed, ...props }));
});
const buttons = () => [...document.querySelectorAll("button")].map((button) => button.textContent!.trim());
const button = (name: string) => [...document.querySelectorAll("button")].find((entry) => entry.textContent!.trim() === name)!;
const press = (name: string) => act(async () => button(name).click());
const dialog = () => document.querySelector('[role="dialog"]');

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  toasts.success = []; toasts.error = [];
  onConfirmed.mockReset();
  setMany.mockReset().mockImplementation(() => new Promise((resolve, reject) => {
    answer = (result) => act(async () => resolve(result));
    refuse = (error) => act(async () => reject(error));
  }));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); });

describe("which buttons", () => {
  it("none for a role that can't archive; a dead one with nothing ticked", async () => {
    await show({ canManage: false, records: many(2) });
    expect(buttons()).toEqual([]);
    await show();
    expect(buttons()).toEqual(["Archive selected"]);
    expect(button("Archive selected").disabled).toBe(true);
  });
  it("Archive, Restore, or both with their own counts", async () => {
    await show({ records: many(2) });
    expect(buttons()).toEqual(["Archive selected (2)"]);
    await show({ records: [record(1, { phase: "archived" })] });
    expect(buttons()).toEqual(["Restore selected (1)"]);
    await show({ records: [...many(3), record(4, { phase: "archived" })] });
    expect(buttons()).toEqual(["Archive selected (3)", "Restore selected (1)"]);
    await show({ records: many(3), disabled: true });
    expect(button("Archive selected (3)").disabled).toBe(true);
  });
  it("says so when none of the ticked records has an id", async () => {
    await show({ records: [record(1, { id: undefined })] });
    expect(button("Archive selected").disabled).toBe(true);
    expect(document.body.textContent).toContain("The 1 invoice ticked can't be archived");
  });
});

describe("before this visit's archive settings are read", () => {
  it("neither Archive nor Restore can be pressed, and both say why", async () => {
    const records = [record(1), record(2, { phase: "archived", manual: "archived" })];
    await show({ records, fresh: false });
    for (const name of ["Archive selected (1)", "Restore selected (1)"]) {
      expect(button(name).disabled, name).toBe(true);
      expect(button(name).title, name).toContain("archive settings haven't loaded");
      await press(name);
    }
    expect(dialog()).toBeNull();
    await show({ records });
    expect([button("Archive selected (1)").disabled, button("Restore selected (1)").disabled, button("Restore selected (1)").title]).toEqual([false, false, ""]);
  });
  it("a dialog already open can't be confirmed either", async () => {
    await show({ records: many(1) });
    await press("Archive selected (1)");
    await show({ records: many(1), fresh: false });
    await press("Archive 1 invoice");
    expect(setMany).not.toHaveBeenCalled();
  });
});

describe("archiving", () => {
  it("asks first, with the names, where they go and what is left out; Cancel saves nothing", async () => {
    await show({ records: [...many(12), record(13, { id: null })] });
    await press("Archive selected (12)");
    expect(dialog()!.textContent).toContain("Archive 12 invoices?");
    expect(dialog()!.textContent).toContain("Nothing is deleted.");
    expect(dialog()!.textContent).toContain("Show > Archived");
    expect(dialog()!.textContent).toContain("INV-1, INV-2, INV-3, INV-4, INV-5, INV-6, INV-7, INV-8 and 4 more");
    expect(dialog()!.textContent).toContain("1 invoice ticked isn't saved as a record yet, so it is left out.");
    await press("Cancel");
    expect(dialog()).toBeNull();
    expect(setMany).not.toHaveBeenCalled();
  });

  it("runs once however often it is pressed, shows progress, can't be closed, and hands back every confirmed record", async () => {
    await show({ records: many(2) });
    await press("Archive selected (2)");
    const confirm = button("Archive 2 invoices");
    await act(async () => { confirm.click(); confirm.click(); });
    expect(setMany).toHaveBeenCalledTimes(1);
    expect(setMany.mock.calls[0][0]).toEqual([{ id: "id-1", state: "archived" }, { id: "id-2", state: "archived" }]);
    await act(async () => setMany.mock.calls[0][1]!({ done: 1, total: 2 }));
    expect(document.querySelector("progress")!.value).toBe(1);
    expect(dialog()!.textContent).toContain("Archiving 1 of 2.");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(dialog()).not.toBeNull();
    // The archived rows leave the list, and the ticks with them, while it is still running.
    await show({ records: [] });
    expect(dialog()!.textContent).toContain("Archive 2 invoices?");
    await answer({ confirmed: ["id-1", "id-2"], failed: [], firstError: null });
    expect(onConfirmed.mock.calls).toEqual([[["id-1", "id-2"], ["ref-1", "ref-2"]]]);
    expect(toasts.success).toEqual(["2 invoices archived. Nothing is deleted: see Show > Archived."]);
    expect(dialog()).toBeNull();
  });

  it("counts only the confirmed ones, names the failed ones and leaves them ticked", async () => {
    await show({ records: many(3) });
    await press("Archive selected (3)");
    await press("Archive 3 invoices");
    await answer({ confirmed: ["id-1", "id-3"], failed: ["id-2"], firstError: { code: "42501", message: "" } });
    expect(onConfirmed.mock.calls).toEqual([[["id-1", "id-3"], ["ref-1", "ref-3"]]]);
    expect(dialog()!.textContent).toContain("2 of 3 invoices archived");
    expect(dialog()!.textContent).toContain("Not archived: INV-2.");
    expect(dialog()!.textContent).toContain("You don't have permission to do that.");
    expect([toasts.success, buttons().includes("Archive 3 invoices")]).toEqual([[], false]);
    await act(async () => button("Close").click());
    expect(dialog()).toBeNull();
  });

  it("names the first several failed ones and says how many more", async () => {
    await show({ records: many(30) });
    await press("Archive selected (30)");
    await press("Archive 30 invoices");
    await answer({ confirmed: ["id-1"], failed: many(30).slice(1).map((entry) => entry.id!), firstError: { message: "no" } });
    const text = document.querySelector("[data-testid=archive-failed]")!.textContent!;
    expect(text).toBe("Not archived: INV-2, INV-3, INV-4, INV-5, INV-6, INV-7, INV-8, INV-9 and 21 more. They are still ticked, so you can try again.");
  });

  it("a run that couldn't start changes nothing and says so", async () => {
    await show({ records: many(1) });
    await press("Archive selected (1)");
    await press("Archive 1 invoice");
    await refuse(new Error("Supabase is not configured."));
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain("0 of 1 invoice archived");
  });

  it("the result still shows when the page was left part way", async () => {
    await show({ records: many(2) });
    await press("Archive selected (2)");
    await press("Archive 2 invoices");
    await act(async () => root.render(null));
    await answer({ confirmed: ["id-1"], failed: ["id-2"], firstError: new Error("x") });
    expect(toasts.error).toEqual(["1 invoice archived. 1 invoice not archived: INV-2. Couldn't change the archive state."]);
  });
});

describe("restoring", () => {
  it("chooses the state that really takes each record out of the archive", async () => {
    const records = [record(1, { phase: "archived", manual: "archived" }), record(2, { phase: "archived", manual: "archived", ageArchived: true }), record(3, { phase: "archived", ageArchived: true })];
    await show({ records });
    await press("Restore selected (3)");
    expect(dialog()!.textContent).toContain("Restore 3 invoices?");
    await press("Restore 3 invoices");
    expect(setMany.mock.calls[0][0]).toEqual([{ id: "id-1", state: "auto" }, { id: "id-2", state: "active" }, { id: "id-3", state: "active" }]);
    await answer({ confirmed: ["id-1", "id-2", "id-3"], failed: [], firstError: null });
    expect(toasts.success).toEqual(["3 invoices restored."]);
  });
});

describe("the plan and the names", () => {
  it("counts a repeated id once and uses the id as the tick key when none is given", () => {
    const plan = archivePlan([record(1, { tickKey: undefined }), record(1), record(2, { id: " " })]);
    expect(plan).toEqual({ archive: [{ id: "id-1", label: "INV-1", tickKey: "id-1", state: "archived" }], restore: [], withoutId: 1 });
  });
  it("lists the first several names and how many more", () => {
    expect(labelList(["a", "b"], 2)).toBe("a, b");
    expect(labelList(["a", "b", "c"], 2)).toBe("a, b and 1 more");
  });
});
