"use client";

/**
 * BOUNDARY (module 7, Dashboard): when each part of the dashboard loads, for every view. What it loads is in load-overview, load-workshop,
 * load-team-week and lib/attention-load.
 * Inputs: the company, the person, the view, which tiles are shown, and the first screen's reads when they were begun before the page was there
 * (lib/dashboard/early-read, lib/confirmed-reads). Outputs: each part (lib/dashboard/use-loaded), the sections present, whether
 * anything on screen is still a kept figure, and Retry.
 * Must not change:
 * - the owner's first screen (Today) asks for its own reads only and never waits for the rest; a section below starts when it is near the screen or
 *   when Today has answered, whichever is first, so nothing stays a dash for someone who doesn't scroll;
 * - opened by a tap, the choice of view or a refresh (its reads were begun early), Today is drawn first and the sections below (`below`) straight
 *   after it, giving way to Today's figures. When those reads are nearly in (`nearly`), the page waits for them for a moment, NEARLY_MS at most, so
 *   it is drawn once with its figures and not twice, first with dashes; later than that it is drawn with dashes as ever. Kept figures are never held
 *   back. Any other way (Back) everything is drawn at once, so the page is as long as it was left;
 * - the workshop's Whole floor starts in the same way: when its card is near the screen, looked for from the moment the card is drawn, or when the
 *   figures and Needs attention have answered;
 * - the owner's sections below wait for the company's choice of tiles, so a hidden tile is not read;
 * - reads begun early are this visit's own: they are taken once, as the page is first drawn, for this very person, company, view and day, and only if
 *   no change was noted by the Invoices, Delivery Notes or Purchase Orders page in this tab after they began; what is in already is on the first frame, what is
 *   on its way is waited for, and what they do not hold, or could not read, is asked for here;
 * - reads are shared within one visit, one company and one view; Retry reads again, and on a later day than the page was opened it counts every
 *   part on screen by the new day, never some by one day and some by the other. Figures kept for the next visit are named after the view, the
 *   tiles and, for the workshop and viewer, the person.
 */
import { startTransition, useCallback, useEffect, useMemo, useState } from "react";

import type { AttentionRole, AttentionSection } from "@/lib/attention-items";
import { takePageRead } from "@/lib/confirmed-reads";
import { createDashboardReads, type DashboardReads } from "@/lib/dashboard/dashboard-reads";
import { ATTENTION_PART, attentionFrom, DASHBOARD_PATH, type DashboardAsk, dashboardQuestion, overviewPart, tileSet, TODAY_KEYS, WORKSHOP_KEYS, workshopPart } from "@/lib/dashboard/early-read";
import { loadFinished, loadMachines, loadMoney, loadToday, loadWork, todayFailed, type TileKeys } from "@/lib/dashboard/load-overview";
import { loadTeamWeek } from "@/lib/dashboard/load-team-week";
import { loadWorkshopData, workshopFailed, type WorkshopData } from "@/lib/dashboard/load-workshop";
import { type Loaded, useLoaded, useStartedSections, useWantedKeys } from "@/lib/dashboard/use-loaded";
import { dashboardTileKeysFor } from "@/lib/dashboard-tiles";
import { toDateInput } from "@/lib/dates";
import { viewOwner } from "@/lib/kept-view";
import { supabase } from "@/lib/supabase";
import { localDateOf, weekStartOf } from "@/lib/time-sheet";
import { useUser } from "@/lib/use-user";

type IsVisible = (key: string) => boolean;

/** The owner's sections in page order, with their tiles. */
const SECTIONS: Array<[string, string[]]> = [
  ["today", ["leaks", "needs-attention"]],
  ["money", ["money-owed", "this-month-revenue", "avg-days-to-pay", "revenue-trend", "money-by-age", "top-customers"]],
  ["work", ["open-jobs", "open-quotes", "quotes-sent", "jobs-late-on-time", "quotes-won", "jobs-vs-estimate", "quote-outcomes", "jobs-by-status", "on-time-delivery", "right-first-time", "work-due", "quote-pipeline"]],
  ["machines", ["per-machine-hour", "machine-load", "cutting-time"]],
  ["people", ["team-week"]],
];

