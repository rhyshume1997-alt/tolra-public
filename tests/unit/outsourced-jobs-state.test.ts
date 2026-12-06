// Boundary: outsourced jobs, the pure rules (lib/jobs/outsourced-state.ts, outsourced-switch.ts): labels, colours, the state machine, chip text, overdue,
// "No machine yet", the purchase-order prompt, supplier-name rules, error words. Must not be loosened: the labels and colours are the owner's wording.
import { describe, expect, it } from "vitest";

import { DATE_FORMATS, type DateFormat } from "@/lib/dates";
import {
  OUTSOURCED_BADGE, OUTSOURCED_BUTTONS, OUTSOURCED_COLOURS, OUTSOURCED_LABELS, OUTSOURCED_STATES, OUTSOURCED_TRANSITIONS, SUPPLIER_NAME_MAX,
  actionOffered, addSupplierOffer, canApply, chipReplacesStatus, cleanSupplierName, daysOverdue, dueBackText, findSupplierByName, isNotAvailableYet, isOverdue,
  OUTSOURCED_UNDO_LABEL, canUndo, finishWarning, matchSuppliers, nextAction, noMachineYet, outsourcedChip, outsourcedErrorMessage, overdueRecords, poPrompts,
  type OutsourcedRecord, type PickerSupplier, type ReceivedPo,
} from "@/lib/jobs/outsourced-state";
import {
  OUTSOURCED_JOBS_ON_MARKER, canManageOutsourcing, canReceiveBackOutsourced, canSwitchOutsourcedJobs, nextOutsourcedHiddenNav, outsourcedJobsEnabled, outsourcedJobsSwitchChange,
} from "@/lib/jobs/outsourced-switch";
import { STATUS_MAP } from "@/lib/status-colours";

const rec = (over: Partial<OutsourcedRecord> = {}): OutsourcedRecord => ({
  jobId: "job-1", state: "in_progress", supplierId: "sup-1", supplierName: "ACME Plating", dueBack: "2026-12-02", markedAt: "2026-11-30T09:00:00Z", sentOutAt: "2026-12-01T09:00:00Z", backInAt: null, ...over,
});

describe("labels, colours and buttons are the owner's wording", () => {
  it("exact labels", () => {
    expect(OUTSOURCED_LABELS).toEqual({ to_be_sent: "Outsourced (To be sent)", in_progress: "Outsourced (In progress)", complete: "Outsourced (Complete)" });
  });
  it("grey, amber, green; In progress is its own label, never the board's In progress stage", () => {
    expect(OUTSOURCED_COLOURS).toEqual({ to_be_sent: "grey", in_progress: "amber", complete: "green" });
    for (const state of OUTSOURCED_STATES) expect(STATUS_MAP[OUTSOURCED_BADGE[state].status].colour).toBe(OUTSOURCED_BADGE[state].colour);
    expect(OUTSOURCED_BADGE.to_be_sent.colour).toBe("grey");
    expect(OUTSOURCED_BADGE.in_progress.colour).toBe("yellow"); // the shared palette's amber
    expect(OUTSOURCED_BADGE.complete.colour).toBe("green");
    expect(OUTSOURCED_BADGE.in_progress.status).not.toBe("in_progress"); // the shared "In progress" is blue (running)
    expect(STATUS_MAP.in_progress.colour).toBe("blue");
  });
  it("button words", () => {
    expect(OUTSOURCED_BUTTONS).toEqual({ mark: "Mark as outsourced", send_out: "Send out", back_in: "Back in" });
  });
});

describe("the state machine", () => {
  it("only To be sent -> In progress -> Complete", () => {
    expect(OUTSOURCED_TRANSITIONS).toEqual({ mark: { from: null, to: "to_be_sent" }, send_out: { from: "to_be_sent", to: "in_progress" }, back_in: { from: "in_progress", to: "complete" } });
    expect([null, "to_be_sent", "in_progress", "complete"].map((s) => nextAction(s as never))).toEqual(["mark", "send_out", "back_in", null]);
  });
  it("every other move is refused, including double send and back in before sent", () => {
    const states = [null, "to_be_sent", "in_progress", "complete"] as const;
    const allowed = new Set(["mark:null", "send_out:to_be_sent", "back_in:in_progress"]);
    for (const action of ["mark", "send_out", "back_in"] as const) for (const state of states) expect(canApply(action, state)).toBe(allowed.has(`${action}:${state}`));
  });
  it("a finished job is not marked or sent out, but can still be taken back in", () => {
    const finished = { finished_at: "2026-12-01T10:00:00Z" };
    expect(actionOffered("mark", null, finished)).toBe(false);
    expect(actionOffered("send_out", "to_be_sent", finished)).toBe(false);
    expect(actionOffered("back_in", "in_progress", finished)).toBe(true);
    expect(actionOffered("mark", null, {})).toBe(true);
  });
});

