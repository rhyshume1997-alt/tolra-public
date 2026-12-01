// Boundary: how the outsourced-jobs pieces render (components/jobs/outsourced-jobs.tsx, outsourced-dialogs.tsx, supplier-picker.tsx) from a given
// context value: off renders nothing, the chip words and colours, who sees which button, the panel, the supplier picker. Server render; no browser.
import { createElement as createReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockUser = vi.hoisted(() => ({ role: "office" as string }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: mockUser.role, session: null }), useMaybeUser: () => ({ activeRole: mockUser.role, session: null }) }));
vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("@/lib/org-settings", () => ({ useOrgSettings: () => ({ hiddenNav: [], loaded: true, localOnly: false }) }));
vi.mock("@/lib/supabase-business", () => ({ fetchSuppliersFromSupabase: vi.fn(), saveSupplierToSupabase: vi.fn() }));
vi.mock("@/lib/machine-schedule", () => ({ deleteBooking: vi.fn() }));

import { SendOutForm, type SendOutFormProps } from "@/components/jobs/outsourced-dialogs";
import { OutsourcedControls, OutsourcedPanel, OutsourcedProvider, OutsourcedStatus } from "@/components/jobs/outsourced-jobs";
import { SupplierPickerView, type SupplierPickerViewProps } from "@/components/jobs/supplier-picker";
import type { OutsourcedRecord, PickerSupplier } from "@/lib/jobs/outsourced-state";
import { INERT_OUTSOURCED, type OutsourcedJobsValue } from "@/lib/jobs/use-outsourced-jobs";

/** createElement with the component types loosened (the pieces take children; a test passes them as the third argument). */
const createElement = (type: unknown, props?: unknown, ...children: ReactNode[]) => createReactElement(type as never, props as never, ...children);

const rec = (over: Partial<OutsourcedRecord> = {}): OutsourcedRecord => ({
  jobId: "job-1", state: "in_progress", supplierId: "s1", supplierName: "ACME Plating", dueBack: "2026-12-02", markedAt: "2026-11-30T09:00:00Z", sentOutAt: "2026-12-01T09:00:00Z", backInAt: null, ...over,
});

function ready(records: OutsourcedRecord[], over: Partial<OutsourcedJobsValue> = {}, jobs: Record<string, { finished_at?: string | null }> = {}): OutsourcedJobsValue {
  const map = new Map(records.map((r) => [r.jobId, r]));
  return {
    ...INERT_OUTSOURCED, availability: "ready", canManage: true, today: "2026-12-01",
    record: (id) => map.get(id), has: (id) => map.has(id),
    replacesStatus: (id) => Boolean(map.get(id)) && map.get(id)!.state !== "complete" && !jobs[id]?.finished_at,
    ...over,
  };
}
const html = (value: OutsourcedJobsValue, child: ReactNode) => renderToStaticMarkup(createElement(OutsourcedProvider, { value }, child));
const normal = createElement("span", { "data-testid": "normal-status" }, "Not started");

beforeEach(() => { mockUser.role = "office"; });

describe("switch off, or the database update not applied: nothing renders", () => {
  it.each(["off", "loading", "unavailable"] as const)("%s", (availability) => {
    const value = { ...INERT_OUTSOURCED, availability };
    expect(html(value, createElement(OutsourcedStatus, { jobId: "job-1" }, normal))).toBe('<span data-testid="normal-status">Not started</span>');
    expect(html(value, createElement(OutsourcedControls, { job: { id: "job-1", job_no: "J-1" } }))).toBe("");
    expect(html(value, createElement(OutsourcedPanel))).toBe("");
  });
  it("works with no provider at all (the inert default)", () => {
    expect(renderToStaticMarkup(createElement(OutsourcedStatus, { jobId: "job-1" }, normal))).toBe('<span data-testid="normal-status">Not started</span>');
    expect(renderToStaticMarkup(createElement(OutsourcedControls, { job: { id: "job-1", job_no: "J-1" } }))).toBe("");
  });
});

