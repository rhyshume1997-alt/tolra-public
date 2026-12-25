/**
 * Loading what the daily job sheet and the weekly hours need (migrations 050 to 052), and showing what is still on this device.
 *
 * Reads go through row-level security: a workshop member gets their own clock records and job time only; admin and office the company's.
 * Clock records and job time are read EDGE_MARGIN_HOURS either side of the window so a shift crossing its edge pairs up. Changes the
 * person made that are still in this device's outbox (offline, or not sent yet) are laid over what the server returned, marked pending
 * Inputs: Supabase client, userId/date bounds. Outputs: attendance, labour, settings, and paginated unfinished jobs for time recording.
 * Boundary: Module 2 (Time/Workshop) read-only loader; does not modify database schema or non-time modules.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAll } from "@/lib/fetch-all";
import { NOT_CANCELLED_JOBS_FILTER } from "@/lib/job-status";
import type { OutboxEntry } from "@/lib/offline/outbox";
import { type AttendanceEvent, type LabourSession, type TimeSettings, EDGE_MARGIN_HOURS, addDays, localDateOf, settingsFromRow } from "@/lib/time-sheet";

export type JobInfo = { id: string; job_no: string; customer: string | null; description: string | null; finished_at: string | null };
export type StartableJobsResult = { jobs: JobInfo[]; truncated: boolean };
export const STARTABLE_JOBS_TRUNCATED = "Only the newest unfinished jobs could be listed. Some older unfinished jobs may be missing from the picker.";
export type TimeData = { events: AttendanceEvent[]; labour: LabourSession[]; settings: TimeSettings; bankHolidays: Map<string, string>; jobs: Record<string, JobInfo> };

export type Client = Pick<SupabaseClient, "from">;

const EVENT_COLUMNS = "id, user_id, action, at, source, supersedes, reason, device_at, received_at, recorded_by";
const SESSION_COLUMNS = "id, user_id, job_id, started_at, ended_at, voided_at, source, end_source, device_started_at, device_ended_at, original_started_at, original_ended_at, correction_reason, void_reason";
/** Who ended a session (051) and the admin's reason when a Release machine ended it (092's end_reason; read without it before 092). */
const SESSION_END_COLUMNS = `${SESSION_COLUMNS}, ended_by, end_reason`;

/** A failed read, with the server's code kept (so "the database doesn't have 050 to 052 yet" can be told apart: lib/time-features). */
export class TimeDataError extends Error {
  code: string | null;
  constructor(error: { message: string; code?: string | null }) {
    super(error.message);
    this.name = "TimeDataError";
    this.code = error.code ?? null;
  }
}

/** Refuses to calculate hours when the read reaches the paging safety cap. */
export class TimeDataTruncatedError extends Error {
  readonly truncated = true;
  constructor() {
    super("Timesheet records were truncated. Hours are unavailable for this selection.");
    this.name = "TimeDataTruncatedError";
  }
}

async function rows<T>(q: PromiseLike<{ data: unknown; error: { message: string; code?: string | null } | null }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new TimeDataError(error);
  return (data ?? []) as T[];
}