describe("the switch", () => {
  it("is off by default, admin turns it on, and every other hidden_nav entry is kept", () => {
    expect(outsourcedJobsEnabled([])).toBe(false);
    expect(outsourcedJobsEnabled(undefined)).toBe(false);
    expect(OUTSOURCED_JOBS_ON_MARKER).toBe("outsourced-jobs:on");
    const others = ["sales-orders:on", "customers"];
    const on = nextOutsourcedHiddenNav(others, true);
    expect(on).toEqual([...others, OUTSOURCED_JOBS_ON_MARKER]);
    expect(outsourcedJobsEnabled(on)).toBe(true);
    expect(nextOutsourcedHiddenNav(on, true)).toEqual(on);
    expect(nextOutsourcedHiddenNav(on, false)).toEqual(others);
    expect(others).toEqual(["sales-orders:on", "customers"]);
    expect(outsourcedJobsSwitchChange(true)).toEqual({ add: [OUTSOURCED_JOBS_ON_MARKER], remove: [] });
    expect(outsourcedJobsSwitchChange(false)).toEqual({ add: [], remove: [OUTSOURCED_JOBS_ON_MARKER] });
  });
  it("roles: admin switches it; admin and office act; workshop and viewer only see", () => {
    expect(["admin", "office", "workshop", "viewer", undefined, null, "x"].map((r) => canSwitchOutsourcedJobs(r))).toEqual([true, false, false, false, false, false, false]);
    expect(["admin", "office", "workshop", "viewer", undefined, null, "x"].map((r) => canManageOutsourcing(r))).toEqual([true, true, false, false, false, false, false]);
  });
  it("roles: workshop may also press Back in (and only that); viewer and unknown may not", () => {
    expect(["admin", "office", "workshop", "viewer", undefined, null, "x"].map((r) => canReceiveBackOutsourced(r))).toEqual([true, true, true, false, false, false, false]);
  });
});

describe("due-back date text uses the person's date format, without the year", () => {
  const expected: Record<DateFormat, string> = {
    "dmy-number": "02/12", "dmy-short": "2 Dec", "dmy-full": "2 December",
    "mdy-number": "12/02", "mdy-short": "Dec 2", "mdy-full": "December 2",
    "ymd-number": "12-02", "ymd-short": "Dec 2", "ymd-full": "December 2",
  };
  it.each(DATE_FORMATS)("%s", (format) => {
    expect(dueBackText("2026-12-02", format)).toBe(expected[format]);
  });
  it("nothing for empty or not a date", () => {
    expect(dueBackText(null)).toBe("");
    expect(dueBackText("")).toBe("");
    expect(dueBackText("soon")).toBe("");
    expect(dueBackText("2026-13-45")).toBe("");
  });
});

describe("the chip", () => {
  it("To be sent and Complete are the plain label", () => {
    expect(outsourcedChip(rec({ state: "to_be_sent", supplierName: null, supplierId: null, dueBack: null, sentOutAt: null }), { today: "2026-12-01" }).text).toBe("Outsourced (To be sent)");
    expect(outsourcedChip(rec({ state: "complete", backInAt: "2026-12-03T10:00:00Z" }), { today: "2026-12-04" })).toMatchObject({ text: "Outsourced (Complete)", badge: { colour: "green" }, overdue: false });
  });
  it("In progress: company and due back dd/mm", () => {
    expect(outsourcedChip(rec(), { today: "2026-12-01", format: "dmy-number" }).text).toBe("Outsourced (In progress): ACME Plating, due back 02/12");
    expect(outsourcedChip(rec({ dueBack: null }), { today: "2026-12-01" }).text).toBe("Outsourced (In progress): ACME Plating");
    expect(outsourcedChip(rec({ supplierName: null }), { today: "2026-12-01", format: "dmy-number" }).text).toBe("Outsourced (In progress): due back 02/12");
  });
  it("the chip stands in for the normal status only while To be sent or In progress and not finished", () => {
    expect(chipReplacesStatus(rec(), {})).toBe(true);
    expect(chipReplacesStatus(rec({ state: "to_be_sent" }), {})).toBe(true);
    expect(chipReplacesStatus(rec({ state: "complete" }), {})).toBe(false);
    expect(chipReplacesStatus(rec(), { finished_at: "2026-12-02T10:00:00Z" })).toBe(false);
    expect(chipReplacesStatus(undefined, {})).toBe(false);
  });
});

