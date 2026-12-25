/**
 * BOUNDARY (module 7, Dashboard): the admin and office figures, in the parts the page loads one after another (Today, Money, Work, Finished,
 * Machines).
 * Inputs: this visit's reads (lib/dashboard/dashboard-reads) and the keys of the tiles on the page (lib/dashboard-tiles).
 * Outputs: one loader per part. A figure is null when its read failed or its tile is hidden: only what the shown tiles need is read.
 * Must not change: every figure is worked out by its own rule (lib/overview-metrics, lib/dashboard-analytics, lib/dashboard-tile-figures), all
 * invoice figures ex VAT where they say so, and a failed read is never 0. Each part asks for all its reads at once.
 */
import { jobsByStatus, machineLoad, onTimeByMonth, rightFirstTime, workloadDue, type AgeBucket, type JobsByStatus, type MachineLoad } from "@/lib/dashboard-analytics";
import { activeJobFigures } from "@/lib/dashboard/active-jobs";
import type { DashboardReads, FinishedJob, OwedTrend } from "@/lib/dashboard/dashboard-reads";
import type { QuotePart, QuoteTiles } from "@/lib/dashboard-tile-figures";
import { toDateInput } from "@/lib/dates";
import { toPence } from "@/lib/money";
import { cuttingHoursByMachine, daysToGetPaid, estimateByJob, invoicedByJob, invoicedByMonth, jobsVsEstimate, revenuePerMachineHour, runHoursByJob, topCustomersInvoiced } from "@/lib/overview-metrics";

export type TileKeys = ReadonlySet<string>;
/** Something of the dashboard's own on the Needs attention list. */
export type DashboardAttentionItem = { key: string; title: string; detail: string; href: string };
type MonthFigure = { month: string; revenue: number };

const anyOf = (keys: TileKeys, ...wanted: string[]) => wanted.some((key) => keys.has(key));
const skipped = Promise.resolve(null);

export type TodayData = {
  moneyOwed: number | null;
  unpaidInvoices: number | null;
  owedByAge: AgeBucket[] | null;
  rfqsToQuote: number | null;
  attention: DashboardAttentionItem[];
  /** A read behind the attention list failed, so the list may be missing items. */
  attentionFailed: boolean;
};

const wantsRfqs = (keys: TileKeys, office: boolean) => !office && anyOf(keys, "leaks", "quote-pipeline");
/** A read behind the owner's first screen failed. */
export const todayFailed = (data: TodayData, keys: TileKeys, office = false) => data.attentionFailed || (wantsRfqs(keys, office) && data.rfqsToQuote === null);

/** The owner's first screen. The office sees no money, so nothing here is read for them. */
export async function loadToday(reads: DashboardReads, keys: TileKeys, office = false): Promise<TodayData> {
  const wantsMoney = !office && anyOf(keys, "leaks", "needs-attention", "money-owed", "money-by-age");
  const [money, quotes] = await Promise.all([
    wantsMoney ? reads.moneyTiles() : skipped,
    wantsRfqs(keys, office) ? reads.quoteTiles(["rfqs"]) : skipped,
  ]);
  const attention: DashboardAttentionItem[] = [];
  const toConfirm = money && !money.failed ? money.toConfirm ?? 0 : 0;
  if (toConfirm) attention.push({ key: "inv-payment-to-confirm", title: `${toConfirm} imported invoice${toConfirm === 1 ? "" : "s"}: payment to confirm`, detail: "Record the payment or confirm it is still owed. Not counted as money owed until checked.", href: "/invoices" });
  return {
    moneyOwed: money?.moneyOwed ?? null,
    unpaidInvoices: money?.unpaidInvoices ?? null,
    owedByAge: money?.owedByAge ?? null,
    rfqsToQuote: quotes?.rfqsToQuote ?? null,
    attention,
    attentionFailed: wantsMoney && (!money || money.failed),
  };
}

export type MoneyData = {
  /** Received per month (invoice_payments by date received, reversals included); null when that read failed. */
  revenue: MonthFigure[] | null;
  thisMonthRevenue: number | null;
  /** Invoiced ex VAT per month (issued invoices less issued credit notes, lib/overview-metrics); null when a read failed. */
  invoiced: MonthFigure[] | null;
  thisMonthInvoiced: number | null;
  /** Invoice date to paid, invoices paid in the last 90 days (lib/overview-metrics daysToGetPaid); null when the read failed. */
  daysToPay: { average: number | null; count: number } | null;
  /** Invoiced ex VAT per customer, last 6 months, credit notes off (lib/overview-metrics topCustomersInvoiced); null when a read failed. */
  customers: { rows: Array<{ customer: string; value: number }>; share: number | null; topCustomer: string | null } | null;
  /** Nightly owed snapshots (migration 116): "missing" while 116 is not applied (the sparkline is hidden); null when the read failed. */
  owedTrend: OwedTrend | null;
};