/** Clock records, job time, settings, bank holidays and job details for [from, to) and the person (null: everyone the caller may see). */
export async function loadTimeData(client: Client, opts: { userId: string | null; from: Date; to: Date }): Promise<TimeData> {
  const margin = EDGE_MARGIN_HOURS * 3_600_000;
  const lo = new Date(opts.from.getTime() - margin).toISOString();
  const hi = new Date(opts.to.getTime() + margin).toISOString();
  const readEvents = () => fetchAll<AttendanceEvent>((from, to) => {
    const query = client.from("attendance_events").select(EVENT_COLUMNS).gte("at", lo).lt("at", hi);
    return (opts.userId ? query.eq("user_id", opts.userId) : query).order("at").order("id").range(from, to);
  });
  const readLabour = (columns: string) => fetchAll<LabourSession>(async (from, to) => {
    const query = client.from("operator_sessions").select(columns).lt("started_at", hi).or(`ended_at.is.null,ended_at.gt."${lo}"`);
    const { data, error } = await (opts.userId ? query.eq("user_id", opts.userId) : query).order("started_at").order("id").range(from, to);
    return { data: data as unknown as LabourSession[] | null, error };
  });
  const [eventPage, labourPage, settingsRow, holidayRows] = await Promise.all([
    readEvents().catch((err: { message: string; code?: string }) => { throw new TimeDataError(err); }),
    readLabour(SESSION_END_COLUMNS).catch((err: { message: string; code?: string }) => {
      // Before 092 the end_reason column isn't there. Restart the read without the newer columns.
      if (err.code === "42703") {
        return readLabour(SESSION_COLUMNS).catch((fallback: { message: string; code?: string }) => { throw new TimeDataError(fallback); });
      }
      throw new TimeDataError(err);
    }),
    client.from("time_settings").select("*").maybeSingle(),
    // Every region's bank holidays in these few days: which region is the company's is known once its settings are in, below.
    client.from("bank_holidays").select("day, name, region").gte("day", lo.slice(0, 10)).lte("day", hi.slice(0, 10)),
  ]);
  if (eventPage.truncated || labourPage.truncated) throw new TimeDataTruncatedError();
  const { rows: events } = eventPage;
  const { rows: labour } = labourPage;
  if (settingsRow.error) throw new TimeDataError(settingsRow.error);
  const settings = settingsFromRow((settingsRow.data ?? null) as Record<string, unknown> | null);
  if (holidayRows.error) throw new TimeDataError(holidayRows.error);
  const holidays = ((holidayRows.data ?? []) as { day: string; name: string; region: string }[]).filter((h) => h.region === settings.bankHolidayRegion);
  const jobIds = [...new Set(labour.map((l) => l.job_id))];
  const jobs: Record<string, JobInfo> = {};
  const chunks = Array.from({ length: Math.ceil(jobIds.length / 200) }, (_, i) => jobIds.slice(i * 200, (i + 1) * 200));
  const named = await Promise.all(chunks.map((ids) => rows<JobInfo>(client.from("jobs").select("id, job_no, customer, description, finished_at").in("id", ids))));
  for (const job of named.flat()) jobs[job.id] = job;
  return { events, labour, settings, bankHolidays: new Map(holidays.map((h) => [h.day, h.name])), jobs };
}

/**
 * Jobs a person can start time on: all unfinished jobs, paged past PostgREST's cap, with the caller's assigned jobs first.
 * `truncated` is true only if the list reaches fetchAll's hard upper bound.
 */
export async function loadStartableJobsResult(
  client: Client,
  userId: string | null,
  options?: { pageSize?: number; maxRows?: number },
): Promise<StartableJobsResult> {
  try {
    const { rows: list, truncated } = await fetchAll<JobInfo & { assigned_to: string | null }>(
      (from, to) =>
        client
          .from("jobs")
          .select("id, job_no, customer, description, finished_at, assigned_to")
          .is("finished_at", null)
          .or(NOT_CANCELLED_JOBS_FILTER)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to),
      options,
    );
    const jobs = [
      ...list.filter((j) => userId && j.assigned_to === userId),
      ...list.filter((j) => !userId || j.assigned_to !== userId),
    ];
    return { jobs, truncated };
  } catch (err) {
    if (err && typeof err === "object" && "message" in err) {
      throw new TimeDataError(err as { message: string; code?: string | null });
    }
    throw err;
  }
}

/** Jobs a person can start time on: not finished, newest first (the caller's assigned jobs first). */
export async function loadStartableJobs(client: Client, userId: string | null): Promise<JobInfo[]> {
  return (await loadStartableJobsResult(client, userId)).jobs;
}

/**
 * The person's own clock actions and job Start/Stop still in this device's outbox, laid over the server's records (pending: true). Only
 * entries of `userId`'s own scope are passed in (the outbox is per person and company), so nobody else's appear.
 */
