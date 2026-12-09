// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SETUP_STEPS } from "@/lib/company-setup/progress";
import { savedMessage, setupSplit } from "@/lib/company-setup/view";

const state = vi.hoisted(() => ({ org: "company-a", reads: vi.fn(), writes: vi.fn() }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: { organization_id: state.org }, activeRole: "admin", session: { organization_id: state.org, support: false, read_only: false } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/settings" }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/company-setup/progress", async (original) => ({ ...(await original<object>()), readSetupProgress: (...a: unknown[]) => state.reads(...a), writeSetupProgress: (...a: unknown[]) => state.writes(...a) }));
import { CompanySetupGuide } from "@/components/company-setup-guide";

let host: HTMLDivElement;
let root: Root;
const ids = SETUP_STEPS.map((s) => s.id);
const allBut = (n: number) => Object.fromEntries(ids.slice(0, ids.length - n).map((id) => [id, true]));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.org = "company-a";
  state.reads.mockReset().mockResolvedValue({});
  state.writes.mockReset().mockResolvedValue(undefined);
  host = document.createElement("div"); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
const render = () => act(async () => root.render(createElement(CompanySetupGuide)));
const openBoxes = () => [...host.querySelectorAll<HTMLInputElement>("ol input[type=checkbox]")];
const text = () => host.textContent ?? "";

it("ticking a step saves it, shows Step done, collapses it from the default list and updates the counter at once", async () => {
  await render();
  expect(text()).toContain("0 of 9 reviewed"); expect(openBoxes()).toHaveLength(9);
  await act(async () => openBoxes()[0].click());
  expect(state.writes).toHaveBeenCalledWith({}, "company-a", "company", true);
  expect(host.querySelector('[data-testid="setup-confirmed"]')?.textContent).toBe("Step done: Company details.");
  expect(text()).toContain("1 of 9 reviewed"); expect(openBoxes()).toHaveLength(8);
  expect(host.querySelector('[data-testid="setup-done-steps"] summary')?.textContent).toBe("Done (1)");
});

it("progress saved earlier is kept after a refresh: done steps stay collapsed", async () => {
  state.reads.mockResolvedValue(allBut(6));
  await render();
  expect(text()).toContain("3 of 9 reviewed"); expect(openBoxes()).toHaveLength(6);
});

it("the last tick hides the panel with 'Company setup review complete' and leaves a Show set-up steps link", async () => {
  state.reads.mockResolvedValue(allBut(1));
  await render();
  await act(async () => openBoxes()[0].click());
  expect(host.querySelector('[data-testid="setup-complete"]')).not.toBeNull();
  expect(text()).toContain("Company setup review complete."); expect(text()).toContain("Show set-up steps");
  expect(host.querySelector("section")).toBeNull();
});

it("an all-done company opens complete, and Show set-up steps brings the steps back where a person can untick to reopen one", async () => {
  state.reads.mockResolvedValue(allBut(0));
  await render();
  expect(text()).toContain("Company setup review complete.");
  await act(async () => (host.querySelector('[data-testid="setup-complete"] button') as HTMLButtonElement).click());
  const done = host.querySelector<HTMLInputElement>('[data-testid="setup-done-steps"] input[type=checkbox]')!;
  await act(async () => done.click());
  expect(state.writes).toHaveBeenCalledWith({}, "company-a", "company", false);
  expect(text()).toContain("8 of 9 reviewed"); expect(openBoxes()).toHaveLength(1);
  expect(host.querySelector('[data-testid="setup-confirmed"]')?.textContent).toBe("Company details is open again.");
});

it("a failed save keeps the old state and shows an error, never a confirmation", async () => {
  state.writes.mockRejectedValue(new Error("Could not save setup progress. Try again."));
  await render();
  await act(async () => openBoxes()[0].click());
  expect(host.querySelector('[data-testid="setup-confirmed"]')).toBeNull();
  expect(host.querySelector('[data-testid="setup-error"]')?.textContent).toContain("Could not save");
  expect(text()).toContain("0 of 9 reviewed"); expect(openBoxes()).toHaveLength(9);
});

it("each company reads and writes only its own progress (company B is not company A)", async () => {
  state.reads.mockImplementation(async (_db: unknown, org: string) => (org === "company-a" ? allBut(0) : {}));
  await render();
  expect(text()).toContain("Company setup review complete.");
  state.org = "company-b";
  await render();
  expect(state.reads.mock.calls.map((c) => c[1])).toContain("company-b");
  expect(text()).toContain("0 of 9 reviewed");
  await act(async () => openBoxes()[1].click());
  expect(state.writes).toHaveBeenLastCalledWith({}, "company-b", "branding", true);
});

it("the pure helpers: split, counts and messages", () => {
  const s = setupSplit({ company: true, hours: true, ai: false });
  expect(s.count).toBe(2); expect(s.open).toHaveLength(7); expect(s.complete).toBe(false);
  expect(savedMessage("hours", true, false)).toBe("Step done: Working hours.");
  expect(savedMessage("import", true, true)).toBe("Company setup review complete.");
});