export async function loadMoney(reads: DashboardReads, keys: TileKeys): Promise<MoneyData> {
  const { months, since, ninetyDaysAgo } = reads.dates;
  const wantsMonths = anyOf(keys, "revenue-trend", "this-month-revenue");
  const wantsInvoiced = wantsMonths || keys.has("top-customers");
  const [payments, issued, credits, paid, owedTrend] = await Promise.all([
    wantsMonths ? reads.payments() : skipped,
    wantsInvoiced ? reads.issuedInvoices() : skipped,
    wantsInvoiced ? reads.creditNotes() : skipped,
    keys.has("avg-days-to-pay") ? reads.paidInvoices() : skipped,
    keys.has("money-by-age") ? reads.owedTrend() : skipped,
  ]);
  const out: MoneyData = { revenue: null, thisMonthRevenue: null, invoiced: null, thisMonthInvoiced: null, daysToPay: null, customers: null, owedTrend };
  if (payments) {
    const buckets = new Map(months.map((m) => [m.key, 0]));
    for (const row of payments) {
      if (!row.paid_on) continue;
      const key = String(row.paid_on).slice(0, 7);
      if (buckets.has(key)) buckets.set(key, toPence(Number(buckets.get(key) ?? 0)) / 100 + toPence(Number(row.amount || 0)) / 100);
    }
    out.revenue = months.map((m) => ({ month: m.month, revenue: Math.round(buckets.get(m.key) ?? 0) }));
    out.thisMonthRevenue = buckets.get(months[5].key) ?? 0;
  }
  if (issued && credits) {
    const byMonth = invoicedByMonth(issued, credits, months.map((m) => m.key));
    if (byMonth) {
      out.invoiced = months.map((m) => ({ month: m.month, revenue: Math.round(byMonth.get(m.key) ?? 0) }));
      out.thisMonthInvoiced = byMonth.get(months[5].key) ?? 0;
    }
    const top = topCustomersInvoiced(issued, credits, since);
    out.customers = top ? { rows: top.rows, share: top.share, topCustomer: top.topCustomer } : null;
  }
  if (paid) out.daysToPay = daysToGetPaid(paid, ninetyDaysAgo);
  return out;
}

export type WorkData = {
  /** Open jobs: Not started + Running + Waiting for inspection (Complete not counted), as the Job Board's Open jobs tile. */
  openJobs: number | null;
  dueThisWeek: number | null;
  /** The last day of the window dueThisWeek was counted over (YYYY-MM-DD), so the label shows the date the count used. */
  dueBy: string;
  lateJobs: number | null;
  onTimeJobs: number | null;
  jobsStatus: JobsByStatus | null;
  workDue: Array<{ date: string; count: number }> | null;
  /** From lib/dashboard-tile-figures, by the same rules as the Quotes page. `rfqsToQuote` only for the office; the owner's is in TodayData. */
  quotes: QuoteTiles | null;
  /** Every invoice marked paid (the pipeline's "Invoices paid", owner only). */
  paidInvoices: number | null;
};

export async function loadWork(reads: DashboardReads, keys: TileKeys, office = false): Promise<WorkData> {
  const { today, weekEnd } = reads.dates;
  const parts: QuotePart[] = [];
  if (anyOf(keys, "open-quotes", "quote-pipeline")) parts.push("open");
  if (keys.has("quotes-sent")) parts.push("sent");
  if (keys.has("quotes-won")) parts.push("won");
  if (keys.has("quote-outcomes")) parts.push("outcomes");
  if (office && anyOf(keys, "rfqs-to-quote", "quote-pipeline")) parts.push("rfqs");
  const [jobs, quotes, paidInvoices] = await Promise.all([
    anyOf(keys, "open-jobs", "jobs-late-on-time", "jobs-by-status", "work-due") ? reads.activeJobs() : skipped,
    parts.length ? reads.quoteTiles(parts) : skipped,
    !office && keys.has("quote-pipeline") ? reads.paidInvoiceCount() : skipped,
  ]);
  const figures = jobs ? activeJobFigures(jobs, today, weekEnd) : null;
  return {
    openJobs: figures?.openJobs ?? null,
    dueThisWeek: figures?.openDue ?? null,
    dueBy: weekEnd,
    lateJobs: figures?.late ?? null,
    onTimeJobs: figures?.onTime ?? null,
    jobsStatus: figures ? jobsByStatus(figures.open, today) : null,
    workDue: figures ? workloadDue(figures.open, today) : null,
    quotes,
    paidInvoices,
  };
}