describe("the chip", () => {
  it("To be sent: grey, in place of the normal status", () => {
    const out = html(ready([rec({ state: "to_be_sent", supplierId: null, supplierName: null, dueBack: null, sentOutAt: null })]), createElement(OutsourcedStatus, { jobId: "job-1" }, normal));
    expect(out).toContain("Outsourced (To be sent)");
    expect(out).toContain('data-colour="grey"');
    expect(out).not.toContain("Not started");
  });
  it("In progress: amber, company and due back dd/mm, in place of the normal status", () => {
    const out = html(ready([rec()]), createElement(OutsourcedStatus, { jobId: "job-1" }, normal));
    expect(out).toContain("Outsourced (In progress): ACME Plating, due back 02/12");
    expect(out).toContain('data-colour="yellow"');
    expect(out).toContain('data-outsourced-state="in_progress"');
    expect(out).not.toContain("Not started");
    expect(out).not.toContain("outsourced-overdue");
  });
  it("Overdue adds a red Overdue badge", () => {
    const out = html(ready([rec({ dueBack: "2026-11-28" })]), createElement(OutsourcedStatus, { jobId: "job-1" }, normal));
    expect(out).toContain('data-testid="outsourced-overdue"');
    expect(out).toContain('data-colour="red"');
  });
  it("Complete: green, beside the normal status", () => {
    const out = html(ready([rec({ state: "complete", backInAt: "2026-12-01T10:00:00Z" })]), createElement(OutsourcedStatus, { jobId: "job-1" }, normal));
    expect(out).toContain("Outsourced (Complete)");
    expect(out).toContain('data-colour="green"');
    expect(out).toContain("Not started");
  });
  it("a finished job keeps its own status beside the chip", () => {
    const out = html(ready([rec()], {}, { "job-1": { finished_at: "2026-12-02T10:00:00Z" } }), createElement(OutsourcedStatus, { jobId: "job-1" }, normal));
    expect(out).toContain("Not started");
    expect(out).toContain("Outsourced (In progress)");
  });
  it("No machine yet is a small flag on an in-house job", () => {
    const out = html(ready([], { noMachine: (id) => id === "job-9" }), createElement(OutsourcedStatus, { jobId: "job-9" }, normal));
    expect(out).toContain('data-testid="no-machine-flag"');
    expect(out).toContain("No machine yet");
    expect(out).toContain("Not started");
    expect(html(ready([], { noMachine: () => false }), createElement(OutsourcedStatus, { jobId: "job-9" }, normal))).not.toContain("No machine yet");
  });
});

describe("the row button: the next step only, for admin and office, 48px", () => {
  const job = { id: "job-1", job_no: "J-0001" };
  const button = (value: OutsourcedJobsValue, j = job) => html(value, createElement(OutsourcedControls, { job: j }));
  it("Mark as outsourced for an in-house job", () => {
    const out = button(ready([]));
    expect(out).toContain("Mark as outsourced");
    expect(out).toContain('data-testid="outsourced-mark"');
    expect(out).toContain("min-h-12");
    expect(out).toContain('aria-label="Mark as outsourced: J-0001"');
  });
  it("Send out when To be sent; Back in when In progress; nothing once Back in", () => {
    expect(button(ready([rec({ state: "to_be_sent" })]))).toContain("Send out");
    expect(button(ready([rec()]))).toContain("Back in");
    const done = button(ready([rec({ state: "complete" })]));
    expect(done).not.toContain("Back in");
    expect(done).not.toContain("Send out");
    expect(done).not.toContain("Mark as outsourced");
  });
  it("never one button for the wrong step", () => {
    expect(button(ready([rec({ state: "to_be_sent" })]))).not.toContain("Back in");
    expect(button(ready([rec()]))).not.toContain("Send out");
    expect(button(ready([rec()]))).not.toContain("Mark as outsourced");
  });
  it("a finished job is not offered Mark as outsourced", () => {
    expect(button(ready([]), { ...job, finished_at: "2026-12-01T10:00:00Z" } as never)).toBe("");
  });
  it.each(["workshop", "viewer"])("%s sees no button", (role) => {
    mockUser.role = role;
    expect(button(ready([], { canManage: false }))).toBe("");
    expect(button(ready([rec()], { canManage: false }))).toBe("");
  });
});

describe("the panel", () => {
  it("a real read error is shown with Retry (never an empty board)", () => {
    const out = html({ ...INERT_OUTSOURCED, availability: "error", error: "Outsourced jobs can't be read right now.", reload: () => undefined }, createElement(OutsourcedPanel));
    expect(out).toContain("Outsourced jobs can&#x27;t be read right now.");
    expect(out).toContain("Retry");
    expect(out).toContain('role="alert"');
  });
  it("lists overdue outsourced jobs with a Back in button for admin and office", () => {
    const record = rec({ jobId: "job-7", dueBack: "2026-11-28" });
    const out = html(ready([record], { overdue: [{ record, jobNo: "J-0007" }] }), createElement(OutsourcedPanel));
    expect(out).toContain("Outsourced jobs past their due-back date");
    expect(out).toContain("J-0007");
    expect(out).toContain("ACME Plating, due back 28/11 (3 days late)");
    expect(out).toContain('aria-label="Back in: J-0007"');
    expect(html(ready([record], { overdue: [{ record, jobNo: "J-0007" }], canManage: false }), createElement(OutsourcedPanel))).not.toContain("Back in:");
  });
  it("offers Back in when the linked purchase order was received (a prompt, with its own button)", () => {
    const out = html(ready([rec()], { prompts: [{ jobId: "job-1", jobNo: "J-0001", poId: "po-1", poLabel: "PO-0007", supplier: "ACME Plating", receivedAt: "2026-12-03T09:00:00Z" }] }), createElement(OutsourcedPanel));
    expect(out).toContain("Purchase order received: is the job back in?");
    expect(out).toContain("PO-0007 from ACME Plating was received. Is ");
    expect(out).toContain('aria-label="Back in: J-0001"');
  });
  it("says when the purchase orders could not be checked", () => {
    const out = html(ready([rec()], { promptsError: "The purchase orders can't be checked right now, so \"Back in\" prompts may be missing." }), createElement(OutsourcedPanel));
    expect(out).toContain('data-testid="outsourced-po-error"');
    expect(out).toContain("Retry");
  });
  it("nothing to say renders nothing", () => {
    expect(html(ready([rec()]), createElement(OutsourcedPanel))).toBe("");
  });
});

