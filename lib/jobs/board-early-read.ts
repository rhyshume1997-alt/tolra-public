/**
 * BOUNDARY (module 2, Jobs): the Job Board's one read of its jobs, started by the board itself, by the tap that opens it (lib/early-read.ts), or before
 * any tap (lib/read-ahead.ts).
 * Inputs: the signed-in company. Outputs: `askBoardJobs`: the read with its guard and offline saver, all three begun at the same moment;
 * `takeBoardRead`: the one begun before the board was drawn; `boardStartsAtTop`; `earlyRead`: the same for the menu, and the newest jobs read ahead into the board's kept copy.
 * Must not change:
 * - the guard (beginJobsBoardRead) and the offline saver begin with the request, wherever it is started, and `land()` is asked by the board alone;
 * - what is read ahead goes into the kept copy only: never while the board keeps anything, never when a job changed or the person left meanwhile, and
 *   marked `part` when there may be more jobs. The board shows it as "updating" and checks it with a read of its own (lib/jobs/use-board-jobs.ts).
 */
import { takePageRead } from "@/lib/confirmed-reads";
import { openedByTap, type PageRead } from "@/lib/early-read";
import { sincePersonHere } from "@/lib/kept-lists";
import { beginJobsBoardRead, jobsBoardCacheIsPart, readJobsBoardCache, writeJobsBoardCache } from "@/lib/jobs/board-cache";
import { fetchBoardJobRows, FIRST_LOOK_ROWS, newestBoardJobRows } from "@/lib/jobs/board-rows";
import { rowToJob } from "@/lib/jobs/row-to-job";
import { offlineSaver } from "@/lib/offline/scope";
import { supabase } from "@/lib/supabase";

export const BOARD_PATH = "/jobs";
/** Every job of the company, with the board's columns: the board asks the same whatever follows the address. */
export const BOARD_QUESTION = "every job";

type Row = Record<string, unknown>;

export function askBoardJobs(client: NonNullable<typeof supabase>, orgId: string | null, signal?: AbortSignal) {
  // As many pages at once as the last look says there are; a part says there is more than one.
  const kept = readJobsBoardCache(orgId)?.length ?? 0;
  const expect = kept && jobsBoardCacheIsPart(orgId) ? kept + 1 : kept;
  let tellFirst!: (rows: Row[]) => void;
  /** The newest jobs, when they are in and more may follow. Never settles otherwise. */
  const first = new Promise<Row[]>((resolve) => { tellFirst = resolve; });
  /** The same rows, for a board drawn after they came in: it has them in its first draw. */
  const inHand: { rows: Row[] | null } = { rows: null };
  const toldFirst = (rows: Row[]) => { inHand.rows ??= rows; tellFirst(rows); };
  const read = beginJobsBoardRead(orgId);
  const saveCopy = offlineSaver();
  // Nothing to show meanwhile: the first answer is a short one, of the newest.
  const firstPage = kept ? undefined : FIRST_LOOK_ROWS;
  return { read, saveCopy, first, inHand, answer: fetchBoardJobRows(client, { signal, expect, firstPage, onFirst: toldFirst }) };
}
export type BoardAsk = ReturnType<typeof askBoardJobs>;

/** The read begun by the tap, or as the app opened on this page, that the board has not taken yet. */
let begun: AbortSignal | null = null;
/**
 * While the board first draws: it was opened with its read already begun (a tap in the menu, or a refresh), so it starts at its top. Going Back says no:
 * the board then needs its height at once to go to the same place. (A refresh never went back to the place: the frame is drawn before there are jobs.)
 */
export const boardStartsAtTop = (): boolean => openedByTap(BOARD_PATH) || (begun !== null && !begun.aborted);
/** The read begun for this visit, once. Null: the board asks by itself. */
export function takeBoardRead(owner: string | null): BoardAsk | null {
  begun = null;
  return takePageRead<BoardAsk>(BOARD_PATH, owner, BOARD_QUESTION);
}

export const earlyRead: PageRead<BoardAsk> = {
  question: () => (supabase ? BOARD_QUESTION : null),
  ask: ({ orgId }, signal) => {
    begun = signal;
    return askBoardJobs(supabase!, orgId, signal);
  },
  ahead: {
    needed: ({ orgId }) => supabase !== null && readJobsBoardCache(orgId) === null,
    read: async ({ orgId }, signal) => {
      if (!supabase) return;
      const read = beginJobsBoardRead(orgId);
      const stillHere = sincePersonHere();
      const { rows, part } = await newestBoardJobRows(supabase, signal);
      if (signal.aborted || !stillHere() || readJobsBoardCache(orgId) !== null || !read.land()) return;
      writeJobsBoardCache(orgId, rows.map(rowToJob), Date.now(), part);
    },
  },
};
