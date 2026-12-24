/**
 * Outsourced jobs: the state machine, the words and colours, the chip text, the overdue rule, the "No machine yet" rule, the purchase-order
 * prompt rule and the supplier-name rules (Jobs, module 2; proposal p177). Pure: no React, no browser, no reads, no writes.
 *
 * Inputs: records as lib/jobs/outsourced-store.ts reads them (one per job), jobs, today's date, purchase orders, the supplier list.
 * Outputs: what to show and what is allowed. The database (supabase/proposals/p177_outsourced_jobs.sql) enforces the same moves; this file
 * only decides what the screen offers and says.
 * Must not change: the three labels and their colours (owner wording, 26 Nov: grey, amber, green; "In progress" is its OWN label and never the
 * board's normal In progress filter), the button words, or the move order To be sent -> In progress -> Complete.
 */
import { fmtDate, type DateFormat } from "@/lib/dates";
import { isNetworkError } from "@/lib/offline/store";
import { supplierKey } from "@/lib/supplier-status";
import { isCancelledJob } from "@/lib/job-status";
import type { StatusColour, StatusKey } from "@/lib/status-colours";

export type OutsourcedState = "to_be_sent" | "in_progress" | "complete";
export type OutsourcedAction = "mark" | "send_out" | "back_in";

/** One job's outsourcing record (public.job_outsourcing). Dates: dueBack is a plain calendar date (YYYY-MM-DD); the rest are instants. */
export type OutsourcedRecord = {
  jobId: string;
  state: OutsourcedState;
  supplierId: string | null;
  supplierName: string | null;
  dueBack: string | null;
  markedAt: string;
  sentOutAt: string | null;
  backInAt: string | null;
};

export const OUTSOURCED_STATES: readonly OutsourcedState[] = ["to_be_sent", "in_progress", "complete"];

export const OUTSOURCED_LABELS: Record<OutsourcedState, string> = {
  to_be_sent: "Outsourced (To be sent)",
  in_progress: "Outsourced (In progress)",
  complete: "Outsourced (Complete)",
};

/** The screen colour of each label. "amber" is the shared palette's yellow (#CA8A04 / #FACC15). */
export const OUTSOURCED_COLOURS: Record<OutsourcedState, "grey" | "amber" | "green"> = { to_be_sent: "grey", in_progress: "amber", complete: "green" };

/**
 * The shared status badge key that draws each label (colour from lib/status-colours.ts, so light and dark mode and contrast are the app's
 * own): grey "draft", amber "waiting_on_supplier" (yellow), green "complete". The WORDS are ours, passed as the badge label.
 */
export const OUTSOURCED_BADGE: Record<OutsourcedState, { status: StatusKey; colour: StatusColour }> = {
  to_be_sent: { status: "draft", colour: "grey" },
  in_progress: { status: "waiting_on_supplier", colour: "yellow" },
  complete: { status: "complete", colour: "green" },
};

export const OUTSOURCED_BUTTONS: Record<OutsourcedAction, string> = { mark: "Mark as outsourced", send_out: "Send out", back_in: "Back in" };

/** The small control that takes a mistaken "Mark as outsourced" back, offered only while the job is still To be sent. */
export const OUTSOURCED_UNDO_LABEL = "Undo";

/** Undo is offered only for a record that has not been sent out (the database refuses once it has). A finished job may still be undone. */
export function canUndo(state: OutsourcedState | null | undefined): boolean {
  return state === "to_be_sent";
}

/**
 * The warning shown before Finish (single and bulk) when a job is still out at a supplier (In progress, not yet Back in). `null` when none of
 * the jobs is. It only words a question: Finish is never blocked and finishing then proceeds exactly as today.
 */
export function finishWarning(out: readonly { jobNo: string; record: { state: OutsourcedState; supplierName: string | null } | undefined }[]): string | null {
  const away = out.filter((o) => o.record?.state === "in_progress");
  if (!away.length) return null;
  const at = (o: (typeof away)[number]) => o.record?.supplierName?.trim() || "the supplier";
  if (away.length === 1 && out.length === 1) return `This job is still out at ${at(away[0])}. Finish anyway?`;
  return `${away.length === 1 ? "This job is" : "These jobs are"} still out at a supplier: ${away.map((o) => `${o.jobNo} (${at(o)})`).join(", ")}. Finish anyway?`;
}