describe("supplier picker", () => {
  const suppliers: PickerSupplier[] = [{ id: "1", name: "ACME Plating", blocked: false }, { id: "2", name: "Bad Co", blocked: true }];
  const base: SupplierPickerViewProps = {
    inputId: "i", listId: "l", query: "", open: true, suppliers, chosen: null, role: "office", active: 0, busy: false, message: null,
    onQuery: () => undefined, onOpen: () => undefined, onActive: () => undefined, onChoose: () => undefined, onAdd: () => undefined, onClear: () => undefined,
  };
  const view = (over: Partial<SupplierPickerViewProps> = {}) => renderToStaticMarkup(createElement(SupplierPickerView, { ...base, ...over }));
  it("lists the suppliers; a blocked one can't be chosen", () => {
    const out = view();
    expect(out).toContain("ACME Plating");
    expect(out).toContain("Bad Co");
    expect(out).toMatch(/aria-disabled="true"[^>]*disabled=""[^>]*>[^]*Bad Co/);
    expect(out).toContain('role="combobox"');
    expect(out).toContain("min-h-12");
    expect(out).not.toContain("add-supplier-option");
  });
  it("offers Add 'X' as a new supplier for a name that is not there, to admin and office", () => {
    expect(view({ query: "  Zinc Coaters " })).toContain("Add &#x27;Zinc Coaters&#x27; as a new supplier");
    expect(view({ query: "Zinc", role: "admin" })).toContain("add-supplier-option");
    expect(view({ query: "Zinc", role: "workshop" })).not.toContain("add-supplier-option");
    expect(view({ query: "Zinc", role: "viewer" })).not.toContain("add-supplier-option");
  });
  it("never offers to add a name that exists (any capital letters)", () => {
    expect(view({ query: "acme plating" })).not.toContain("add-supplier-option");
  });
  it("says so for an over-long name, and for no match", () => {
    expect(view({ query: "x".repeat(201) })).toContain("at most 200 characters");
    expect(view({ query: "x".repeat(201), role: "workshop" })).toContain("No supplier with that name.");
  });
  it("once chosen, shows who it is going to with a Change supplier button", () => {
    const out = view({ chosen: suppliers[0] });
    expect(out).toContain("Sending to");
    expect(out).toContain("Change supplier");
    expect(out).not.toContain('role="combobox"');
  });
});

describe("Send out form", () => {
  const props: SendOutFormProps = {
    jobNo: "J-1", today: "2026-12-01", suppliers: { status: "ready", value: [{ id: "1", name: "ACME Plating", blocked: false }] }, chosen: null, role: "office", dueBack: "", error: null, busy: false,
    onChoose: () => undefined, onCreate: async () => ({ ok: false, message: "" }), onAdded: () => undefined, onDueBack: () => undefined, onRetry: () => undefined, onCancel: () => undefined, onSubmit: () => undefined,
  };
  const form = (over: Partial<SendOutFormProps> = {}) => renderToStaticMarkup(createElement(SendOutForm, { ...props, ...over }));
  it("supplier first, optional due-back date from today, Send out disabled until a supplier is chosen", () => {
    const out = form();
    expect(out).toContain("Supplier (the company doing the work)");
    expect(out).toContain("Due back (optional)");
    expect(out).toContain('min="2026-12-01"');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*<\/button>/);
    expect(form({ chosen: { id: "1", name: "ACME Plating", blocked: false } })).not.toMatch(/disabled=""[^>]*>Send out/);
  });
  it("a failed supplier read shows the error with Retry, not an empty picker", () => {
    const out = form({ suppliers: { status: "error", message: "The suppliers can't be read right now." } });
    expect(out).toContain("The suppliers can&#x27;t be read right now.");
    expect(out).toContain("Retry");
    expect(out).not.toContain("supplier-picker");
  });
  it("loading, and an error from the database", () => {
    expect(form({ suppliers: null })).toContain("Loading suppliers");
    expect(form({ error: "That supplier is blocked." })).toContain("That supplier is blocked.");
  });
});
