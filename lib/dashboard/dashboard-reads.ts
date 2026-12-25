/**
 * BOUNDARY (module 7, Dashboard): every read the admin and office figures are worked out from, each sent at most once per visit to the page.
 * Inputs: the signed-in person's own client. Outputs: one function per read; asking again gives the same answer; `forget` drops them all.
 * Must not change:
 * - it lives as long as the open page and belongs to one company: a new company or person gets a new one, and nothing is kept between visits;
 * - a failed read is null (a dash) and is not held on to, so asking again reads again;
 * - paid invoices are read by the date they were paid, never by when the row was made (an import would bring its whole history);
 * - jobs, invoices and inspections are asked for newest first, then by id (the database answers that from its index), so no figure may depend on the
 *   order its rows came in;
 * - money received is read as amount and date only, as it always was: other columns would change which rows count as the same row.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { type ActiveJob, loadActiveJobs } from "@/lib/dashboard/active-jobs";
import { loadArchivedIds } from "@/lib/dashboard/archived-ids";
import { type DashboardDates, dashboardDates } from "@/lib/dashboard/dashboard-dates";
import { head, q, qAll } from "@/lib/dashboard/queries";
import { loadMoneyTiles, loadQuoteTiles, type MoneyTiles, type QuotePart, quoteTilesFromReads, type QuoteTiles } from "@/lib/dashboard-tile-figures";
import { databaseHas068, missingDbObject } from "@/lib/db-features";
import { type CreditMetricRow, type InvoiceMetricRow, type MachineRunMetricRow, type OwedPoint, owedTrend } from "@/lib/overview-metrics";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type OwedTrend = { state: "missing" } | { state: "ok"; points: OwedPoint[] };
export type FinishedJob = { id: string; finished_at: string | null; date_required: string | null; due_date: string | null; job_machines?: Array<{ job_id: string; estimated_hours: number | string | null }> };

export type DashboardReads = ReturnType<typeof createDashboardReads>;

export function createDashboardReads(client: Pick<SupabaseClient, "from" | "rpc">, now = new Date()) {
  const dates: DashboardDates = dashboardDates(now);
  const { today, since, monthStart, ninetyDaysAgo, monday, sunday } = dates;
  let asked = new Map<string, Promise<unknown>>();
  /** One read under this name. An answer `failed` says yes to is forgotten once it is in. */
  function once<T>(name: string, read: () => Promise<T>, failed: (answer: T) => boolean = (answer) => answer === null): Promise<T> {
    const known = asked.get(name) as Promise<T> | undefined;
    if (known) return known;
    const mine = asked;
    const reading = read();
    mine.set(name, reading);
    const drop = () => { if (mine.get(name) === reading) mine.delete(name); };
    reading.then((answer) => { if (failed(answer)) drop(); }, drop);
    return reading;
  }
  const rows = <T>(name: string, page: (from: number, to: number) => PromiseLike<{ data: any; error: unknown }>) => once<T[] | null>(name, async () => (await qAll(page)).data as T[] | null);

  const archived = (recordTable: "quotes" | "invoices") => once(`archived ${recordTable}`, () => loadArchivedIds(client, recordTable));

  return {
    dates,
    forget: () => { asked = new Map(); },
    archived,
    /** Jobs unfinished, not inspected or in rework: every open, due, late and running figure, and Needs attention's two jobs rules. */
    activeJobs: () => once<ActiveJob[] | null>("active jobs", () => loadActiveJobs(client)),
    /** Money owed, by age, and imported invoices to confirm: one call (migration 132), or every unpaid invoice as before. */
    moneyTiles: () => once<MoneyTiles>("money tiles", () => loadMoneyTiles(client, today), (tiles) => tiles.failed),
    /**
     * Quotes and RFQs are counted by the same rules as their pages (lib/quote-status quoteFigures, lib/rfq-stage rfqFigures), so the dashboard and
     * the Quotes / RFQ Control always agree: in the database, one call per tile (migration 132, lib/dashboard-tile-figures), or from every row as
     * before while 132 is not applied. A tile whose call failed is null.
     */
    quoteTiles: (parts: QuotePart[]) => once<QuoteTiles>(`quote tiles ${[...parts].sort().join(" ")}`, () => loadQuoteTiles(client, { today, monthStart, ninetyDaysAgo }, databaseHas068, {
      parts: new Set(parts),
      archivedQuotes: () => archived("quotes"),
      oldReads: () => once("quote rows", () => quoteTilesFromReads(client, { today, monthStart, ninetyDaysAgo }, databaseHas068), (tiles) => tiles.openQuotes === null || tiles.rfqsToQuote === null),
    }), () => true),
    /** Days to get paid counts invoices marked paid in the last 90 days; read over the six months so the edge of a day never matters. */
    paidInvoices: () => rows<InvoiceMetricRow>("paid invoices", (from, to) => client.from("invoices").select("id, customer, total, status, paid_at, invoice_date, created_at, payment_unverified").eq("status", "paid").gte("paid_at", since).order("created_at", { ascending: false }).order("id").range(from, to)),
    paidInvoiceCount: () => once("paid invoice count", async () => (await q(head(client, "invoices").eq("status", "paid"))).count),
    /**
     * Money received comes from the payment rows by the date received (migration 032), reversals (negative rows) included on their own date: never
     * from invoice totals.
     */
    payments: () => rows<{ amount: number | string | null; paid_on: string | null }>("payments", (from, to) => client.from("invoice_payments").select("amount, paid_on").gte("paid_on", since).order("id").range(from, to)),
    /** Every invoice dated in the six months (lib/overview-metrics leaves out drafts, void and cancelled), or with no invoice date and made in them. */
    issuedInvoices: () => rows<InvoiceMetricRow>("issued invoices", (from, to) => client.from("invoices").select("id, customer, job_id, status, subtotal, vat, carriage, total, invoice_date, created_at").or(`invoice_date.gte.${since},and(invoice_date.is.null,created_at.gte.${since})`).order("created_at", { ascending: false }).order("id").range(from, to)),
    /** Issued credit notes in the six months (migration 034): taken off invoiced, on their own date and customer. */
    creditNotes: () => rows<CreditMetricRow>("credit notes", (from, to) => client.from("credit_notes").select("id, customer, status, vat, total, credit_date").eq("status", "issued").gte("credit_date", since).order("id").range(from, to)),
    /** The nightly owed snapshots (migration 116), last 90 days: a missing table (116 not applied) hides the line, a failed read is a dash. */
    owedTrend: () => once<OwedTrend | null>("owed trend", async () => {
      try {
        const { data, error } = await client.from("overview_owed_snapshots").select("snapshot_date, owed_amount, late_amount").gte("snapshot_date", ninetyDaysAgo).order("snapshot_date");
        if (error) return missingDbObject(error) ? { state: "missing" } : null;
        return Array.isArray(data) ? { state: "ok", points: owedTrend(data) } : null;
      } catch (err) {
        console.error(err);
        return null;
      }
    }),
    /** Recorded machine runs (migration 044) still going or ended in the six months: cutting time, £ per machine hour, jobs vs estimate. */
    machineRuns: () => once<MachineRunMetricRow[] | null>("machine runs", async () => {
      const { data } = await qAll((from, to) => client.from("machine_runs").select("id, job_id, machine_id, started_at, ended_at").or(`ended_at.is.null,ended_at.gte.${since}`).order("id").range(from, to));
      return data ? data.map((r) => ({ job_id: String(r.job_id), machine_id: String(r.machine_id), started_at: String(r.started_at), ended_at: r.ended_at ? String(r.ended_at) : null })) : null;
    }),
    /** Jobs finished in the six months. */
    finishedJobs: () => rows<FinishedJob>("finished jobs", (from, to) => client.from("jobs").select("id, finished_at, date_required, due_date").gte("finished_at", since).order("created_at", { ascending: false }).order("id").range(from, to)),
    /** The same jobs, each with its planned machine hours (job_machines, 042). */
    finishedJobsWithPlans: () => rows<FinishedJob>("finished jobs with plans", (from, to) => client.from("jobs").select("id, finished_at, date_required, due_date, job_machines(job_id, estimated_hours)").gte("finished_at", since).order("created_at", { ascending: false }).order("id").range(from, to)),
    inspections: () => rows<{ job_id: string; result: string; inspected_at: string }>("inspections", (from, to) => client.from("job_inspections").select("job_id, result, inspected_at").gte("inspected_at", since).order("inspected_at", { ascending: false }).order("id").range(from, to)),
    machines: () => once<any[] | null>("machines", async () => (await q(client.from("machines").select("id, name, hours_per_day, working_days").order("name"))).data),
    weekBookings: () => rows<any>("week bookings", (from, to) => client.from("machine_bookings").select("id, machine_id, start_at, estimated_hours").gte("start_at", monday.toISOString()).lt("start_at", sunday.toISOString()).order("id").range(from, to)),
  };
}