/** Each action's start (null: the job has no record yet) and end state. The only moves there are. */
export const OUTSOURCED_TRANSITIONS: Record<OutsourcedAction, { from: OutsourcedState | null; to: OutsourcedState }> = {
  mark: { from: null, to: "to_be_sent" },
  send_out: { from: "to_be_sent", to: "in_progress" },
  back_in: { from: "in_progress", to: "complete" },
};

/** The one action the job's state offers next (null once it is back in). */
export function nextAction(state: OutsourcedState | null | undefined): OutsourcedAction | null {
  if (!state) return "mark";
  if (state === "to_be_sent") return "send_out";
  if (state === "in_progress") return "back_in";
  return null;
}

/** Whether `action` is a legal move from `state` (null: no record). */
export function canApply(action: OutsourcedAction, state: OutsourcedState | null | undefined): boolean {
  return OUTSOURCED_TRANSITIONS[action].from === (state ?? null);
}

/** A finished or cancelled job can no longer be marked or sent out (the database refuses too). Back in is still allowed on a job finished meanwhile. */
export function actionOffered(action: OutsourcedAction, state: OutsourcedState | null | undefined, job: { finished_at?: string | null; cancelled?: boolean | null }): boolean {
  if (!canApply(action, state)) return false;
  if ((action === "mark" || action === "send_out") && (job.finished_at || isCancelledJob(job))) return false;
  return true;
}

// ---- dates ---------------------------------------------------------------------------------------------------------------------------

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date written YYYY-MM-DD (2026-13-45 and 2026-02-30 are not). */
function isPlainDate(value: string): boolean {
  if (!PLAIN_DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

/**
 * The due-back date as the chip shows it: the person's own date format (lib/dates fmtDate) without the year, so "02/12" for 2 December in
 * the default DD/MM/YYYY, "12/02" for MM/DD/YYYY, "2 Dec" for the short-month format. Empty for nothing or anything that is not a date.
 */
export function dueBackText(date: string | null | undefined, format?: DateFormat): string {
  if (!date || !isPlainDate(date)) return "";
  const full = fmtDate(date, format);
  // The ISO format (2026-12-02) is the plain date itself: drop the year and its dash.
  if (full === date) return full.slice(5);
  return full.replace(/^\d{4}[-\s]/, "").replace(/(?:[/,]\s?|\s)\d{4}$/, "");
}

/** In progress, with a due-back date before today (both plain UK calendar dates, YYYY-MM-DD). Never overdue without a date. */
export function isOverdue(record: Pick<OutsourcedRecord, "state" | "dueBack">, today: string): boolean {
  return record.state === "in_progress" && Boolean(record.dueBack) && PLAIN_DATE.test(record.dueBack!) && record.dueBack! < today;
}

/** The overdue jobs, the longest overdue first (then by job id so the order never jumps). */
export function overdueRecords(records: readonly OutsourcedRecord[], today: string): OutsourcedRecord[] {
  return records.filter((r) => isOverdue(r, today)).sort((a, b) => (a.dueBack! < b.dueBack! ? -1 : a.dueBack! > b.dueBack! ? 1 : a.jobId.localeCompare(b.jobId)));
}

/** Whole days late (1 for yesterday), never negative. */
export function daysOverdue(dueBack: string, today: string): number {
  if (!PLAIN_DATE.test(dueBack) || !PLAIN_DATE.test(today)) return 0;
  const [dy, dm, dd] = dueBack.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return Math.max(0, Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(dy, dm - 1, dd)) / 86_400_000));
}

// ---- the chip ------------------------------------------------------------------------------------------------------------------------

export type OutsourcedChip = {
  state: OutsourcedState;
  /** The words on the badge: "Outsourced (In progress): ACME Plating, due back 02/12". */
  text: string;
  badge: { status: StatusKey; colour: StatusColour };
  overdue: boolean;
};

