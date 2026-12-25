/**
 * BOUNDARY (Numbers): the page's read: the invoices, credit notes, payments, machines and machine runs of the chosen London months.
 * Inputs: the signed-in person's own client (row level security decides what comes back), the months, the time now. Outputs: the rows
 * (lib/numbers-figures.ts), each list read in full or marked as failed.
 * Must not change: read only; all five lists are asked for at once, page by page; one that failed or was cut short is a failure, never a
 * smaller list; the caller has checked that the person is an admin. The number of all rows that may come with a first page (lib/fetch-all.ts
 * countIfUnsure) only tells whether that page was everything, so that no more is asked for; no figure is made of it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { countIfUnsure, fetchAll } from "@/lib/fetch-all";
import { londonMonthsEnding, windowOf, type NumberCredit, type NumberInvoice, type NumberMachine, type NumberPayment, type NumberRun } from "@/lib/numbers";
import type { NumbersRead, NumbersRows } from "@/lib/numbers-figures";

const iso = (ms: string) => ms.replace(".000Z", "Z");

/** One list, every row of it (page by page); a failed or cut-short read is a failure, never a smaller list. */
async function readAll<T extends Record<string, unknown>>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown; count?: number | null }>, expect?: number): Promise<NumbersRead<T>> {
  try {
    const { rows, truncated } = await fetchAll<T>(page, { expect });
    return truncated ? { failed: true } : { rows };
  } catch {
    return { failed: true };
  }
}

/** `months` London months, the one of `now` last. `expectRuns`: about how many machine runs there may be (lib/fetch-all.ts `expect`). */
export async function loadNumbers(db: Pick<SupabaseClient, "from"> | null, months: number, now = new Date(), expectRuns?: number): Promise<NumbersRows> {
  if (!db) {
    const failed = { failed: true } as const;
    return { now, invoices: failed, credits: failed, payments: failed, machines: failed, runs: failed };
  }
  const w = windowOf(londonMonthsEnding(now, months));
  const startAt = iso(w.startAt);
  const endAt = iso(w.endAt);
  const [invoices, credits, payments, machines, runs] = await Promise.all([
    // An invoice counts on its invoice date, else the day it was made (London): the window is applied to whichever it has.
    readAll<NumberInvoice & Record<string, unknown>>((from, to) => db.from("invoices").select("id, customer, status, subtotal, vat, carriage, total, invoice_date, created_at", countIfUnsure(from))
      .or(`invoice_date.gte.${w.start},and(invoice_date.is.null,created_at.gte.${startAt})`)
      .or(`invoice_date.lt.${w.end},and(invoice_date.is.null,created_at.lt.${endAt})`)
      .order("created_at", { ascending: false }).order("id").range(from, to)),
    readAll<NumberCredit & Record<string, unknown>>((from, to) => db.from("credit_notes").select("id, customer, status, vat, total, credit_date", countIfUnsure(from)).eq("status", "issued").gte("credit_date", w.start).lt("credit_date", w.end).order("id").range(from, to)),
    readAll<NumberPayment & Record<string, unknown>>((from, to) => db.from("invoice_payments").select("id, amount, paid_on", countIfUnsure(from)).gte("paid_on", w.start).lt("paid_on", w.end).order("id").range(from, to)),
    readAll<NumberMachine & Record<string, unknown>>((from, to) => db.from("machines").select("id, name", countIfUnsure(from)).order("id").range(from, to)),
    // Runs that touch the window: started before it ends, and either still going or ended after it starts.
    readAll<NumberRun & Record<string, unknown>>((from, to) => db.from("machine_runs").select("id, machine_id, started_at, ended_at", countIfUnsure(from))
      .lt("started_at", endAt).or(`ended_at.is.null,ended_at.gt.${startAt}`).order("id").range(from, to), expectRuns),
  ]);
  return { now, invoices, credits, payments, machines, runs };
}
