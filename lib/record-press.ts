/**
 * BOUNDARY (module 7, Shell): a record's own reads start as the person presses the button that opens it, and what opens takes those same reads over.
 * Inputs: which record is pressed and how to start its reads. Outputs: the reads begun at that press, for that record, or null: whatever opens then
 * reads by itself, exactly as it would without this file.
 * Must not change:
 * - they start only at a person's press on that record's own button (never by a timer, a hover or a list being drawn), and only the newest press counts;
 * - they are handed over only for the same record, in the same company, within PRESS_MS of the press. That is why they count as read at the opening:
 *   what a record shows, money above all, is never something kept from before;
 * - nothing starts, and nothing is handed over, while the device is offline, the session is ending or the company is being switched (lib/early-read
 *   mayReadNow); they are dropped with the kept lists (sign-out, another person or company);
 * - in this tab's memory only, and gone after PRESS_MS. They grant nothing: they are the requests the record would send, with the same session.
 */
import { mayReadNow } from "@/lib/early-read";
import { keptList, sincePersonHere } from "@/lib/kept-lists";
import { currentPageCompany } from "@/lib/page-company";

/** From the press to the record being on the page, on a slow phone. Later than that, it asks by itself. */
export const PRESS_MS = 1_500;

export type RecordPress<T> = {
  /** `start` answers null when there is nothing to begin. */
  press: (id: string, start: () => T | null) => void;
  /** The reads of the last press, when they are this record's. They stay there until `drop`. */
  reads: (id: string) => T | null;
  drop: () => void;
};

export function recordPress<T>(now: () => number = Date.now): RecordPress<T> {
  let held: { id: string; company: string; at: number; stays: () => boolean; reads: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drop = () => {
    held = null;
    clearTimeout(timer);
  };
  keptList(drop);
  return {
    press(id, start) {
      drop();
      const company = currentPageCompany();
      if (!company || !mayReadNow(company)) return;
      const [at, stays, reads] = [now(), sincePersonHere(), start()];
      if (!reads) return;
      held = { id, company, at, stays, reads };
      timer = setTimeout(drop, PRESS_MS);
    },
    reads(id) {
      if (!held || held.id !== id || now() - held.at >= PRESS_MS) return null;
      return held.company === currentPageCompany() && mayReadNow(held.company) && held.stays() ? held.reads : null;
    },
    drop,
  };
}
