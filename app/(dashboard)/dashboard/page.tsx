"use client";

/**
 * BOUNDARY (module 7, Dashboard): read-only operational and financial overview route.
 * Inputs: signed-in user role/org context, and each part's figures as lib/dashboard/use-overview loads them (kept per company between visits).
 * Outputs: Admin, Office, Workshop, and Viewer dashboard summaries with zero writes.
 * Must not change: no figure is worked out here beyond its wording; a figure still loading or not read is a dash with the reason, never 0;
 * all financial metrics continue delegating to lib/overview-metrics.ts and lib/dashboard-tile-figures.ts;
 * every invoice amount says whether VAT is in it (lib/dashboard-vat-words; invoiced figures are ex VAT).
 */

import { useEffect, useState } from "react";
import { AlertCircle, Clock, FileText, Layers } from "lucide-react";

import { AiHelperDashboardLink } from "@/components/ai-helper/dashboard-link";
import { ColumnToggle } from "@/components/column-toggle";
import { BarList, LightDot, Panel, SplitBar } from "@/components/dashboard-panels";
import { AttentionList } from "@/components/dashboard/attention-list";
import { DashboardRedesign } from "@/components/dashboard/dashboard-redesign";
import { DueColumns, PercentLine, RevenueLine, Sparkline, warmCharts } from "@/components/dashboard/lazy-charts";
import { MaybeLink } from "@/components/dashboard/maybe-link";
import { DashboardUpdatingNote } from "@/components/dashboard/updating-note";
import { OverviewJump, OverviewLeaks, OverviewOthers, OverviewSection } from "@/components/overview";
import { StatTile, toneFromAccent } from "@/components/stat-tile";
import { StatusBadge } from "@/components/status-badge";
import { TeamWeek } from "@/components/team-week";
import { UnrecognisedNetworkBanner } from "@/components/time/unrecognised-network-banner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { A_SCREENFUL, HeldRoom } from "@/components/ui/held-room";
import { ReadyLink } from "@/components/ui/ready-link";
import { Skeleton } from "@/components/ui/skeleton";
import { MyJobs } from "@/components/workshop/my-jobs";
import { WholeFloor } from "@/components/workshop/whole-floor";
import { useApprovalCount } from "@/lib/approval-count";
import type { AttentionRole } from "@/lib/attention-items";
import { useCompanyProfile } from "@/lib/company";
import { lights, type Light } from "@/lib/dashboard-analytics";
import { useOverview, useWorkshopDashboard } from "@/lib/dashboard/use-overview";
import { overdueOwed as overdueFromBuckets } from "@/lib/dashboard-tile-figures";
import { dashboardTileKeysFor, kpiGridClass, statGridClass } from "@/lib/dashboard-tiles";
import { totalVatWords } from "@/lib/dashboard-vat-words";
import { fmtDateText, fmtDateTime, fmtDueBy } from "@/lib/dates";
import { attendanceReadable } from "@/lib/floor-attendance";
import { hasReworkTag, stageLabel, stageOf } from "@/lib/job-flow";
import { gbp } from "@/lib/money";
import { useColumnVisibility } from "@/lib/org-settings";
import { attentionSummary, fleetLoad, floorNow, leaksFrom, otherAttention, revenueVsLastMonth } from "@/lib/overview";
import { MIN_TOTAL_MACHINE_HOURS, NOT_ENOUGH_MACHINE_TIME } from "@/lib/overview-metrics";
import { useCanOpen } from "@/lib/use-destinations";
import { useUser } from "@/lib/use-user";
import { companyVat } from "@/lib/vat";
import { cn } from "@/lib/utils";

const DASH = "—";

const num = (value: number | null | undefined, loading: boolean) => (loading || value === null || value === undefined ? DASH : String(value));
const money = (value: number | null | undefined, loading: boolean) => (loading || value === null || value === undefined ? DASH : gbp(value, 0));

function getGreeting(name?: string | null) {
  const hour = new Date().getHours();
  const first = name?.trim().split(/\s+/)[0];
  const base = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return first ? `${base}, ${first}` : base;
}

/** A traffic light as a tile's dot tone (components/stat-tile). */
const LIGHT_TONE: Record<Light, "good" | "warn" | "bad" | "info" | "neutral"> = { green: "good", amber: "warn", red: "bad", blue: "info", none: "neutral" };

function KpiCard({ label, value, subtext, hint, href, accent = "border-l-blue-500", light, valueClass }: { label: string; value: string; subtext: string; hint?: string; icon?: React.ElementType; href?: string; accent?: string; light?: Light; valueClass?: string }) {
  const tone = light ? LIGHT_TONE[light] : toneFromAccent(accent);
  const canOpen = useCanOpen();
  // A tile is a link only when its page opens for this person in this view (no link to an "Access denied" page).
  return <StatTile label={label} value={value} sub={subtext} hint={hint} href={href && canOpen(href) ? href : undefined} tone={tone} valueClassName={tone === "bad" && valueClass ? "text-red-600" : undefined} />;
}