/** The tiles each part has figures for: showing or hiding any other tile leaves the part alone. */
const PART_KEYS = {
  today: TODAY_KEYS,
  money: ["revenue-trend", "this-month-revenue", "top-customers", "avg-days-to-pay", "money-by-age"],
  work: ["rfqs-to-quote", "open-jobs", "jobs-late-on-time", "jobs-by-status", "work-due", "open-quotes", "quote-pipeline", "quotes-sent", "quotes-won", "quote-outcomes"],
  finished: ["on-time-delivery", "right-first-time", "jobs-vs-estimate"],
  machines: ["machine-load", "cutting-time", "per-machine-hour"],
};

type Visit = { reads: DashboardReads | null; orgId: string | null; office: boolean; shown: string[] };

function useOverviewPart<T>(name: keyof typeof PART_KEYS, load: (reads: DashboardReads, keys: TileKeys, office: boolean) => Promise<T>, { reads, orgId, office, shown }: Visit, start: boolean, failed?: (data: T, keys: TileKeys, office: boolean) => boolean): Loaded<T> {
  const wanted = useWantedKeys(shown.filter((key) => PART_KEYS[name].includes(key)), start);
  // useLoaded answers for itself when there is no database to ask, so the reads are always there by the time this runs.
  const scope = overviewPart(office, name, wanted);
  const loader = useCallback(() => reads!.part(scope, () => load(reads!, tileSet(wanted), office), failed && ((data) => failed(data, tileSet(wanted), office))), [load, reads, scope, wanted, office, failed]);
  const part = useLoaded(loader, orgId, scope, start, () => reads?.inHand<T>(scope) ?? null);
  return { ...part, updating: part.updating && wanted !== "" };
}

/** How long the page may wait for reads that were begun before it, before it is drawn without them. */
const NEARLY_MS = 150;

/**
 * This visit's shared reads: those begun before the page was there, else new ones, and new ones for another company, view or person. `nearly`: those
 * begun early may still be in within a moment. `again` is for a Retry: what was read is forgotten, and on a later day
 * the reads are new ones with that day's dates, so every part loads again (the figures on screen stay until theirs are in).
 */
function useReads(role: AttentionRole, owner: string): { reads: DashboardReads | null; begunEarly: boolean; nearly: boolean; again: () => void } {
  const { profile } = useUser();
  const [day, setDay] = useState(() => toDateInput(new Date()));
  const visit = owner && `${owner} ${day}`;
  const [early] = useState(() => ({ visit, asked: takePageRead<DashboardAsk>(DASHBOARD_PATH, viewOwner(profile), dashboardQuestion(role, day)) }));
  const reads = useMemo(() => {
    if (!visit || !supabase) return null;
    return (early.visit === visit ? early.asked?.reads : null) ?? createDashboardReads(supabase);
  }, [visit, early]);
  const again = useCallback(() => { reads?.forget(); setDay(toDateInput(new Date())); }, [reads]);
  const [nearly, setNearly] = useState(() => early.asked !== null && !early.asked.settled());
  useEffect(() => {
    if (!nearly) return;
    const draw = () => setNearly(false);
    const timer = setTimeout(draw, NEARLY_MS);
    early.asked!.answer.then(draw, draw);
    return () => clearTimeout(timer);
  }, [nearly, early]);
  return { reads, begunEarly: early.asked !== null, nearly, again };
}

function useAttention(role: AttentionRole, { reads, again: readAgain }: ReturnType<typeof useReads>, orgId: string | null, scope: string, wanted: boolean): Loaded<AttentionSection[]> {
  const loader = useCallback(() => attentionFrom(reads!, supabase!, role), [role, reads]);
  const attention = useLoaded(loader, orgId, scope, wanted, () => reads?.inHand<AttentionSection[]>(ATTENTION_PART) ?? null);
  const { retry: again } = attention;
  const retry = useCallback(() => { readAgain(); again(); }, [readAgain, again]);
  return { ...attention, updating: attention.updating && wanted, retry };
}

