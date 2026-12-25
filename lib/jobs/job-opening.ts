/**
 * BOUNDARY (module 2, Jobs): what the parts of one opened job's worksheet read, each thing asked for once for all of them.
 * Inputs: the signed-in person's database client and the job's id. Outputs: one function per thing (the job's row, its sign-offs, its invoices ...).
 * The first part that asks starts the read; a part that asks while it is on its way, or moments after it came in, is given the same answer.
 * Must not change:
 * - it reads only, as the signed-in person under RLS, and only what a part asks for: a part that may not see something must not ask for it;
 * - an answer is given out for FRESH_MS at most, then it is asked for again; `forget()` is called on every save here, so nobody is given an
 *   answer from before it; a company other than the one it was asked for in gets nothing of it;
 * - a read that failed is given only to those who were waiting for it (as the failure it is, never as an empty list) and is then asked for again;
 * - invoices, orders and lines are read page by page; `truncated` says that there were too many to read them all.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { loadCompanyPeople } from "@/lib/company-people";
import { fetchAll } from "@/lib/fetch-all";
import { loadWorksheetPrefillSource, type WorksheetPrefillSource } from "@/lib/job-machine-plan";
import { customerSignOffEnabled, getSignOffRevision, type JobSignOff, listSignOffs, type SignOffRevision } from "@/lib/job-signoff";
import { DRAWING_COLUMNS } from "@/lib/job-worksheet";
import { JOB_DRAWINGS_BUCKET } from "@/lib/jobs/drawing-upload";
import { currentPageCompany } from "@/lib/page-company";
import type { PeopleMap } from "@/lib/people";

type Row = Record<string, unknown>;
type Answer<T> = { data: T | null; error: unknown };
type AllRows<T> = { rows: T[]; truncated: boolean };

/** How long after an answer came in it still counts as read "now": long enough for the parts of one opening, too short for a later look. */
export const FRESH_MS = 5_000;

export type JobOpening = {
  jobId: string;
  /** Every column of the job, as the database holds it now. */
  row(): Promise<Answer<Row>>;
  signOffs(): Promise<JobSignOff[]>;
  revision(): Promise<SignOffRevision>;
  customerSignOffOn(): Promise<boolean>;
  machines(): Promise<Answer<Row[]>>;
  /** The job's machines, bookings and runs, as the sheet's empty fields are filled from them; null when they couldn't be read. */
  plan(): Promise<WorksheetPrefillSource | null>;
  /** The job's drawing records. */
  drawingRows(): Promise<Answer<Row[]>>;
  /** The files in the job's own drawings folder of the page's company; null when no company is known. */
  drawingFolder(): Promise<{ company: string; listed: Awaited<ReturnType<ReturnType<SupabaseClient["storage"]["from"]>["list"]>> } | null>;
  people(usernames: boolean): Promise<PeopleMap | null>;
  invoices(): Promise<AllRows<Row>>;
  credits(invoiceIds: string[]): Promise<AllRows<Row>>;
  /** The supplier orders linked to the job or to its quote, each once. */
  orders(quoteId: string | null): Promise<AllRows<Row>>;
  quoteLines(quoteId: string): Promise<AllRows<Row>>;
  /** Something was saved: the next part that asks starts a new read. */
  forget(): void;
};

/** Ids asked for in one request. */
const CHUNK = 100;

export function jobOpening(db: SupabaseClient, jobId: string, now: () => number = Date.now): JobOpening {
  const asked = new Map<string, { answer: Promise<unknown>; done: number | null }>();
  let company = currentPageCompany();

  function share<T>(what: string, read: () => PromiseLike<T>, failed?: (answer: T) => boolean): Promise<T> {
    if (company !== currentPageCompany()) { asked.clear(); company = currentPageCompany(); }
    const had = asked.get(what);
    if (had && (had.done === null || now() - had.done < FRESH_MS)) return had.answer as Promise<T>;
    const answer = (async () => read())();
    const mine = { answer, done: null as number | null };
    asked.set(what, mine);
    const drop = () => { if (asked.get(what) === mine) asked.delete(what); };
    answer.then((got) => { mine.done = now(); if (failed?.(got)) drop(); }, drop);
    return answer;
  }
  const unread = (got: { data: unknown; error: unknown }) => Boolean(got.error) || !got.data;
  const all = (page: (from: number, to: number) => PromiseLike<unknown>) => fetchAll<Row>((from, to) => page(from, to) as PromiseLike<{ data: Row[] | null; error: unknown }>);
  const machines = () => share("machines", () => db.from("machines").select("*") as PromiseLike<Answer<Row[]>>, unread);

  return {
    jobId,
    row: () => share("row", () => db.from("jobs").select("*").eq("id", jobId).single() as PromiseLike<Answer<Row>>, unread),
    signOffs: () => share("signOffs", () => listSignOffs(jobId)),
    revision: () => share("revision", () => getSignOffRevision(jobId)),
    customerSignOffOn: () => share("customerSignOffOn", customerSignOffEnabled),
    plan: () => share("plan", () => loadWorksheetPrefillSource(db, jobId, undefined, machines()), (source) => source === null),
    drawingRows: () => share("drawingRows", () => db.from("job_files").select(DRAWING_COLUMNS).eq("job_id", jobId).eq("kind", "drawing").order("created_at").order("id") as unknown as PromiseLike<Answer<Row[]>>, unread),
    drawingFolder: () => share("drawingFolder", async () => {
      const here = currentPageCompany();
      return here ? { company: here, listed: await db.storage.from(JOB_DRAWINGS_BUCKET).list(`${here}/${jobId}`) } : null;
    }, (got) => !got || Boolean(got.listed.error)),
    machines,
    people: (usernames) => share(`people ${usernames}`, () => loadCompanyPeople(db, { usernames }), (map) => map === null),
    invoices: () => share("invoices", () => all((from, to) => db.from("invoices").select("id, invoice_ref, status, subtotal, total, amount_paid").eq("job_id", jobId).order("id").range(from, to))),
    credits: (invoiceIds) => share(`credits ${invoiceIds.join()}`, async () => {
      const rows: Row[] = [];
      let truncated = false;
      for (let i = 0; i < invoiceIds.length; i += CHUNK) {
        const part = await all((from, to) => db.from("credit_notes").select("id, invoice_id, status, subtotal").in("invoice_id", invoiceIds.slice(i, i + CHUNK)).order("id").range(from, to));
        rows.push(...part.rows);
        truncated ||= part.truncated;
      }
      return { rows, truncated };
    }),
    orders: (quoteId) => share(`orders ${quoteId}`, () => all((from, to) => db.from("purchase_orders").select("id, job_id, po_ref, po_number, supplier, status, total_value, linked_net, expected_delivery")
      .or([quoteId ? `quote_id.eq.${quoteId}` : "", `job_id.in.(${jobId})`].filter(Boolean).join(",")).order("id").range(from, to))),
    quoteLines: (quoteId) => share(`quoteLines ${quoteId}`, () => all((from, to) => db.from("quote_line_items").select("id, quantity, unit_price, declined").eq("quote_id", quoteId).order("id").range(from, to))),
    forget: () => asked.clear(),
  };
}