/** "Outsourced (To be sent)", "Outsourced (In progress): [company], due back dd/mm" (the company and the date only when known), "Outsourced (Complete)". */
export function outsourcedChip(record: OutsourcedRecord, options: { today: string; format?: DateFormat }): OutsourcedChip {
  let text = OUTSOURCED_LABELS[record.state];
  if (record.state === "in_progress") {
    const company = record.supplierName?.trim();
    const due = dueBackText(record.dueBack, options.format);
    if (company) text += `: ${company}`;
    if (due) text += `${company ? "," : ":"} due back ${due}`;
  }
  return { state: record.state, text, badge: OUTSOURCED_BADGE[record.state], overdue: isOverdue(record, options.today) };
}

/**
 * Whether the chip stands in for the board's normal status badge ("Not started", "Running"): while the job is To be sent or In progress at
 * the supplier and not finished, the job is not in the workshop, so the normal in-house status would mislead. Once Back in (Complete) or
 * finished (or cancelled), the normal badge returns beside the chip.
 */
export function chipReplacesStatus(record: Pick<OutsourcedRecord, "state"> | null | undefined, job: { finished_at?: string | null; cancelled?: boolean | null }): boolean {
  return Boolean(record) && record!.state !== "complete" && !job.finished_at && !isCancelledJob(job);
}

// ---- "No machine yet" ---------------------------------------------------------------------------------------------------------------

/**
 * The small "No machine yet" flag: an open, in-house job that has not started and has no machine on its plan. `plannedJobIds` null means the
 * plan could not be read: never guess, so no flag. A job already started (on the bench, say) is not flagged: nobody is waiting on a machine.
 */
export function noMachineYet(
  job: { id: string; finished_at?: string | null; started_at?: string | null; cancelled?: boolean | null },
  context: { plannedJobIds: ReadonlySet<string> | null; outsourcedJobIds: ReadonlySet<string> },
): boolean {
  if (!context.plannedJobIds) return false;
  if (job.finished_at || job.started_at || isCancelledJob(job)) return false;
  if (context.outsourcedJobIds.has(job.id)) return false;
  return !context.plannedJobIds.has(job.id);
}

// ---- purchase-order prompt -----------------------------------------------------------------------------------------------------------

export type ReceivedPo = { id: string; po_ref: string | null; po_number: string | null; supplier: string | null; status: string | null; job_id: string | null; received_at: string | null };
export type PoPrompt = { jobId: string; poId: string; poLabel: string; supplier: string; receivedAt: string };

/**
 * "The purchase order for this job was received: is the job back in?" A PROMPT only, never an automatic move. Offered for a job In progress
 * when a purchase order linked to that job (purchase_orders.job_id) is Received, was received after the job was sent out, and is to the same
 * supplier (case and spaces ignored): a bar-stock order for the same job from another supplier says nothing about the plated parts.
 */
export function poPrompts(records: readonly OutsourcedRecord[], pos: readonly ReceivedPo[]): PoPrompt[] {
  const out: PoPrompt[] = [];
  for (const record of records) {
    if (record.state !== "in_progress" || !record.supplierName || !record.sentOutAt) continue;
    const sentAt = Date.parse(record.sentOutAt);
    if (Number.isNaN(sentAt)) continue;
    const found = pos
      .filter((po) => po.job_id === record.jobId && po.status === "received" && po.received_at && !Number.isNaN(Date.parse(po.received_at))
        && Date.parse(po.received_at) >= sentAt && supplierKey(po.supplier) === supplierKey(record.supplierName))
      .sort((a, b) => Date.parse(b.received_at!) - Date.parse(a.received_at!) || a.id.localeCompare(b.id))[0];
    if (found) out.push({ jobId: record.jobId, poId: found.id, poLabel: found.po_ref?.trim() || found.po_number?.trim() || "purchase order", supplier: record.supplierName, receivedAt: found.received_at! });
  }
  return out.sort((a, b) => a.jobId.localeCompare(b.jobId));
}

// ---- suppliers ------------------------------------------------------------------------------------------------------------------------

export const SUPPLIER_NAME_MAX = 200;

/** A typed supplier name as it would be saved: control characters and runs of spaces become one space, trimmed. */
export function cleanSupplierName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

export type PickerSupplier = { id: string; name: string; blocked: boolean };