export function overlayPending(data: Pick<TimeData, "events" | "labour">, pending: OutboxEntry[], userId: string): Pick<TimeData, "events" | "labour"> {
  const events = [...data.events];
  const labour = data.labour.map((l) => ({ ...l }));
  for (const entry of pending) {
    const op = entry.op;
    if (op.kind === "clock") {
      events.push({ id: `pending:${op.clientOpId}`, user_id: userId, action: op.action, at: op.at, device_at: op.at, received_at: entry.queuedAt, source: "clock", pending: true });
    } else if (op.kind === "labour") {
      const open = labour.find((l) => l.job_id === op.jobRef && l.user_id === userId && !l.ended_at && !l.voided_at);
      if (op.action === "start" && !open) {
        labour.push({ id: `pending:${op.clientOpId}`, user_id: userId, job_id: op.jobRef, started_at: op.at, ended_at: null, source: "sheet", pending: true });
      } else if (op.action === "stop" && open) {
        open.ended_at = new Date(Math.max(new Date(op.at).getTime(), new Date(open.started_at).getTime())).toISOString();
        open.pending = true;
      }
    }
  }
  return { events, labour };
}

/**
 * This device's clock actions and job Start/Stop still waiting in the outbox for `personId` in the week starting `week` (Monday, YYYY-MM-DD).
 * The outbox is per signed-in person, so another person's week has none here (their own devices are not visible from this one).
 */
export function pendingForPersonWeek(pending: OutboxEntry[], signedInUserId: string | null, personId: string, week: string): OutboxEntry[] {
  if (!signedInUserId || signedInUserId !== personId) return [];
  const last = addDays(week, 6);
  return pending.filter((e) => {
    if (e.op.kind !== "clock" && e.op.kind !== "labour") return false;
    const day = localDateOf(e.op.at);
    return day >= week && day <= last;
  });
}

/** What the sheet says after a clock action or job Start/Stop was put in the outbox (components/time/day-sheet.tsx). */
export type SendNotice = { tone: "success" | "info" | "error"; message: string };
export type SendState = {
  /** The page showed offline when the action was taken: nothing was tried yet. */
  offline: boolean;
  /** The sync pass started straight after queueing finished within the wait, and the person and company are still the same. */
  settled: boolean;
  pending: Pick<OutboxEntry, "op" | "blocked">[];
  held: (Pick<OutboxEntry, "op"> & { reason: string })[];
};
const opKey = (op: OutboxEntry["op"]) => (op.kind === "clock" || op.kind === "labour" ? op.clientOpId : null);
/**
 * "Saved on this device" only while the entry is still on this device. Online, the outbox is sent at once: once the entry has left the
 * queue (and was not held as refused or in conflict) the server has it, and the sheet says "saved", as a direct send does.
 */
export function timeSendNotice(label: string, clientOpId: string, state: SendState): SendNotice {
  const waiting = `${label}: saved on this device. It will be sent as soon as the connection allows.`;
  if (state.offline) return { tone: "success", message: `${label}: saved on this device. It will sync when you're back online.` };
  // A refusal or a block is reported even when the wait ran out: it must never read as "saved on this device" or "saved".
  const held = state.held.find((e) => opKey(e.op) === clientOpId);
  if (held) return { tone: "error", message: `${label}: not recorded. ${held.reason}` };
  const queued = state.pending.find((e) => opKey(e.op) === clientOpId);
  if (queued?.blocked) return { tone: "info", message: `${label}: saved on this device, not sent yet. ${queued.blocked.reason}` };
  if (!state.settled || queued) return { tone: "success", message: waiting };
  return { tone: "success", message: `${label}: saved.` };
}

/**
 * Whether syncNow's pass really ran: it returns null when it sent nothing (no session, another person or company, support session,
 * switch under way). Only a pass that ran may let the sheet say "saved".
 */
export const syncPassRan = (result: unknown) => result !== null && result !== undefined;

/** A short name for this device, kept with each clock action ("iPad", "Android phone", "Windows PC"). */
export function deviceLabel(userAgent = typeof navigator !== "undefined" ? navigator.userAgent : ""): string | null {
  if (!userAgent) return null;
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/Android/i.test(userAgent)) return /Mobile/i.test(userAgent) ? "Android phone" : "Android tablet";
  if (/Windows/i.test(userAgent)) return "Windows PC";
  if (/Macintosh/i.test(userAgent)) return "Mac";
  return "Browser";
}
