// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shell): the set-up card reads its progress only on the four pages that show it (components/company-setup-guide.tsx).
 * Proves: no read on any other page; one read for the four of them, and none again on coming back; another company is read afresh and never shows
 * the last one's ticks; a failed read shows its message, never an empty list, and is tried again on the next visit; until the answer
 * is in nothing can be ticked and no count is given, whatever is drawn in its place.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ org: "company-a", path: "/dashboard", reads: vi.fn() }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: { id: "sam", organization_id: state.org }, activeRole: "admin", session: { organization_id: state.org, support: false, read_only: false } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => state.path }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/company-setup/progress", async (original) => ({ ...(await original<object>()), readSetupProgress: (...a: unknown[]) => state.reads(...a) }));
import { CompanySetupGuide } from "@/components/company-setup-guide";
import { SETUP_STEPS } from "@/lib/company-setup/progress";
import { keepRoom, roomFor } from "@/components/ui/held-room";

let host: HTMLDivElement;
let root: Root;
const visit = (path: string) => act(async () => { state.path = path; root.render(createElement(CompanySetupGuide)); });
const text = () => host.textContent ?? "";
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(state, { org: "company-a", path: "/dashboard" });
  window.localStorage.clear();
  state.reads.mockReset().mockResolvedValue({ company: true });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.restoreAllMocks(); });

it("nothing is read on the pages that do not show it, and once for the four that do", async () => {
  for (const path of ["/dashboard", "/quotes", "/jobs", "/admin/activity"]) await visit(path);
  expect(state.reads).not.toHaveBeenCalled();
  expect(text()).toBe("");
  for (const path of ["/settings", "/admin/users", "/dashboard", "/admin/integrations", "/admin/data"]) await visit(path);
  expect(state.reads).toHaveBeenCalledTimes(1);
  expect(text()).toContain("1 of 9 reviewed");
});

it("another company is read afresh, and the last one's ticks are never shown for it", async () => {
  await visit("/settings");
  let answer!: (value: object) => void;
  state.reads.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  state.org = "company-b";
  await visit("/settings");
  expect(state.reads).toHaveBeenLastCalledWith({}, "company-b");
  expect(text()).not.toContain("1 of 9 reviewed");
  await act(async () => answer({}));
  expect(text()).toContain("0 of 9 reviewed");
});

it("an answer that arrives after leaving the page is not used; the next visit reads again", async () => {
  let answer!: (value: object) => void;
  state.reads.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  await visit("/settings");
  await visit("/quotes");
  await act(async () => answer({ company: true, users: true }));
  await visit("/settings");
  expect(state.reads).toHaveBeenCalledTimes(2);
  expect(text()).toContain("1 of 9 reviewed");
});

it("a failed read says so, shows no count, and is tried again on the next visit", async () => {
  state.reads.mockRejectedValueOnce(new Error("Set-up progress could not be read."));
  await visit("/settings");
  expect(text()).not.toMatch(/of 9 reviewed/);
  await visit("/quotes");
  await visit("/admin/users");
  expect(state.reads).toHaveBeenCalledTimes(2);
  expect(text()).toContain("1 of 9 reviewed");
});

/** A visit with the answer still on its way, on a device where the card was `height` tall last time (null: never seen here). */
async function whileReading(height: number | null) {
  if (height !== null) keepRoom("company-a:sam", "setup-guide", height);
  let answer!: (value: object) => void;
  state.reads.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await visit("/dashboard");
  await visit("/admin/users");
  // Whatever is drawn meanwhile, nothing can be ticked and no count is given.
  expect(host.querySelector("input")).toBeNull();
  expect(text()).not.toMatch(/\d+ of 9 reviewed/);
  return (progress: object) => act(async () => answer(progress));
}
const allDone = Object.fromEntries(SETUP_STEPS.map((step) => [step.id, true]));
const saidToBeReading = () => host.querySelector("[role=status]")?.textContent;
const room = () => host.querySelector<HTMLElement>("[data-room=setup-guide]")!;

it("first visit on a device: every step with its link is drawn, without a tick box, until the answer is in", async () => {
  const answer = await whileReading(null);
  expect(host.querySelector("section")?.getAttribute("aria-busy")).toBe("true");
  expect(saidToBeReading()).toBe("Checking what has been reviewed...");
  expect(host.querySelector("h2")?.textContent).toBe("Set up your company — … of 9 reviewed");
  expect([...host.querySelectorAll("ol a")].map((a) => a.getAttribute("href"))).toEqual(SETUP_STEPS.map((step) => step.href));
  for (const step of host.querySelectorAll("ol li")) expect(step.textContent).toContain("Checking what has been reviewed...");
  await answer({ company: true });
  expect(host.querySelector("section")?.hasAttribute("aria-busy")).toBe(false);
  expect(saidToBeReading()).toBeUndefined();
  expect(text()).not.toContain("Checking what");
  expect(host.querySelectorAll("ol input")).toHaveLength(8);
});

it("a company that has finished never sees its steps unticked: only the closed card follows", async () => {
  const answer = await whileReading(null);
  await answer(allDone);
  expect(host.querySelector('[data-testid="setup-complete"]')).not.toBeNull();
  expect(host.querySelector("section, input")).toBeNull();
});

it("a low card last time (a finished company): only its small empty room meanwhile", async () => {
  const answer = await whileReading(56);
  expect(text()).toBe("");
  expect(host.querySelector("section")).toBeNull();
  expect(room().style.minHeight).toBe("56px");
  await answer(allDone);
  expect(host.querySelector('[data-testid="setup-complete"]')).not.toBeNull();
  expect(room().style.minHeight).toBe("");
});

it("a tall card last time: its heading and introduction in the same room, and no steps", async () => {
  const answer = await whileReading(600);
  expect(room().style.minHeight).toBe("600px");
  expect(host.querySelector("section")?.getAttribute("aria-busy")).toBe("true");
  expect(saidToBeReading()).toBe("Checking what has been reviewed...");
  expect(text()).toContain("Start with your own details.");
  expect(text()).toContain("Show less");
  expect(host.querySelector("ol, li")).toBeNull();
  await answer({});
  expect(host.querySelectorAll("ol input")).toHaveLength(9);
  expect(room().style.minHeight).toBe("");
});

it("the card folded up by hand is not taken for a finished company's low one next time", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.querySelector("ol") ? 700 : 58; });
  const measured = () => act(async () => { await new Promise((done) => setTimeout(done, 40)); });
  await visit("/settings");
  await measured();
  expect(roomFor("company-a:sam", "setup-guide", 0)).toBe(700);
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Show less")!.click());
  await visit("/dashboard");
  await visit("/settings");
  await measured();
  expect(roomFor("company-a:sam", "setup-guide", 0)).toBe(700);
});
