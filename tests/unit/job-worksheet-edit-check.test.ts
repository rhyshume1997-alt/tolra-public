// @vitest-environment jsdom
/** Module 2: loaded-row edit display policy and actual form controls; server guards remain independent. */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "workshop", row: { stage: "complete", inspected_at: "2026-11-01T12:00:00Z", finished_at: "2026-11-01T11:00:00Z" } as Record<string, unknown>, wait: null as Promise<void> | null, fails: false }));
vi.mock("@/lib/supabase", () => ({ supabase: null }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: h.role }) }));
vi.mock("@/lib/company", () => ({ useCompanyProfile: () => ({ profile: { name: "Worksheet test company" } }) }));
vi.mock("@/components/job-signoff", () => ({ JobSignOff: () => null }));
vi.mock("@/components/customer-signoff", () => ({ CustomerSignOff: () => null }));
vi.mock("@/components/jobs/planned-vs-actual-panel", () => ({ PlannedVsActualPanel: () => null }));
vi.mock("@/lib/job-worksheet", async (original) => {
  const actual = await original<typeof import("@/lib/job-worksheet")>();
  return { ...actual, loadWorksheet: async (job: import("@/lib/job-worksheet").WorksheetJobInfo) => {
    await h.wait;
    return h.fails ? { error: "Couldn't load the worksheet." } : { worksheet: actual.emptyWorksheet(job), version: 1, demo: false, row: h.row };
  } };
});

import { worksheetEditCheck } from "@/lib/job-worksheet";
import { JobWorksheetForm } from "@/components/job-worksheet-form";

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => { if (root) act(() => root!.unmount()); host?.remove(); root = undefined; host = undefined; });

describe("worksheet edit display check", () => {
  it.each(["admin", "office"])("%s retains editing on Complete jobs", (role) => {
    expect(worksheetEditCheck(role, { stage: "complete", inspected_at: "2026-11-01T12:00:00Z" })).toEqual({ canEdit: true, completeReadOnly: false });
  });
  it("workshop reads Complete jobs without an edit offer", () => {
    expect(worksheetEditCheck("workshop", { stage: "complete", inspected_at: "2026-11-01T12:00:00Z" })).toEqual({ canEdit: false, completeReadOnly: true });
  });
  it.each(["machining", "inspection", "rework"])("workshop can edit non-complete %s jobs", (stage) => {
    expect(worksheetEditCheck("workshop", { stage, inspected_at: null, finished_at: "2026-11-01T11:00:00Z" }).canEdit).toBe(true);
  });
  it("uses the existing flow rule: rework takes precedence over a stale inspection value", () => {
    expect(worksheetEditCheck("workshop", { stage: "rework", inspected_at: "2026-11-01T12:00:00Z" }).canEdit).toBe(true);
  });
  it.each([undefined, {}, { stage: "complete" }, { stage: "machining", inspected_at: 42 }])("unverified completion state does not offer workshop editing (%j)", (row) => {
    expect(worksheetEditCheck("workshop", row)).toEqual({ canEdit: false, completeReadOnly: false });
  });
  it.each(["viewer", "unknown", null, undefined])("%s does not gain editing", (role) => {
    expect(worksheetEditCheck(role, { stage: "machining", inspected_at: null }).canEdit).toBe(false);
  });
});

describe("worksheet form controls", () => {
  it.each([
    ["workshop", "complete", "2026-11-01T12:00:00Z", false],
    ["workshop", "machining", null, true],
    ["admin", "complete", "2026-11-01T12:00:00Z", true],
    ["office", "complete", "2026-11-01T12:00:00Z", true],
    ["viewer", "complete", "2026-11-01T12:00:00Z", false],
  ] as const)("%s on %s receives the appropriate worksheet controls", async (role, stage, inspected_at, editable) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    h.role = role; h.row = { stage, inspected_at, finished_at: null };
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => { root!.render(createElement(JobWorksheetForm, { job: { id: "job-a", job_no: "J-TEST", customer: "Test", description: "Test job" } })); });
    await vi.waitFor(() => expect(host!.textContent).not.toContain("Loading worksheet..."));
    expect([...host.querySelectorAll("button")].some((button) => button.textContent === "Save Worksheet")).toBe(editable);
    expect([...host.querySelectorAll("textarea")].every((field) => field.readOnly)).toBe(!editable);
    expect(Boolean(host.querySelector('[data-testid="worksheet-complete-readonly"]'))).toBe(role === "workshop" && Boolean(inspected_at));
    expect([...host.querySelectorAll('input[type="checkbox"]')].every((field) => (field as HTMLInputElement).disabled)).toBe(!editable);
  });
});

describe("the job's other panels, under the worksheet", () => {
  const pause = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  const open = async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => { root!.render(createElement(JobWorksheetForm, { job: { id: "job-a", job_no: "J-TEST", customer: "Test", description: "Test job" } }, createElement("p", { id: "rest" }))); });
    await pause(30);
  };
  const rest = () => Boolean(document.getElementById("rest"));
  afterEach(() => { h.wait = null; h.fails = false; });

  it("start their reads once the worksheet is in", async () => {
    let arrive = () => {};
    h.wait = new Promise((done) => { arrive = done; });
    await open();
    expect(rest()).toBe(false);
    await act(async () => arrive());
    await pause(30);
    expect(rest()).toBe(true);
  });

  it("what the page knew of the job shows at once and can't be changed until the worksheet is in", async () => {
    h.role = "admin";
    let arrive = () => {};
    h.wait = new Promise((done) => { arrive = done; });
    await open();
    const description = () => host!.querySelector("textarea")!;
    const boxes = () => [...host!.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(host!.textContent).toContain("Loading worksheet...");
    expect(description().value).toBe("Test job");
    expect(description().readOnly).toBe(true);
    expect(boxes().length).toBeGreaterThan(0);
    expect(boxes().every((box) => box.disabled)).toBe(true);
    await act(async () => arrive());
    await pause(30);
    expect(host!.textContent).not.toContain("Loading worksheet...");
    expect(description().readOnly).toBe(false);
    expect(boxes().some((box) => box.disabled)).toBe(false);
  });

  it("are there when the worksheet can't be read, and never wait long for a slow one", async () => {
    h.fails = true;
    await open();
    expect(rest()).toBe(true);
    act(() => root!.unmount());
    h.wait = new Promise(() => undefined);
    await open();
    expect(rest()).toBe(false);
    await pause(1_600);
    expect(rest()).toBe(true);
  });
});

describe("the sheet's first draw", () => {
  it("is its upper part; the comments, checklist and sign-offs follow by themselves straight after", async () => {
    // No act here: it would hand over both draws as one.
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    h.role = "admin"; h.row = { stage: "machining", inspected_at: null, finished_at: null };
    host = document.createElement("div"); document.body.append(host);
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(`${host!.textContent!.includes("Loading worksheet...")} ${host!.textContent!.includes("Comments for Improvement")}`));
    watch.observe(host, { childList: true, subtree: true });
    const own = createRoot(host);
    own.render(createElement(JobWorksheetForm, { job: { id: "job-a", job_no: "J-TEST", customer: "Test", description: "Test job" } }));
    await vi.waitFor(() => expect(host!.textContent).toContain("Comments for Improvement"));
    watch.disconnect();
    own.unmount();
    expect(seen[0]).toMatch(/ false$/);
    expect(seen.at(-1)).toMatch(/ true$/);
  });
});