/** The owner's Overview and the office view. `ready`: the company's choice of tiles is known. */
export function useOverview({ office, orgId, isVisible, ready }: { office: boolean; orgId: string | null; isVisible: IsVisible; ready: boolean }) {
  const role = office ? "office" : "admin";
  const shared = useReads(role, `${role}:${orgId ?? ""}`);
  const shown = dashboardTileKeysFor(role).filter(isVisible);
  const visit: Visit = { reads: shared.reads, orgId, office, shown };
  const present = SECTIONS.filter(([, keys]) => keys.some((key) => shown.includes(key))).map(([id]) => id);
  const wantsAttention = shown.includes("needs-attention") || shown.includes("leaks");

  const today = useOverviewPart("today", loadToday, visit, true, todayFailed);
  const attention = useAttention(role, shared, orgId, `attention:${role}`, wantsAttention);
  const [below, setBelow] = useState(!shared.begunEarly);
  const nearly = shared.nearly && today.data === null;
  useEffect(() => { if (!nearly) startTransition(() => setBelow(true)); }, [nearly]);
  const started = useStartedSections(office ? [] : present.filter((id) => id !== "today"), below && today.settled && (attention.settled || !wantsAttention), below);
  const starts = (section: string) => office || (ready && started.has(section));

  const money = useOverviewPart("money", loadMoney, visit, starts("money"));
  const work = useOverviewPart("work", loadWork, visit, starts("work"));
  const finished = useOverviewPart("finished", loadFinished, visit, starts("work"));
  const machines = useOverviewPart("machines", loadMachines, visit, starts("machines"));
  const teamLoader = useCallback(() => loadTeamWeek(supabase!), []);
  const team = useLoaded(teamLoader, orgId, `${role}:team-week:${weekStartOf(localDateOf(new Date()))}`, !office && starts("people"));

  const parts = [today, money, work, finished, machines];
  const failed = parts.filter((part) => part.error !== null);
  return {
    present, nearly, below, today, attention, money, work, finished, machines, team,
    /** A section with a chart in it has started, so the charts' code is worth having. */
    chartsWanted: starts("money") || starts("work"),
    updating: [...parts, attention].some((part) => part.updating) || (team.updating && present.includes("people")),
    error: failed[0]?.error ?? null,
    retry: () => { shared.again(); for (const part of failed) part.retry(); },
  };
}

/** The workshop and viewer dashboard. */
export function useWorkshopDashboard({ role, orgId, userId, isVisible }: { role: AttentionRole; orgId: string | null; userId: string | null; isVisible: IsVisible }) {
  const person = `${role}:${userId ?? "anon"}`;
  const shared = useReads(role, `${person}:${orgId ?? ""}`);
  const { reads } = shared;
  const wanted = useWantedKeys(WORKSHOP_KEYS.filter(isVisible), true);
  const name = workshopPart(wanted);
  const loader = useCallback(() => reads!.part(name, () => loadWorkshopData(supabase!, userId, reads!.activeJobs, tileSet(wanted)), workshopFailed), [userId, reads, name, wanted]);
  const loaded = useLoaded(loader, orgId, `workshop:${person}:${wanted}`, true, () => reads?.inHand<WorkshopData>(name) ?? null);
  const figures = { ...loaded, retry: () => { shared.again(); loaded.retry(); } };
  const wantsAttention = isVisible("needs-attention");
  const attention = useAttention(role, shared, orgId, `attention:${person}`, wantsAttention);
  const nearly = shared.nearly && figures.data === null;
  const started = useStartedSections(["whole-floor"], figures.settled && (attention.settled || !wantsAttention), !nearly && isVisible("whole-floor"));
  return { figures, nearly, attention, floorStarts: started.has("whole-floor"), updating: figures.updating || attention.updating };
}
