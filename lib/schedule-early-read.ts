/**
 * BOUNDARY (module 2, Machine Schedule): the schedule's one read, started by the page itself or by the tap or refresh that opens it
 * (lib/early-read.ts, lib/confirmed-reads.ts).
 * Inputs: how to read it (lib/machine-schedule ScheduleRead); the database answers for the signed-in company. Outputs: `askSchedule`: the machines,
 * bookings and jobs, with the read's guard and its offline saver, all three begun at the same moment; `earlyRead`: the same for the menu, with as many
 * pages of jobs at once as this person's last look had, and stopped when no page takes it.
 * Must not change: the guard (beginScheduleRead) and the offline saver begin with the request, wherever it is started; `land()` and the saving are
 * the page's alone (lib/schedule-rows.ts). Nothing here is shown, kept or put on the device. How many jobs there may be only says how many pages to
 * ask for at once, never which rows come back (lib/fetch-all `expect`).
 */
import type { PageRead } from "@/lib/early-read";
import { fetchSchedule, type ScheduleRead } from "@/lib/machine-schedule";
import { offlineSaver } from "@/lib/offline/scope";
import { beginScheduleRead, readScheduleCache } from "@/lib/schedule-cache";
import { supabase } from "@/lib/supabase";

export const SCHEDULE_PATH = "/schedule";
/** Every machine, booking and job of the company: what follows the address only narrows what is shown. */
export const SCHEDULE_QUESTION = "the schedule";

/** With no last look to go by: page 2 is asked for with page 1. Too many for a company with fewer jobs: one small answer more. */
const PERHAPS_MORE = 1_001;

export function askSchedule(how: ScheduleRead = {}) {
  const read = beginScheduleRead();
  const saveCopy = offlineSaver();
  return { read, saveCopy, answer: fetchSchedule(how) };
}
export type ScheduleAsk = ReturnType<typeof askSchedule>;

export const earlyRead: PageRead<ScheduleAsk> = {
  question: () => (supabase ? SCHEDULE_QUESTION : null),
  ask: ({ orgId, userId }, signal) => askSchedule({ expectJobs: readScheduleCache(orgId, userId)?.jobs.length ?? PERHAPS_MORE, signal }),
};