describe("overdue", () => {
  it("only In progress with a due-back date before today", () => {
    expect(isOverdue(rec({ dueBack: "2026-12-01" }), "2026-12-02")).toBe(true);
    expect(isOverdue(rec({ dueBack: "2026-12-02" }), "2026-12-02")).toBe(false); // due today is not late yet
    expect(isOverdue(rec({ dueBack: null }), "2026-12-02")).toBe(false);
    expect(isOverdue(rec({ state: "to_be_sent", dueBack: null }), "2026-12-02")).toBe(false);
    expect(isOverdue(rec({ state: "complete", dueBack: "2026-11-01" }), "2026-12-02")).toBe(false);
  });
  it("lists the longest overdue first, and counts whole days", () => {
    const list = [rec({ jobId: "b", dueBack: "2026-11-30" }), rec({ jobId: "a", dueBack: "2026-11-20" }), rec({ jobId: "c", dueBack: "2026-12-10" }), rec({ jobId: "d", state: "complete", dueBack: "2026-01-01" })];
    expect(overdueRecords(list, "2026-12-02").map((r) => r.jobId)).toEqual(["a", "b"]);
    expect(daysOverdue("2026-11-30", "2026-12-02")).toBe(2);
    expect(daysOverdue("2026-12-05", "2026-12-02")).toBe(0);
    expect(daysOverdue("x", "2026-12-02")).toBe(0);
  });
});

describe("No machine yet", () => {
  const ctx = (planned: string[] | null, out: string[] = []) => ({ plannedJobIds: planned ? new Set(planned) : null, outsourcedJobIds: new Set(out) });
  it("flags an open, unstarted, in-house job with no machine on its plan", () => {
    expect(noMachineYet({ id: "j" }, ctx([]))).toBe(true);
  });
  it("not when it has a machine, has started, is finished or is outsourced", () => {
    expect(noMachineYet({ id: "j" }, ctx(["j"]))).toBe(false);
    expect(noMachineYet({ id: "j", started_at: "2026-12-01T09:00:00Z" }, ctx([]))).toBe(false);
    expect(noMachineYet({ id: "j", finished_at: "2026-12-01T09:00:00Z" }, ctx([]))).toBe(false);
    expect(noMachineYet({ id: "j" }, ctx([], ["j"]))).toBe(false);
  });
  it("never guesses when the plan could not be read", () => {
    expect(noMachineYet({ id: "j" }, ctx(null))).toBe(false);
  });
});

describe("purchase-order prompt (a prompt only)", () => {
  const po = (over: Partial<ReceivedPo> = {}): ReceivedPo => ({ id: "po-1", po_ref: "PO-0007", po_number: null, supplier: " acme plating ", status: "received", job_id: "job-1", received_at: "2026-12-03T09:00:00Z", ...over });
  it("offered for an In progress job whose linked PO to the same supplier was received after it was sent", () => {
    expect(poPrompts([rec()], [po()])).toEqual([{ jobId: "job-1", poId: "po-1", poLabel: "PO-0007", supplier: "ACME Plating", receivedAt: "2026-12-03T09:00:00Z" }]);
  });
  it("not for another supplier's PO, an unreceived PO, a PO received before sending out, another job, or a job not In progress", () => {
    expect(poPrompts([rec()], [po({ supplier: "Steel Stockholder Ltd" })])).toEqual([]);
    expect(poPrompts([rec()], [po({ status: "sent", received_at: null })])).toEqual([]);
    expect(poPrompts([rec()], [po({ received_at: "2026-11-01T09:00:00Z" })])).toEqual([]);
    expect(poPrompts([rec()], [po({ job_id: "job-2" })])).toEqual([]);
    expect(poPrompts([rec({ state: "to_be_sent", sentOutAt: null })], [po()])).toEqual([]);
    expect(poPrompts([rec({ state: "complete", backInAt: "2026-12-04T09:00:00Z" })], [po()])).toEqual([]);
  });
  it("one prompt per job (the latest received PO)", () => {
    const out = poPrompts([rec()], [po({ id: "po-a", received_at: "2026-12-03T09:00:00Z" }), po({ id: "po-b", received_at: "2026-12-04T09:00:00Z", po_ref: null, po_number: "N-9" })]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ poId: "po-b", poLabel: "N-9" });
  });
});