function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <Card><CardContent className="flex flex-wrap items-center justify-between gap-3 p-5"><p className="text-sm text-red-700">{message}</p><Button variant="outline" onClick={onRetry}>Retry</Button></CardContent></Card>;
}

/** What a panel of rows says until its rows are in: about as tall as those rows, so the panels below don't move when they arrive. */
function Waiting({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn("flex min-h-[9.25rem] items-center justify-center py-6 text-center text-sm text-muted-foreground", className)}>{children}</p>;
}

function AdminDashboard({ office = false }: { office?: boolean }) {
  const { activeRole, profile } = useUser();
  const canOpen = useCanOpen();
  const { isVisible, loaded: tilesKnown } = useColumnVisibility("dashboard");
  const { present, nearly, below, today, attention, money: moneyPart, work, finished, machines, team, chartsWanted, updating, error, retry } = useOverview({ office, orgId: profile?.organization_id ?? null, isVisible, ready: tilesKnown !== false });
  useEffect(() => { if (chartsWanted) warmCharts(); }, [chartsWanted]);
  const t = today.data;
  const m = moneyPart.data;
  const w = work.data;
  const quotes = w?.quotes ?? null;
  // Who is clocked in right now, for the People heading. Clock records are readable by admin and office only (lib/floor-attendance),
  // and only the owner's Overview shows the figure.
  const readsClocks = !office && attendanceReadable(activeRole);
  // The Revenue panel and This month's tile show one series at a time: invoiced ex VAT (the default) or money received.
  const [revenueBasis, setRevenueBasis] = useState<"invoiced" | "received">("invoiced");
  const series = revenueBasis === "invoiced" ? m?.invoiced ?? null : m?.revenue ?? null;
  const thisMonthSeries = revenueBasis === "invoiced" ? m?.thisMonthInvoiced : m?.thisMonthRevenue;
  const revenueTotal = series ? series.reduce((sum, row) => sum + row.revenue, 0) : null;
  // The three late buckets added in whole pence (lib/dashboard-tile-figures overdueOwed), never pounds as floats.
  const overdueOwed = overdueFromBuckets(t?.owedByAge ?? null);
  // Owed and received amounts have VAT in them (invoices.total); the shell has already read the profile, so this is no extra read.
  const { profile: company } = useCompanyProfile();
  if (nearly) return null;
  const vatWords = totalVatWords(companyVat(company).registered);
  const incVat = vatWords ? ` ${vatWords}` : "";
  const kpis: Array<[string, React.ReactNode]> = [
    office
      ? ["rfqs-to-quote", <KpiCard key="rfqs-to-quote" label="RFQs to quote" value={num(quotes?.rfqsToQuote, work.loading)} subtext="Outstanding: no quote yet" icon={FileText} href="/rfq" light={quotes?.rfqsToQuote ? "amber" : "none"} />]
      : ["money-owed", <KpiCard key="money-owed" label="Money owed" value={money(t?.moneyOwed, today.loading)} subtext={t?.unpaidInvoices != null ? `Across ${t.unpaidInvoices} invoice${t.unpaidInvoices === 1 ? "" : "s"}${overdueOwed ? `, ${gbp(overdueOwed, 0)} overdue` : ""}${t.moneyOwed && vatWords ? `, ${vatWords}` : ""}` : "Unpaid invoices"} hint="Green: nothing overdue. Red: money is past its due date." icon={AlertCircle} href="/invoices" light={lights.moneyOwed(t?.moneyOwed ?? null, overdueOwed)} valueClass="text-red-600" />],
    ["open-jobs", <KpiCard key="open-jobs" label="Open jobs" value={num(w?.openJobs, work.loading)} subtext={w?.dueThisWeek != null ? `${w.dueThisWeek} due by ${fmtDueBy(w.dueBy)}${w.jobsStatus?.overdue ? `, ${w.jobsStatus.overdue} late` : ""}` : "Not started, running or waiting"} hint="Not started + Running + Waiting for inspection. Complete jobs are not counted. Due by: a required or due date from today (included) to that day. Late: not finished and past its required date, the Job Board's Late. Amber: something due within 7 days. Red: something late." icon={Layers} href="/jobs" light={lights.openJobs(w?.jobsStatus ?? null)} />],
    ["open-quotes", <KpiCard key="open-quotes" label="Open quotes" value={num(quotes?.openQuotes, work.loading)} subtext={quotes?.pipelineValue != null ? `${gbp(quotes.pipelineValue, 0)} awaiting reply` : "Sent, awaiting reply"} icon={FileText} href="/quotes" light="none" />],
  ];
  const shownKpis = kpis.filter(([key]) => isVisible(key));
  const lastOnTime = finished.data?.onTime ? [...finished.data.onTime].reverse().find((m) => m.percent !== null)?.percent ?? null : null;
  // This month so far against last month, and all machines together: from the same rows as the Revenue and Machine load panels (lib/overview).
  const revenueCompare = revenueVsLastMonth(series, moneyPart.loading, (v) => gbp(v, 0), revenueBasis);
  const fleet = fleetLoad(machines.data?.machines ?? null, machines.loading);
  // A figure whose read failed is a dash with "Couldn't load this." (never 0); while loading, a dash with "Loading…".
  const waitingFor = (part: { loading: boolean }) => (part.loading ? "Loading…" : "Couldn't load this.");
  const daysAvg = m?.daysToPay?.average ?? null;
  const won = quotes?.quotesWon ?? null;
  const estimate = finished.data?.vsEstimate ?? null;
  const stats = ([
    // invoices (issued, ex VAT, less credit notes) or invoice_payments (by date received), as the Revenue panel's selector says.
    ["this-month-revenue", `This month, ${revenueBasis === "invoiced" ? "invoiced ex VAT" : `received${incVat}`}`, money(thisMonthSeries, moneyPart.loading), revenueCompare.detail, "/invoices", "none"],
    // quotes.sent_at in this calendar month (lib/quote-status sentSince).
    ["quotes-sent", "Quotes sent", num(quotes?.quotesSentThisMonth, work.loading), "Sent this month", "/quotes", "none"],
    // jobs: unfinished and past their required date, against unfinished with a date and not late (lib/job-status).
    ["jobs-late-on-time", "Jobs late / on time", w && w.lateJobs !== null && w.onTimeJobs !== null ? `${w.lateJobs} / ${w.onTimeJobs}` : DASH, "Jobs not finished, by required date", "/jobs", w && w.lateJobs !== null ? (w.lateJobs ? "red" : "green") : "none"],
    // invoices marked paid in the last 90 days: invoice date to paid (lib/overview-metrics daysToGetPaid).
    ["avg-days-to-pay", "Average days to pay", daysAvg !== null ? `${Math.round(daysAvg)} days` : DASH,
      !m?.daysToPay ? waitingFor(moneyPart) : m.daysToPay.count ? `Invoice date to paid, ${m.daysToPay.count} paid in the last 90 days` : "Nothing paid in the last 90 days", "/invoices", lights.daysToPay(daysAvg)],
    // quotes accepted this month by quotes.accepted_at (lib/overview-metrics quotesWon); an accepted quote with no date is not guessed.
    ["quotes-won", "Quotes won", won ? String(won.count) : DASH,
      !won ? waitingFor(work) : `Accepted this month${won.undated ? ` · ${won.undated} accepted with no date not counted` : ""}`, "/quotes", "none"],
    // machine_runs hours against job_machines.estimated_hours, jobs finished in the last 90 days with both (lib/overview-metrics).
    ["jobs-vs-estimate", "Jobs vs estimate", estimate?.value ? `${estimate.value.percent}%` : DASH,
      !estimate ? waitingFor(finished) : estimate.value ? `Run time of planned, ${estimate.value.jobs} job${estimate.value.jobs === 1 ? "" : "s"} finished in 90 days, ${estimate.value.over} over` : "No finished job in 90 days has both a plan and run time", "/jobs",
      !estimate?.value ? "none" : estimate.value.percent > 110 ? "red" : estimate.value.percent > 100 ? "amber" : "green"],
  ] as Array<[string, string, string, string, string, Light]>).filter(([key]) => isVisible(key));
  const showAttention = isVisible("needs-attention");
  const showPipeline = isVisible("quote-pipeline");
  const topRow = [!office && isVisible("revenue-trend"), !office && isVisible("money-by-age"), isVisible("quote-outcomes")].filter(Boolean).length;
  const opsRow = [isVisible("jobs-by-status"), isVisible("on-time-delivery"), isVisible("right-first-time")].filter(Boolean).length;
  const loadRow = [isVisible("machine-load"), isVisible("work-due"), !office && isVisible("top-customers")].filter(Boolean).length;
  const rowCols = (n: number) => (["", "", "lg:grid-cols-2", "lg:grid-cols-3"][n] ?? "");

  // Each panel is built once; the office view and the owner's Overview arrange them differently.
  // The selector is always drawn (loading or not) and keeps its size, so switching or loading never moves the page. On a phone the total
  // keeps room for two lines, which "received inc VAT where charged" needs.
  const basisButton = (basis: "invoiced" | "received", label: string) => (
    <button type="button" aria-pressed={revenueBasis === basis} onClick={() => setRevenueBasis(basis)} data-testid={`revenue-basis-${basis}`}
      className={`px-2 py-1 text-[0.8125rem] font-semibold transition pointer-coarse:min-h-11 ${revenueBasis === basis ? "bg-brand text-brand-ink" : "text-muted-foreground hover:bg-canvas hover:text-ink"}`}>{label}</button>
  );
  const revenuePanel = (className?: string) => <Panel title="Revenue, last 6 months" meta={<span className="inline-flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
    <span role="group" aria-label="Revenue shown as" className="inline-flex border border-line">{basisButton("invoiced", "Invoiced ex VAT")}{basisButton("received", "Received")}</span>
    <span data-testid="revenue-total" className={incVat ? "max-sm:min-h-10" : undefined}>{revenueTotal !== null ? `${gbp(revenueTotal, 0)} ${revenueBasis === "invoiced" ? "invoiced ex VAT" : `received${incVat}`}` : DASH}</span>
  </span>} href={canOpen("/invoices") ? "/invoices" : undefined} className={className}>
    {series ? <RevenueLine data={series} label={revenueBasis === "invoiced" ? "Invoiced ex VAT" : `Received${incVat}`} /> : <p className="flex h-56 items-center justify-center text-sm text-muted-foreground">{waitingFor(moneyPart)}</p>}
  </Panel>;
  // The owed trend: nightly snapshots only (migration 116), nothing filled in. Hidden while 116 is not applied; a dash when the read failed.
  // Its room is kept while it loads, so the sections below don't move when it is drawn.
  const trend = m?.owedTrend;
  const owedTrendBlock = moneyPart.loading ? (
    <div className="border-t border-line pt-3"><p className="text-[0.8125rem] text-muted-foreground">Loading…</p><div className="h-16" /></div>
  ) : !m || trend?.state === "missing" ? null : !trend ? (
    <p className="border-t border-line pt-3 text-sm text-muted-foreground" data-testid="owed-trend">{DASH} Couldn&apos;t load this.</p>
  ) : trend.points.length < 2 ? (
    <p className="border-t border-line pt-3 text-sm text-muted-foreground" data-testid="owed-trend">The trend starts once two nightly figures have been taken.</p>
  ) : (
    <div className="border-t border-line pt-3" data-testid="owed-trend">
      <p className="text-[0.8125rem] text-muted-foreground">Owed each night{incVat}, {trend.points.length} nights from {fmtDueBy(trend.points[0].date)}</p>
      <Sparkline data={trend.points.map((p) => ({ date: fmtDueBy(p.date), value: p.owed }))} label={`Owed${incVat}`} />
    </div>
  );
  const owedPanel = <Panel title="Money owed by age" meta={t?.moneyOwed != null ? `${gbp(t.moneyOwed, 0)}${t.moneyOwed ? incVat : ""}` : undefined} href={canOpen("/invoices") ? "/invoices" : undefined}>
    {t?.owedByAge && !t.owedByAge.some((b) => b.value > 0) ? <p className="py-6 text-center text-sm text-muted-foreground">Nothing owed.</p> : t?.owedByAge ? <div className="space-y-3"><SplitBar parts={t.owedByAge} /><ul className="divide-y divide-line/70">{t.owedByAge.map((b) => <li key={b.key} className="flex items-center gap-2 py-2 text-sm"><LightDot light={b.value > 0 ? b.light : "none"} /><span className="text-ink">{b.label}</span><span className="ml-auto font-semibold tabular-nums text-ink">{gbp(b.value, 0)}</span></li>)}</ul></div> : <Waiting>{waitingFor(today)}</Waiting>}
    {owedTrendBlock}
  </Panel>;
  const quotesPanel = <Panel title="Quotes, last 90 days" meta={quotes?.quotes90?.winRate != null ? `Win rate ${quotes.quotes90.winRate}%` : undefined} href={canOpen("/quotes") ? "/quotes" : undefined}>
    {quotes?.quotes90 ? <BarList rows={quotes.quotes90.outcomes.map((o) => ({ key: o.key, label: o.label, value: o.count, light: o.key === "accepted" ? "green" as const : o.key === "expired" ? "amber" as const : o.key === "rejected" ? "none" as const : undefined, colour: o.key === "sent" ? "var(--brand-accent)" : undefined }))} empty="No quotes sent in the last 90 days." /> : <Waiting>{waitingFor(work)}</Waiting>}
  </Panel>;
  const statTiles = (keys: string[]) => stats.filter(([key]) => keys.includes(key)).map(([key, label, value, sub, href, light]) => (
    <StatTile key={key} label={label} value={value} sub={sub} href={canOpen(href) ? href : undefined} tone={LIGHT_TONE[light]} valueClassName="text-2xl" />
  ));
  const jobsStatusPanel = <Panel title="Open jobs by status" meta={w?.jobsStatus ? `${w.jobsStatus.notStarted + w.jobsStatus.running + w.jobsStatus.waiting} open` : undefined} href={canOpen("/jobs") ? "/jobs" : undefined}>
    {w?.jobsStatus ? <BarList rows={[
      { key: "not-started", label: "Not started", value: w.jobsStatus.notStarted, colour: "var(--muted-foreground)" },
      { key: "running", label: "Running", value: w.jobsStatus.running, colour: "var(--brand-accent)" },
      { key: "waiting", label: "Waiting for inspection", value: w.jobsStatus.waiting, light: "amber" },
      { key: "overdue", label: "Late", value: w.jobsStatus.overdue, light: "red" },
    ]} empty="No open jobs." /> : <Waiting>{waitingFor(work)}</Waiting>}
  </Panel>;
  const onTimePanel = <Panel title="Finished on time" meta={lastOnTime !== null ? <span className="inline-flex items-center gap-2"><LightDot light={lights.percent(lastOnTime, 95, 85)} />{lastOnTime}% latest month</span> : undefined}>
    {finished.data?.onTime ? <PercentLine data={finished.data.onTime} target={95} /> : <p className="flex h-44 items-center justify-center text-sm text-muted-foreground">{waitingFor(finished)}</p>}
    <p className="mt-2 text-[0.8125rem] text-muted-foreground">Finished jobs only: finished on or before their required date. Jobs with no date are left out.</p>
  </Panel>;
  const rftPanel = <Panel title="Right first time" meta="Last 6 months">
    {finished.data?.rft ? (finished.data.rft.percent === null ? <p className="py-6 text-center text-sm text-muted-foreground">No inspections in the last 6 months.</p> : (
      <div className="flex h-full flex-col justify-center gap-2 py-2">
        <div className="flex items-center gap-3"><LightDot light={lights.percent(finished.data.rft.percent, 95, 85)} className="size-3" /><span className="text-[2.5rem] font-semibold leading-none tabular-nums text-ink">{finished.data.rft.percent}%</span></div>
        <span className="text-sm text-muted-foreground">{finished.data.rft.jobs} job{finished.data.rft.jobs === 1 ? "" : "s"} inspected, {finished.data.rft.failedFirst} failed first inspection</span>
      </div>
    )) : <Waiting className="min-h-[5.25rem]">{waitingFor(finished)}</Waiting>}
  </Panel>;
  const machinePanel = <Panel title="Machine load this week" meta={<span data-testid="machine-load-overall" title={fleet.percent === null ? fleet.detail : undefined}>{fleet.percent === null ? DASH : fleet.detail}</span>} href={canOpen("/schedule") ? "/schedule" : undefined}>
    {machines.data?.machines ? <BarList rows={machines.data.machines.map((m) => ({ key: m.id, label: m.name, value: m.percent, light: m.percent > 100 ? "red" as const : m.percent >= 85 ? "amber" as const : "green" as const }))} format={(v) => `${v}%`} empty="No machines booked this week." /> : <Waiting>{waitingFor(machines)}</Waiting>}
  </Panel>;
  const workDuePanel = <Panel title="Work coming due" meta="Next 14 days" href={canOpen("/jobs") ? "/jobs" : undefined}>
    {w?.workDue ? <DueColumns data={w.workDue} /> : <p className="flex h-44 items-center justify-center text-sm text-muted-foreground">{waitingFor(work)}</p>}
  </Panel>;
  // invoices (issued, ex VAT) less credit_notes, per customer, last 6 months; the share is the largest customer's part of everyone's total.
  const customersPanel = <Panel title="Top customers" meta={<span data-testid="top-customer-share">{m?.customers?.share != null  ? `Largest ${m.customers.share}% of invoiced` : "Invoiced ex VAT, last 6 months"}</span>}>
    {m?.customers ? <BarList rows={m.customers.rows.map((c) => ({ key: c.customer, label: c.customer, value: c.value }))} format={(v) => gbp(v, 0)} empty="Nothing invoiced in the last 6 months." /> : <Waiting>{waitingFor(moneyPart)}</Waiting>}
    <p className="mt-2 text-[0.8125rem] text-muted-foreground">Invoiced ex VAT in the last 6 months, credit notes taken off.</p>
  </Panel>;
  // machine_runs this week (Monday to now), per machine, overlaps once (lib/overview-metrics cuttingHoursByMachine). Not booked hours.
  const cuttingPanel = <Panel title="Cutting time this week" meta={<span data-testid="cutting-total">{machines.data?.cutting  ? `${machines.data.cutting.total}h recorded` : DASH}</span>} href={canOpen("/schedule") ? "/schedule" : undefined}>
    {machines.data?.cutting ? <BarList rows={machines.data.cutting.machines.map((m) => ({ key: m.id, label: m.name, value: m.hours, colour: "var(--brand)" }))} format={(v) => `${v}h`} empty="No machine runs recorded this week." /> : <Waiting>{waitingFor(machines)}</Waiting>}
    <p className="mt-2 text-[0.8125rem] text-muted-foreground">Recorded machine runs, paused time left out. Machine load is the booked hours.</p>
  </Panel>;
  // invoices (ex VAT, last 90 days) on jobs over machine_runs hours on those same jobs; jobs without both are left out, never spread.
  const pmh = machines.data?.perMachineHour ?? null;
  const perHourTile = <StatTile key="per-machine-hour" label="£ per machine hour" value={pmh?.value?.enough ? gbp(pmh.value.perHour, 0) : DASH}
    sub={!pmh ? waitingFor(machines) : pmh.value && !pmh.value.enough ? `${NOT_ENOUGH_MACHINE_TIME} (${pmh.value.hours}h of ${MIN_TOTAL_MACHINE_HOURS}h)` : pmh.value ? `${gbp(pmh.value.revenue, 0)} invoiced ex VAT over ${pmh.value.hours}h on ${pmh.value.jobs} job${pmh.value.jobs === 1 ? "" : "s"}, last 90 days` : "No job invoiced in 90 days has 0.5h or more of recorded run time"}
    href={canOpen("/invoices") ? "/invoices" : undefined} tone="neutral" valueClassName="text-2xl" />;
  const pipelinePanel = (className?: string) => <MaybeLink href="/quotes" allowed={canOpen("/quotes")} className={className}><Card className={`h-full transition ${canOpen("/quotes") ? "cursor-pointer hover:bg-slate-50" : ""}`}><CardHeader><CardTitle>Quote pipeline</CardTitle></CardHeader><CardContent className="grid auto-rows-fr grid-cols-2 gap-3">{([["RFQs outstanding", office ? quotes?.rfqsToQuote : t?.rfqsToQuote, office ? work.loading : today.loading], ["Quotes awaiting reply", quotes?.openQuotes, work.loading], ["Accepted", quotes?.acceptedQuotes, work.loading], ...(office ? [] : [["Invoices paid", w?.paidInvoices, work.loading]])] as Array<[string, number | null | undefined, boolean]>).map(([label, value, loading]) => (
    <div key={label} className="flex min-h-24 min-w-0 flex-col justify-between gap-2 rounded-lg bg-canvas p-3 text-ink"><span className="text-sm leading-tight text-muted-foreground">{label}</span><span className="text-2xl font-semibold leading-none tabular-nums">{num(value, loading)}</span></div>
  ))}</CardContent></Card></MaybeLink>;

  if (!office) {
    // The owner's Overview: what needs you today first, then how the business is doing, section by section (lib/overview).
    const showLeaks = isVisible("leaks");
    const kpiTile = (key: string) => shownKpis.filter(([k]) => k === key).map(([, tile]) => tile);
    const moneyTiles = [...kpiTile("money-owed"), ...statTiles(["this-month-revenue", "avg-days-to-pay"])];
    const moneyPanels = [isVisible("revenue-trend") && revenuePanel(), isVisible("money-by-age") && owedPanel, isVisible("top-customers") && customersPanel].filter(Boolean);
    const workTiles = [...kpiTile("open-jobs"), ...kpiTile("open-quotes"), ...statTiles(["quotes-sent", "jobs-late-on-time", "quotes-won", "jobs-vs-estimate"])];
    const workPanels = [isVisible("quote-outcomes") && quotesPanel, isVisible("jobs-by-status") && jobsStatusPanel, isVisible("on-time-delivery") && onTimePanel, isVisible("right-first-time") && rftPanel, isVisible("work-due") && workDuePanel, showPipeline && pipelinePanel()].filter(Boolean);
    const machineTiles = [isVisible("per-machine-hour") && perHourTile].filter(Boolean) as React.ReactNode[];
    const machinePanels = [isVisible("machine-load") && machinePanel, isVisible("cutting-time") && cuttingPanel].filter(Boolean);
    const leaks = leaksFrom(attention.data, { rfqsToQuote: t?.rfqsToQuote ?? null, overdueOwed, money: (v) => gbp(v, 0), vatWords }, attention.error !== null);
    // The Today figure counts the Needs attention card's list: its sections plus the Dashboard's own items (TodayData.attention).
    const summary = attentionSummary(attention.data, today.loading ? { count: null, failed: false } : t ? { count: t.attention.length, failed: t.attentionFailed } : { count: null, failed: true }, attention.error !== null);
    // The People figure: a dash with the reason while loading or when the clock records couldn't be read in full, never 0 (lib/overview).
    const peopleFigure = floorNow(team.data?.clocked ?? null, team.loading).figure;
    // What the figure counts beyond the leak tiles, listed under them so the figure always matches what is on screen (lib/overview).
    const others = otherAttention(attention.data, today.loading || !t ? { items: null, failed: !today.loading } : { items: t.attention, failed: t.attentionFailed }, attention.error !== null);
    const needsWaiting = today.loading || attention.loading;
    const needsFailed = !t || attention.error !== null;
    // Up to four tiles share one row; five or six (the Work row with everything shown) go two then three across, never a squeezed row.
    const tileRow = (tiles: React.ReactNode[]) => tiles.length ? <div className={`grid gap-4 ${tiles.length > 4 ? "sm:grid-cols-2 xl:grid-cols-3" : statGridClass(tiles.length)}`}>{tiles}</div> : null;
    const panelGrid = (panels: React.ReactNode[]) => panels.length ? <div className={`grid gap-4 ${rowCols(Math.min(panels.length, 3))}`}>{panels.map((p, i) => <div key={i} className="contents">{p}</div>)}</div> : null;
    return (
      <>
        <DashboardUpdatingNote updating={updating} />
        {error ? <ErrorCard message={error} onRetry={retry} /> : null}
        <OverviewJump present={present} />
        {present.includes("today") ? <OverviewSection id="today" title="Today" figure={summary.total === null ? `${DASH} ${summary.detail}` : summary.detail} sub="Where work and money are slipping, and what needs doing">
          {/* What is still being read keeps the room it had last time, so nothing under it moves when it comes in (components/ui/held-room). */}
          {showLeaks ? <div>
            <HeldRoom place="overview-leaks" className="grid grid-cols-1" waiting={needsWaiting} failed={needsFailed}><OverviewLeaks leaks={leaks} /></HeldRoom>
            <HeldRoom place="overview-others" className="grid grid-cols-1" waiting={needsWaiting} failed={needsFailed}><OverviewOthers others={others} loading={today.loading || attention.loading} /></HeldRoom>
          </div> : null}
          {showAttention ? <HeldRoom place="overview-attention" className="grid gap-6 xl:grid-cols-3" usual={A_SCREENFUL} waiting={needsWaiting} failed={needsFailed}><AttentionList preloaded={attention} extra={t?.attention ?? []} extraFailed={t?.attentionFailed ?? false} extraLoading={today.loading} wide /></HeldRoom> : null}
        </OverviewSection> : null}
        {/* Drawn straight after Today, not with it (lib/dashboard/use-overview.ts). */}
        {below ? <>
        {present.includes("money") ? <OverviewSection id="money" title="Money" sub="What's coming in, from whom, and what's still owed" href="/invoices" linkLabel="Open invoicing">
          {tileRow(moneyTiles)}
          {panelGrid(moneyPanels)}
        </OverviewSection> : null}
        {present.includes("work") ? <OverviewSection id="work" title="Work" sub="Winning it, making it, and getting it out on time" href="/jobs" linkLabel="Open the Job Board">
          {tileRow(workTiles)}
          {panelGrid(workPanels)}
        </OverviewSection> : null}
        {present.includes("machines") ? <OverviewSection id="machines" title="Machines" sub="How busy each machine is this week, and what its time earns" href="/schedule" linkLabel="Machine schedule">
          {tileRow(machineTiles)}
          {panelGrid(machinePanels)}
        </OverviewSection> : null}
        {isVisible("team-week") ? <OverviewSection id="people" title="People" figure={readsClocks ? peopleFigure : undefined} sub="This week, from clock-ins · only admins see this" href="/time/week" linkLabel="Weekly hours">
          <TeamWeek team={team} />
        </OverviewSection> : null}
        </> : null}
      </>
    );
  }

  return (
    <>
      <DashboardUpdatingNote updating={updating} />
      {error ? <ErrorCard message={error} onRetry={retry} /> : null}
      {shownKpis.length ? <section className={`grid gap-4 ${kpiGridClass(shownKpis.length)}`}>{shownKpis.map(([, tile]) => tile)}</section> : null}

      {topRow ? <section className={`grid gap-4 ${topRow === 3 ? "xl:grid-cols-4" : rowCols(topRow)}`}>
        {!office && isVisible("revenue-trend") ? revenuePanel(topRow === 3 ? "xl:col-span-2" : undefined) : null}
        {!office && isVisible("money-by-age") ? owedPanel : null}
        {isVisible("quote-outcomes") ? quotesPanel : null}
      </section> : null}

      {!office && stats.length ? <section className={`grid gap-4 ${statGridClass(stats.length)}`}>
        {statTiles(stats.map(([key]) => key))}
      </section> : null}

      {opsRow ? <section className={`grid gap-4 ${rowCols(opsRow)}`}>
        {isVisible("jobs-by-status") ? jobsStatusPanel : null}
        {isVisible("on-time-delivery") ? onTimePanel : null}
        {isVisible("right-first-time") ? rftPanel : null}
      </section> : null}

      {loadRow ? <section className={`grid gap-4 ${rowCols(loadRow)}`}>
        {isVisible("machine-load") ? machinePanel : null}
        {isVisible("work-due") ? workDuePanel : null}
        {!office && isVisible("top-customers") ? customersPanel : null}
      </section> : null}

      {showAttention || showPipeline ? <section className="grid gap-6 xl:grid-cols-3">
        {showAttention ? <AttentionList preloaded={attention} wide={!showPipeline} /> : null}
        {showPipeline ? pipelinePanel(showAttention ? undefined : "xl:col-span-3") : null}
      </section> : null}
    </>
  );
}

