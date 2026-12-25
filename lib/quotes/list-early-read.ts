/**
 * BOUNDARY (module 3, Quotes): the Quotes list's read when it starts before its page is drawn: at the tap or the refresh that opens it
 * (lib/early-read.ts, lib/confirmed-reads.ts), or before any tap (lib/read-ahead.ts).
 * Inputs: the database client, the signed-in company. Outputs: `askQuotes`: every quote, the declined lines and the e-mail marks, as the database
 * answered, with the guard begun at the same moment; `quotesForVisit`: that read for the page's first load; `newestQuotes`: the newest quotes read
 * ahead, to look at; `earlyRead`: the same for the menu.
 * Must not change:
 * - the page works the answer out itself, exactly as it does for the read it makes itself (app/(dashboard)/quotes/page.tsx loadQuotes);
 * - the newest quotes by themselves are kept apart from the whole list ("quotes_newest"): no figure, count or "nothing found" is made from them;
 * - rows from before a change saved in this tab are never handed over: the page asks again;
 * - what is read ahead is kept only when the list keeps nothing, nothing was saved meanwhile and the person is still here;
 * - a failed read is never an empty list: the page asks once itself, and says what that brings.
 */
import { takePageRead } from "@/lib/confirmed-reads";
import { stoppable } from "@/lib/dashboard/queries";
import { toDateInput } from "@/lib/dates";
import { missingDbObject } from "@/lib/db-missing";
import type { PageRead } from "@/lib/early-read";
import { fetchAll } from "@/lib/fetch-all";
import { sincePersonHere } from "@/lib/kept-lists";
import { mapQuoteRow } from "@/lib/quote-list-load";
import { withQuoteListColumns } from "@/lib/quotes/quote-list-columns";
import { type QuoteMarks, readQuoteMarks } from "@/lib/quotes/quote-marks";
import type { QuoteRow } from "@/lib/quotes/quote-model";
import { beginSalesRead, readSalesCache, SALES_PAGE_SIZE, writeSalesCache } from "@/lib/quotes/sales-cache";
import { supabase } from "@/lib/supabase";

export const QUOTES_PATH = "/quotes";
/** Every quote of the company: what follows the address only narrows what is shown, or names one to open. */
export const QUOTES_QUESTION = "every quote";
/** When nothing says how many there are: the second page is asked for with the first. */
const PERHAPS_MORE = 1_001;

type Client = NonNullable<typeof supabase>;
type Row = Record<string, unknown>;
type Paged = { rows: Row[]; truncated: boolean };

const readList = (client: Client, options: { expect?: number; pageSize?: number; maxRows?: number }): Promise<Paged> =>
  withQuoteListColumns((columns) => fetchAll<Row>((from, to) => client.from("quotes").select(columns).order("created_at", { ascending: false }).order("id").range(from, to), options));

/** The declined lines (068), asked for at once: a database without them says so, and then there are none. Any other failure is a failure. */
async function readDeclined(client: Client): Promise<Paged> {
  try {
    return await fetchAll<Row>((from, to) => client.from("quote_line_items").select("quote_id, quantity, unit_price, vat_pct, vat_exempt").eq("declined", true).order("id").range(from, to));
  } catch (error) {
    if (!missingDbObject(error as { code?: string; message?: string } | null)) throw error;
    return { rows: [], truncated: false };
  }
}

/** The newest quotes, one page of the list. */
async function readNewestQuotes(client: Client): Promise<QuoteRow[]> {
  const { rows } = await readList(client, { pageSize: SALES_PAGE_SIZE, maxRows: SALES_PAGE_SIZE });
  const today = toDateInput(new Date());
  return rows.map((row) => mapQuoteRow(row, today));
}

/** The newest quotes read ahead for this company, or null. To look at only. */
export const newestQuotes = (orgId: string | null): QuoteRow[] | null => readSalesCache<QuoteRow[]>(orgId, "quotes_newest");

export function askQuotes(anyClient: Client, orgId: string | null, signal: AbortSignal) {
  const client = stoppable(anyClient, signal) as Client;
  const { unchanged } = beginSalesRead();
  const kept = readSalesCache<QuoteRow[]>(orgId, "quotes");
  // Starting a request takes a phone a moment too, so they start in the order they are waited for.
  /** With nothing to show yet, the newest ones first: a small answer, on the screen while the rest is on its way. */
  const first = kept || newestQuotes(orgId) ? undefined : readNewestQuotes(client);
  first?.catch(() => {}); // it only comes sooner: the list itself says what went wrong
  const answer = Promise.all([readList(client, { expect: kept?.length ?? PERHAPS_MORE }), readDeclined(client)]).then(([list, declinedList]) => ({ list, declinedList }));
  const marks: { found?: QuoteMarks; coming: Promise<QuoteMarks> } = { coming: readQuoteMarks(client) };
  void marks.coming.then((found) => { marks.found = found; });
  return { unchanged, marks, first, answer };
}
export type QuotesAsk = ReturnType<typeof askQuotes>;

/**
 * The read begun by the tap or the refresh that opened the page, for its first load. Null when there is none, it failed, or a change was saved since:
 * the page then asks itself. `showFirst` is called at most once, before the answer, with the newest quotes.
 */
export async function quotesForVisit(owner: string | null, showFirst: (rows: QuoteRow[]) => void) {
  const begun = takePageRead<QuotesAsk>(QUOTES_PATH, owner, QUOTES_QUESTION);
  if (!begun) return null;
  const { unchanged, marks, first, answer } = begun;
  let over = false;
  void first?.then((rows) => { if (!over && rows.length && unchanged()) showFirst(rows); }, () => {});
  const read = await answer.catch(() => null);
  over = true;
  return read && unchanged() ? { ...read, marks } : null;
}

/** The page is for these two views only (components/role-gate). */
const mayOpen = (role: string | null) => role === "admin" || role === "office";

export const earlyRead: PageRead<QuotesAsk> = {
  question: ({ role }) => (supabase && mayOpen(role) ? QUOTES_QUESTION : null),
  ask: ({ orgId }, signal) => askQuotes(supabase!, orgId, signal),
  ahead: {
    needed: ({ orgId, role }) => supabase !== null && mayOpen(role) && readSalesCache(orgId, "quotes") === null && newestQuotes(orgId) === null,
    read: async ({ orgId }, signal) => {
      if (!supabase) return;
      const { unchanged } = beginSalesRead();
      const stillHere = sincePersonHere();
      const rows = await readNewestQuotes(stoppable(supabase, signal) as Client);
      if (signal.aborted || !stillHere() || !unchanged() || !rows.length || readSalesCache(orgId, "quotes") !== null) return;
      writeSalesCache(orgId, "quotes_newest", rows);
    },
  },
};