/** The suppliers whose name contains what was typed (case ignored), names that start with it first, then A to Z. Everything for an empty query. */
export function matchSuppliers(list: readonly PickerSupplier[], query: string): PickerSupplier[] {
  const q = supplierKey(cleanSupplierName(query));
  const key = (s: PickerSupplier) => supplierKey(cleanSupplierName(s.name));
  const hits = list.filter((s) => s.name.trim() && key(s).includes(q));
  return [...hits].sort((a, b) => {
    const aStarts = key(a).startsWith(q) ? 0 : 1;
    const bStarts = key(b).startsWith(q) ? 0 : 1;
    return aStarts - bStarts || a.name.localeCompare(b.name, "en-GB", { sensitivity: "base" }) || a.id.localeCompare(b.id);
  });
}

/** The existing supplier with exactly this name (case and surrounding or repeated spaces ignored), if any. */
export function findSupplierByName(list: readonly PickerSupplier[], name: string): PickerSupplier | null {
  const key = supplierKey(cleanSupplierName(name));
  return key ? list.find((s) => supplierKey(cleanSupplierName(s.name)) === key) ?? null : null;
}

export type AddSupplierOffer =
  | { kind: "none" }
  | { kind: "exists"; supplier: PickerSupplier }
  | { kind: "too_long"; max: number }
  | { kind: "offer"; name: string };

/** Only admin and office create suppliers (the suppliers table's own rule). */
export const canCreateSupplier = (role: string | null | undefined) => role === "admin" || role === "office";

/**
 * What the picker offers for what was typed: nothing for an empty query or a role that cannot create suppliers; the existing supplier when
 * the name is already there (never a duplicate, whatever the capital letters); "Add 'X' as a new supplier" otherwise, with the name trimmed.
 */
export function addSupplierOffer(query: string, list: readonly PickerSupplier[], role: string | null | undefined): AddSupplierOffer {
  const name = cleanSupplierName(query);
  if (!name) return { kind: "none" };
  const existing = findSupplierByName(list, name);
  if (existing) return { kind: "exists", supplier: existing };
  if (!canCreateSupplier(role)) return { kind: "none" };
  if (name.length > SUPPLIER_NAME_MAX) return { kind: "too_long", max: SUPPLIER_NAME_MAX };
  return { kind: "offer", name };
}

// ---- errors ---------------------------------------------------------------------------------------------------------------------------

/** The only errors that mean "the database update is not applied yet": a missing table or function. Anything else is a real error. */
export function isNotAvailableYet(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (error.code && ["42P01", "PGRST205", "42883", "PGRST202"].includes(error.code)) return true;
  return /could not find the (table|function) .* in the schema cache/i.test(error.message ?? "");
}

export const NEEDS_CONNECTION = "Outsourced jobs need a connection.";
export const NOT_AVAILABLE_YET = "Outsourced jobs aren't available yet: the database update hasn't been applied. Nothing was changed.";

/** What a refused or failed change says, in plain words (the database's hint decides; nothing technical is shown). */
export function outsourcedErrorMessage(error: unknown): string {
  if (isNetworkError(error)) return NEEDS_CONNECTION;
  const e = error as { code?: string; hint?: string; message?: string } | null;
  if (isNotAvailableYet(e)) return NOT_AVAILABLE_YET;
  if (e?.code === "42501" && e?.hint === "switch_off") return "This feature is switched off for your company.";
  switch (e?.hint) {
    case "already_sent": return "This job has already been sent out, so it can't be undone any more. Refresh the board.";
    case "wrong_state": return "That isn't the next step for this job any more. Refresh the board and check its status.";
    case "already_outsourced": return "This job is already marked as outsourced.";
    case "job_finished": return "A finished job can't be marked as outsourced or sent out.";
    case "job_running": return "This job is running on a machine. Pause it first.";
    case "unknown_supplier": return "Choose a supplier from the list.";
    case "supplier_blocked": return "That supplier is blocked. Choose another, or ask an admin to change its status.";
    case "bad_due_back": return "The due-back date must be today or later.";
    default: break;
  }
  if (e?.code === "42501") return "You don't have permission to do that.";
  if (e?.code === "P0002") return "That job couldn't be found.";
  return "Couldn't save that. Nothing was changed.";
}