describe("suppliers: never a duplicate, trimmed, length-limited, admin and office only", () => {
  const list: PickerSupplier[] = [{ id: "1", name: "ACME Plating", blocked: false }, { id: "2", name: "Zinc  Coaters Ltd", blocked: false }, { id: "3", name: "Anodising Direct", blocked: true }];
  it("cleans a typed name", () => {
    expect(cleanSupplierName("  ACME \t  Plating \n")).toBe("ACME Plating");
    expect(cleanSupplierName("a\u0000b\u007fc")).toBe("a b c");
  });
  it("finds an existing name whatever the capital letters or spacing", () => {
    expect(findSupplierByName(list, "acme   plating")?.id).toBe("1");
    expect(findSupplierByName(list, "ZINC COATERS LTD")?.id).toBe("2");
    expect(findSupplierByName(list, "Acme")).toBeNull();
    expect(findSupplierByName(list, "  ")).toBeNull();
  });
  it("offers Add only for a new name, to admin and office", () => {
    expect(addSupplierOffer("  New Co  ", list, "admin")).toEqual({ kind: "offer", name: "New Co" });
    expect(addSupplierOffer("New Co", list, "office")).toEqual({ kind: "offer", name: "New Co" });
    expect(addSupplierOffer("New Co", list, "workshop")).toEqual({ kind: "none" });
    expect(addSupplierOffer("New Co", list, "viewer")).toEqual({ kind: "none" });
    expect(addSupplierOffer("New Co", list, undefined)).toEqual({ kind: "none" });
    expect(addSupplierOffer("   ", list, "admin")).toEqual({ kind: "none" });
    expect(addSupplierOffer("acme plating", list, "admin")).toMatchObject({ kind: "exists", supplier: { id: "1" } });
    expect(addSupplierOffer("x".repeat(SUPPLIER_NAME_MAX + 1), list, "admin")).toEqual({ kind: "too_long", max: SUPPLIER_NAME_MAX });
    expect(addSupplierOffer("x".repeat(SUPPLIER_NAME_MAX), list, "admin")).toMatchObject({ kind: "offer" });
  });
  it("matches by what was typed, names that start with it first", () => {
    expect(matchSuppliers(list, "").map((s) => s.id)).toEqual(["1", "3", "2"]);
    expect(matchSuppliers(list, "zin").map((s) => s.id)).toEqual(["2"]);
    expect(matchSuppliers(list, "ZINC coat").map((s) => s.id)).toEqual(["2"]);
    const withAztec = [...list, { id: "4", name: "Aztec Z Works", blocked: false }];
    expect(matchSuppliers(withAztec, "z").map((s) => s.id)).toEqual(["2", "4"]); // starts with z first, then contains z
    expect(matchSuppliers(list, "nothing")).toEqual([]);
  });
});