/** The Job Board, with this job shown and highlighted (there is no separate job page; the board reads ?job=). */
const jobHref = (id: string) => `/jobs?job=${encodeURIComponent(id)}`;

function WorkshopDashboard({ role }: { role: AttentionRole }) {
  const { user, profile } = useUser();
  const canOpen = useCanOpen();
  const { isVisible } = useColumnVisibility("dashboard");
  const { figures, nearly, attention, floorStarts, updating } = useWorkshopDashboard({ role, orgId: profile?.organization_id ?? null, userId: user?.id ?? null, isVisible });
  const { data: d, loading, error, retry } = figures;
  if (nearly) return null;
  const kpis: Array<[string, React.ReactNode]> = [
    ["jobs-running", <KpiCard key="jobs-running" label="Jobs running" value={num(d?.running, loading)} subtext="Started, not finished" hint="Started, not finished (rework included)" icon={Layers} href="/jobs" />],
    ["due-this-week", <KpiCard key="due-this-week" label="Due within 7 days" value={num(d?.dueThisWeek, loading)} subtext={d ? `Today to ${fmtDueBy(d.dueBy)}` : "Today and the next 7 days"} hint="Jobs not finished with a required or due date from today (included) to 7 days on" icon={Clock} href="/jobs" />],
    ["delivery-notes", <KpiCard key="delivery-notes" label="Delivery notes" value={num(d?.deliveryNotes, loading)} subtext="Awaiting signature" icon={FileText} href="/delivery-notes" />],
  ];
  const shownKpis = kpis.filter(([key]) => isVisible(key));
  const showPriority = isVisible("priority-jobs");
  const showSchedule = isVisible("workshop-schedule");
  return (
    <>
      <DashboardUpdatingNote updating={updating} />
      {error ? <ErrorCard message={error} onRetry={retry} /> : null}
      {shownKpis.length ? <section className={`grid gap-4 ${kpiGridClass(shownKpis.length)}`}>{shownKpis.map(([, tile]) => tile)}</section> : null}
      {/* The person's jobs come first and are read last, so their room is kept: the cards under them don't come up and go again. */}
      {isVisible("my-jobs") ? (
        <HeldRoom place="workshop-my-jobs" className="min-w-0" usual={role === "workshop" ? A_SCREENFUL : 0} waiting={loading} failed={!d} filler={<Skeleton className="h-40" />}>
          {d?.myJobs && d.myJobs.length ? <MyJobs jobs={d.myJobs} role={role} canOpenJobs={canOpen("/jobs")} /> : null}
        </HeldRoom>
      ) : null}
      {isVisible("needs-attention") ? (
        <section>
          <HeldRoom place="workshop-attention" className="grid gap-6 xl:grid-cols-3" usual={A_SCREENFUL} waiting={attention.loading} failed={attention.error !== null}><AttentionList preloaded={attention} /></HeldRoom>
        </section>
      ) : null}
      {showPriority || showSchedule ? <section className={`grid gap-6 ${showPriority && showSchedule ? "xl:grid-cols-2" : ""}`}>
        {showPriority ? <Card><CardHeader><CardTitle>Priority Jobs</CardTitle></CardHeader><CardContent className="space-y-3">
          {loading ? <p className="text-sm text-slate-500">Loading...</p> : null}
          {!loading && d?.priorityJobs && !d.priorityJobs.length ? <p className="text-sm text-slate-500">No unfinished jobs.</p> : null}
          {!loading && !d?.priorityJobs ? <p className="text-sm text-slate-500">{DASH}</p> : null}
          {(d?.priorityJobs ?? []).map((job) => <MaybeLink href={jobHref(job.id)} allowed={canOpen("/jobs")} key={job.id} className="block rounded-lg border p-4 transition [a&]:hover:bg-slate-50"><p className="font-semibold">{job.jobNo} {job.description}</p>{hasReworkTag(job) ? <StatusBadge status="rework" className="mt-2" /> : <Badge className="mt-2 bg-brand text-brand-ink">{stageOf(job.stage) ? stageLabel(job.stage) : "Workshop"}</Badge>}</MaybeLink>)}
        </CardContent></Card> : null}
        {showSchedule ? <Card><CardHeader><CardTitle>Workshop Schedule This Week</CardTitle></CardHeader><CardContent className="space-y-2 text-sm">
          {loading ? <p className="text-slate-500">Loading...</p> : null}
          {!loading && d?.bookings && !d.bookings.length ? <p className="text-slate-500">Nothing booked onto machines this week.</p> : null}
          {!loading && !d?.bookings ? <p className="text-slate-500">{DASH}</p> : null}
          {(d?.bookings ?? []).map((row) => <MaybeLink href="/schedule" allowed={canOpen("/schedule")} key={row.id} className="block rounded-lg bg-slate-50 p-3">{fmtDateTime(row.start)}: {row.machine} - {row.jobNo}</MaybeLink>)}
        </CardContent></Card> : null}
      </section> : null}
      {isVisible("whole-floor") ? <WholeFloor start={floorStarts} /> : null}
    </>
  );
}

