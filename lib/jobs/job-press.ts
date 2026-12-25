/**
 * BOUNDARY (module 2, Jobs): the press on a job's Worksheet button starts what its sheet waits for (lib/record-press.ts has the rules).
 * Input: the job's id. Outputs: `pressJob`; `openedJob`, the opening the press began, for the sheet that opens now, once: a sheet opened again
 * starts with nothing read (lib/jobs/job-opening.ts).
 * Must not change: reads begun before a change to a job was saved in this tab are not used, the sheet asks again; it starts only reads the sheet makes for everyone who may open it; the figures only some people see wait for their own part.
 */
import { DEMO_MODE } from "@/lib/demo";
import { jobOpening, type JobOpening } from "@/lib/jobs/job-opening";
import { jobsBoardChanges } from "@/lib/jobs/board-cache";
import { currentPageCompany } from "@/lib/page-company";
import { recordPress } from "@/lib/record-press";
import { supabase } from "@/lib/supabase";

/** `changes`: the board's count of changes as the press began them. */
const pressed = recordPress<{ opening: JobOpening; changes: number }>();

/** The open worksheet's shared reads; none in demo mode. */
export function newJobOpening(jobId: string): JobOpening | null {
  return supabase && !DEMO_MODE && !jobId.startsWith("demo") ? jobOpening(supabase, jobId) : null;
}

export function pressJob(jobId: string): void {
  pressed.press(jobId, () => {
    const opening = newJobOpening(jobId);
    // The job itself goes first. The sign-off boxes stand at the foot of the sheet and are drawn last, so what they wait for is started here too.
    if (opening) for (const read of [opening.row, opening.machines, opening.plan, opening.drawingRows, opening.drawingFolder, opening.signOffs, opening.revision, opening.customerSignOffOn]) void read();
    return opening && { opening, changes: jobsBoardChanges(currentPageCompany()) };
  });
}

export function openedJob(jobId: string): JobOpening | null {
  const held = pressed.reads(jobId);
  pressed.drop();
  return held && held.changes === jobsBoardChanges(currentPageCompany()) ? held.opening : newJobOpening(jobId);
}