describe("errors in plain words; only a missing table or function is 'not available yet'", () => {
  it("isNotAvailableYet", () => {
    for (const code of ["42P01", "PGRST205", "42883", "PGRST202"]) expect(isNotAvailableYet({ code })).toBe(true);
    expect(isNotAvailableYet({ message: "Could not find the table 'public.job_outsourcing' in the schema cache" })).toBe(true);
    expect(isNotAvailableYet({ message: "Could not find the function public.send_out_job in the schema cache" })).toBe(true);
    for (const code of ["42501", "57014", "PGRST301", "PGRST204", "42703", "23505", "55000", "22023", "P0002", "40001"]) expect(isNotAvailableYet({ code })).toBe(false);
    expect(isNotAvailableYet({ message: "column x does not exist" })).toBe(false);
    expect(isNotAvailableYet(null)).toBe(false);
  });
  it("says a switched-off company is switched off (42501 + switch_off) without masking other 42501 refusals", () => {
    expect(outsourcedErrorMessage({ code: "42501", hint: "switch_off", message: "Outsourced jobs are switched off for this company" })).toBe("This feature is switched off for your company.");
    expect(outsourcedErrorMessage({ code: "42501", message: "permission denied" })).toBe("You don't have permission to do that.");
    expect(outsourcedErrorMessage({ code: "42501", hint: "mfa_required" })).toBe("You don't have permission to do that.");
    expect(outsourcedErrorMessage({ code: "55000", hint: "switch_off" })).not.toMatch(/switched off/);
  });

  it("hints become sentences", () => {
    expect(outsourcedErrorMessage({ code: "55000", hint: "already_sent" })).toMatch(/already been sent out/);
    expect(outsourcedErrorMessage({ code: "55000", hint: "wrong_state" })).toMatch(/isn't the next step/);
    expect(outsourcedErrorMessage({ code: "55000", hint: "already_outsourced" })).toMatch(/already marked/);
    expect(outsourcedErrorMessage({ code: "55000", hint: "job_finished" })).toMatch(/finished job/);
    expect(outsourcedErrorMessage({ code: "55000", hint: "job_running" })).toMatch(/Pause it first/);
    expect(outsourcedErrorMessage({ code: "22023", hint: "unknown_supplier" })).toMatch(/Choose a supplier/);
    expect(outsourcedErrorMessage({ code: "22023", hint: "supplier_blocked" })).toMatch(/blocked/);
    expect(outsourcedErrorMessage({ code: "22023", hint: "bad_due_back" })).toMatch(/today or later/);
    expect(outsourcedErrorMessage({ code: "42501", message: "Not permitted" })).toBe("You don't have permission to do that.");
    expect(outsourcedErrorMessage({ code: "P0002" })).toMatch(/couldn't be found/);
    expect(outsourcedErrorMessage({ code: "PGRST202" })).toMatch(/aren't available yet/);
    expect(outsourcedErrorMessage({ code: "XX000", message: "boom" })).toBe("Couldn't save that. Nothing was changed.");
    expect(outsourcedErrorMessage(new Error("Failed to fetch"))).toBe("Outsourced jobs need a connection.");
  });
});

describe("undo a mistaken mark", () => {
  it("is offered only while To be sent", () => {
    expect([null, undefined, "to_be_sent", "in_progress", "complete"].map((s) => canUndo(s as never))).toEqual([false, false, true, false, false]);
    expect(OUTSOURCED_UNDO_LABEL).toBe("Undo");
  });
});

describe("the Finish warning (a question only, never a block)", () => {
  const one = (state: OutsourcedRecord["state"] | null, name: string | null = "ACME Plating") => [{ jobNo: "J-1", record: state ? { state, supplierName: name } : undefined }];
  it("single job still out at the supplier: names the company", () => {
    expect(finishWarning(one("in_progress"))).toBe("This job is still out at ACME Plating. Finish anyway?");
    expect(finishWarning(one("in_progress", null))).toBe("This job is still out at the supplier. Finish anyway?");
    expect(finishWarning(one("in_progress", "  Zinc  "))).toBe("This job is still out at Zinc. Finish anyway?");
  });
  it("no warning when the job is not outsourced, To be sent, or already back in", () => {
    for (const state of [null, "to_be_sent", "complete"] as const) expect(finishWarning(one(state))).toBeNull();
    expect(finishWarning([])).toBeNull();
  });
  it("bulk: lists only the jobs that are still out", () => {
    const list = [{ jobNo: "J-1", record: { state: "in_progress" as const, supplierName: "ACME" } }, { jobNo: "J-2", record: undefined }, { jobNo: "J-3", record: { state: "in_progress" as const, supplierName: "Zinc" } }];
    expect(finishWarning(list)).toBe("These jobs are still out at a supplier: J-1 (ACME), J-3 (Zinc). Finish anyway?");
    expect(finishWarning([list[0], list[1]])).toBe("This job is still out at a supplier: J-1 (ACME). Finish anyway?");
  });
});