function ApprovalLink() {
  const canOpen = useCanOpen();
  const count = useApprovalCount();
  if (!count || !canOpen("/approval")) return null;
  return <ReadyLink href="/approval" className="inline-flex w-fit items-center rounded-lg border border-slate-200 bg-white px-4 py-2 pointer-coarse:min-h-11 text-sm font-medium text-slate-700 shadow-sm transition hover:bg-slate-50">{count} email{count === 1 ? "" : "s"} need{count === 1 ? "s" : ""} approval</ReadyLink>;
}

export default function DashboardPage() {
  const { profile, activeRole } = useUser();
  // activeRole is validated against the profile in lib/use-user.ts.
  const role = activeRole;
  return (
    <DashboardRedesign
      description={`${getGreeting(profile?.full_name)}. ${fmtDateText(new Date(), { weekday: "long", year: true, numberAs: "full" })}`}
      actions={(
        <>
          {(role === "admin" || role === "office") && <><AiHelperDashboardLink /><ApprovalLink /></>}
          <ColumnToggle tableKey="dashboard" keys={dashboardTileKeysFor(role === "office" ? "office" : role === "admin" ? "admin" : "workshop")} />
        </>
      )}
    >
      {role === "admin" && <UnrecognisedNetworkBanner />}
      {/* Keyed by the view, so changing view starts afresh: no view asks for what only another one shows. */}
      {role === "workshop" || role === "viewer" ? <WorkshopDashboard key={role} role={role} /> : <AdminDashboard key={role === "office" ? "office" : "admin"} office={role === "office"} />}
    </DashboardRedesign>
  );

}
