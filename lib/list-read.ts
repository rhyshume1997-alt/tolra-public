/**
 * BOUNDARY (module 7, Shell): a list page's one read of its rows, in the shape the early reads want (lib/early-read.ts, lib/confirmed-reads.ts,
 * lib/read-ahead.ts), so a page adopts it in a few lines.
 * Inputs: the page's address, the exact question, how to read the rows with a client that may be stopped, the guard to begin with it
 * (`begin`), and, for a page that is read ahead, its own kept list. Outputs: `earlyRead` for lib/early-read-pages.ts; `begunFor`: the rows of
 * the read begun at the tap or at a refresh, or null; `forVisit`: the same for the page's own load, else what the page's own `ask` brings.
 * Must not change:
 * - `begin` is called as the read begins, and its `unchanged` is false once anything was saved since: rows from before a change are never handed over, the page asks again;
 * - a read the page did not start may fail without a word: the page then asks once itself, and says what that brings;
 * - a list read ahead is kept only when it is complete (up to AHEAD_ROWS), nothing is kept yet, nothing was changed and the person is still here.
 *   The page shows it as "updating" and checks it with a read of its own.
 */
import { takePageRead } from "@/lib/confirmed-reads";
import { stoppable } from "@/lib/dashboard/queries";
import type { PageRead } from "@/lib/early-read";
import { sincePersonHere } from "@/lib/kept-lists";
import { supabase } from "@/lib/supabase";

export type ListClient = NonNullable<typeof supabase>;
/** The most rows a list is read ahead with: one answer. */
export const AHEAD_ROWS = 1_000;

type Guard = { unchanged: () => boolean };
export type ListAsk<T> = Guard & { answer: Promise<T> };
/** A guard made of a list's count of changes. */
export const sinceCount = (changes: () => number) => (): Guard => { const before = changes(); return { unchanged: () => changes() === before }; };
type ListRead<T> = {
  path: string;
  /** Names exactly what `read` asks. */
  question: string;
  read: (client: ListClient) => Promise<T>;
  begin: () => Guard;
  ahead?: {
    has: (orgId: string) => boolean;
    /** The rows for the page's kept list, or null when there are more than AHEAD_ROWS. */
    read: (client: ListClient) => Promise<unknown | null>;
    keep: (orgId: string, rows: unknown) => void;
  };
};

export function listRead<T>({ path, question, read, begin, ahead }: ListRead<T>) {
  const client = (signal: AbortSignal) => stoppable(supabase!, signal) as ListClient;
  const earlyRead: PageRead<ListAsk<T>> = {
    question: () => (supabase ? question : null),
    ask: (_visit, signal) => ({ ...begin(), answer: read(client(signal)) }),
    ahead: ahead && {
      needed: ({ orgId }) => supabase !== null && !ahead.has(orgId),
      read: async ({ orgId }, signal) => {
        const { unchanged } = begin();
        const stillHere = sincePersonHere();
        const rows = await ahead.read(client(signal));
        if (rows !== null && !signal.aborted && stillHere() && unchanged() && !ahead.has(orgId)) ahead.keep(orgId, rows);
      },
    },
  };
  /** `owner`: lib/kept-view viewOwner. Null when no read was begun for this visit, it failed, or something was changed since. */
  async function begunFor(owner: string | null): Promise<T | null> {
    const early = takePageRead<ListAsk<T>>(path, owner, question);
    if (!early?.unchanged()) return null;
    const rows = await early.answer.catch(() => null);
    return early.unchanged() ? rows : null;
  }
  /** `ask`: the page's own read, begun only when it is needed. */
  const forVisit = async (owner: string | null, ask: () => Promise<T>): Promise<T> => (await begunFor(owner)) ?? ask();
  return { earlyRead, begunFor, forVisit };
}