export type FinishedData = {
  onTime: Array<{ month: string; percent: number | null; finished: number }> | null;
  rft: ReturnType<typeof rightFirstTime> | null;
  /** Recorded run hours against planned hours for jobs finished in the last 90 days; `value` null when none has both; null when a read failed. */
  vsEstimate: { value: ReturnType<typeof jobsVsEstimate> } | null;
};

/** The finished jobs, with their planned hours when those are wanted. If only the plans can't be read, Finished on time still has its jobs. */
async function finishedJobs(reads: DashboardReads, withPlans: boolean): Promise<{ jobs: FinishedJob[] | null; hasPlans: boolean }> {
  const planned = withPlans ? await reads.finishedJobsWithPlans() : null;
  return planned ? { jobs: planned, hasPlans: true } : { jobs: await reads.finishedJobs(), hasPlans: false };
}

export async function loadFinished(reads: DashboardReads, keys: TileKeys): Promise<FinishedData> {
  const { months, ninetyDaysAgo, nowIso } = reads.dates;
  const wantsEstimate = keys.has("jobs-vs-estimate");
  const [finished, inspections, runs] = await Promise.all([
    wantsEstimate || keys.has("on-time-delivery") ? finishedJobs(reads, wantsEstimate) : skipped,
    keys.has("right-first-time") ? reads.inspections() : skipped,
    wantsEstimate ? reads.machineRuns() : skipped,
  ]);
  const jobs = finished?.jobs ?? null;
  let vsEstimate: FinishedData["vsEstimate"] = null;
  if (jobs && finished?.hasPlans && runs) {
    // Jobs vs estimate: jobs finished in the last 90 days, run hours against their planned machine hours (job_machines, 042).
    const recent = jobs.filter((job) => job.finished_at && toDateInput(job.finished_at) >= ninetyDaysAgo);
    // In id order, whatever order they were read in: hours are fractions, so adding them in another order could move the last digit.
    vsEstimate = { value: jobsVsEstimate(recent.map((job) => String(job.id)).sort(), estimateByJob(recent.flatMap((job) => job.job_machines ?? [])), runHoursByJob(runs, nowIso)) };
  }
  return {
    onTime: jobs ? onTimeByMonth(jobs, months) : null,
    rft: inspections ? rightFirstTime(inspections.map((row) => ({ job_id: String(row.job_id), result: String(row.result), inspected_at: String(row.inspected_at) }))) : null,
    vsEstimate,
  };
}

export type MachinesData = {
  machines: MachineLoad[] | null;
  /** Recorded cutting hours this week per machine (machine_runs, overlaps once); null when the runs or machines read failed. */
  cutting: { total: number; machines: Array<{ id: string; name: string; hours: number }> } | null;
  /** £ invoiced per recorded machine hour, last 90 days, jobs with both only; `value` null when no job has both; null when a read failed. */
  perMachineHour: { value: ReturnType<typeof revenuePerMachineHour> } | null;
};

export async function loadMachines(reads: DashboardReads, keys: TileKeys): Promise<MachinesData> {
  const { monday, ninetyDaysAgo, nowIso } = reads.dates;
  const wantsLoad = keys.has("machine-load");
  const wantsCutting = keys.has("cutting-time");
  const wantsPerHour = keys.has("per-machine-hour");
  const [machines, bookings, runs, issued] = await Promise.all([
    wantsLoad || wantsCutting ? reads.machines() : skipped,
    wantsLoad ? reads.weekBookings() : skipped,
    wantsCutting || wantsPerHour ? reads.machineRuns() : skipped,
    wantsPerHour ? reads.issuedInvoices() : skipped,
  ]);
  let cutting: MachinesData["cutting"] = null;
  if (runs && machines) {
    // Cutting time this week: machine_runs from Monday to now, per machine (lib/overview-metrics cuttingHoursByMachine).
    const perMachine = cuttingHoursByMachine(runs, monday.toISOString(), nowIso);
    const cut = machines
      .map((m) => ({ id: String(m.id), name: String(m.name ?? "Machine"), hours: perMachine.get(String(m.id)) ?? 0 }))
      .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name));
    cutting = { total: Math.round(cut.reduce((sum, m) => sum + m.hours, 0) * 10) / 10, machines: cut };
  }
  return {
    machines: machines && bookings ? machineLoad(machines.map((m) => ({ ...m, id: String(m.id) })), bookings.map((b) => ({ ...b, machine_id: String(b.machine_id) })), monday) : null,
    cutting,
    // £ per machine hour: invoiced ex VAT on jobs invoiced in the last 90 days over the run hours recorded on those jobs. The cut-offs compare
    // unrounded hours.
    perMachineHour: runs && issued ? { value: revenuePerMachineHour(invoicedByJob(issued, ninetyDaysAgo), runHoursByJob(runs, nowIso, true)) } : null,
  };
}
