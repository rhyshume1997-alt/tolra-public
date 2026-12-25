"use client";

/**
 * BOUNDARY (module 7, Dashboard): when each part of the dashboard loads, for every view. What it loads is in load-overview, load-workshop,
 * load-team-week and lib/attention-load.
 * Inputs: the company, the person, the view, and which tiles are shown. Outputs: each part (lib/dashboard/use-loaded), the sections present, whether
 * anything on screen is still a kept figure, and Retry.
 * Must not change:
 * - the owner's first screen (Today) asks for its own reads only and never waits for the rest; a section below starts when it is near the screen or
 *   when Today has answered, whichever is first, so nothing stays a dash for someone who doesn't scroll;
 * - the owner's sections below wait for the company's choice of tiles, so a hidden tile is not read;
 * - reads are shared within one visit, one company and one view; Retry reads again, and on a later day than the page was opened it counts every
 *   part on screen by the new day, never some by one day and some by the other. Figures kept for the next visit are named after the view, the
 *   tiles and, for the workshop and viewer, the person.
 */
import { useCallback, useMemo, useState } from "react";

import type { AttentionRole, AttentionSection } from "@/lib/attention-items";
import { loadAttention } from "@/lib/attention-load";
import { createDashboardReads, type DashboardReads } from "@/lib/dashboard/dashboard-reads";
import { loadFinished, loadMachines, loadMoney, loadToday, loadWork, type TileKeys } from "@/lib/dashboard/load-overview";
import { loadTeamWeek } from "@/lib/dashboard/load-team-week";
import { loadWorkshopData } from "@/lib/dashboard/load-workshop";
import { type Loaded, useLoaded, useStartedSections, useWantedKeys } from "@/lib/dashboard/use-loaded";
import { dashboardTileKeysFor } from "@/lib/dashboard-tiles";
import { toDateInput } from "@/lib/dates";
import { supabase } from "@/lib/supabase";
import { localDateOf, weekStartOf } from "@/lib/time-sheet";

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
  today: ["leaks", "needs-attention", "money-owed", "money-by-age", "quote-pipeline"],
  money: ["revenue-trend", "this-month-revenue", "top-customers", "avg-days-to-pay", "money-by-age"],
  work: ["rfqs-to-quote", "open-jobs", "jobs-late-on-time", "jobs-by-status", "work-due", "open-quotes", "quote-pipeline", "quotes-sent", "quotes-won", "quote-outcomes"],
  finished: ["on-time-delivery", "right-first-time", "jobs-vs-estimate"],
  machines: ["machine-load", "cutting-time", "per-machine-hour"],
};

type Visit = { reads: DashboardReads | null; orgId: string | null; office: boolean; shown: string[] };

const keySet = (keys: string): TileKeys => new Set(keys.split(" ").filter(Boolean));

function useOverviewPart<T>(name: keyof typeof PART_KEYS, load: (reads: DashboardReads, keys: TileKeys, office: boolean) => Promise<T>, { reads, orgId, office, shown }: Visit, start: boolean): Loaded<T> {
  const wanted = useWantedKeys(shown.filter((key) => PART_KEYS[name].includes(key)), start);
  // useLoaded answers for itself when there is no database to ask, so the reads are always there by the time this runs.
  const loader = useCallback(() => load(reads!, keySet(wanted), office), [load, reads, wanted, office]);
  const part = useLoaded(loader, orgId, `${office ? "office" : "admin"}:${name}:${wanted}`, start);
  return { ...part, updating: part.updating && wanted !== "" };
}

/**
 * This visit's shared reads: new ones for another company, view or person. `again` is for a Retry: what was read is forgotten, and on a later day
 * the reads are new ones with that day's dates, so every part loads again (the figures on screen stay until theirs are in).
 */
function useReads(owner: string): { reads: DashboardReads | null; again: () => void } {
  const [day, setDay] = useState(() => toDateInput(new Date()));
  const visit = owner && `${owner} ${day}`;
  const reads = useMemo(() => (visit && supabase ? createDashboardReads(supabase) : null), [visit]);
  const again = useCallback(() => { reads?.forget(); setDay(toDateInput(new Date())); }, [reads]);
  return { reads, again };
}

function useAttention(role: AttentionRole, { reads, again: readAgain }: ReturnType<typeof useReads>, orgId: string | null, scope: string, wanted: boolean): Loaded<AttentionSection[]> {
  const loader = useCallback(() => loadAttention(supabase!, role, { jobs: reads!.activeJobs, archived: reads!.archived }), [role, reads]);
  const attention = useLoaded(loader, orgId, scope, wanted);
  const { retry: again } = attention;
  const retry = useCallback(() => { readAgain(); again(); }, [readAgain, again]);
  return { ...attention, updating: attention.updating && wanted, retry };
}

/** The owner's Overview and the office view. `ready`: the company's choice of tiles is known. */
export function useOverview({ office, orgId, isVisible, ready }: { office: boolean; orgId: string | null; isVisible: IsVisible; ready: boolean }) {
  const role = office ? "office" : "admin";
  const shared = useReads(`${role}:${orgId ?? ""}`);
  const shown = dashboardTileKeysFor(role).filter(isVisible);
  const visit: Visit = { reads: shared.reads, orgId, office, shown };
  const present = SECTIONS.filter(([, keys]) => keys.some((key) => shown.includes(key))).map(([id]) => id);
  const wantsAttention = shown.includes("needs-attention") || shown.includes("leaks");

  const today = useOverviewPart("today", loadToday, visit, true);
  const attention = useAttention(role, shared, orgId, `attention:${role}`, wantsAttention);
  const started = useStartedSections(office ? [] : present.filter((id) => id !== "today"), today.settled && (attention.settled || !wantsAttention));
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
    present, today, attention, money, work, finished, machines, team,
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
  const shared = useReads(`${person}:${orgId ?? ""}`);
  const { reads } = shared;
  const wanted = useWantedKeys(dashboardTileKeysFor("workshop").filter((key) => key !== "needs-attention" && key !== "whole-floor" && isVisible(key)), true);
  const loader = useCallback(() => loadWorkshopData(supabase!, userId, reads!.activeJobs, keySet(wanted)), [userId, reads, wanted]);
  const loaded = useLoaded(loader, orgId, `workshop:${person}:${wanted}`);
  const figures = { ...loaded, retry: () => { shared.again(); loaded.retry(); } };
  const wantsAttention = isVisible("needs-attention");
  const attention = useAttention(role, shared, orgId, `attention:${person}`, wantsAttention);
  const started = useStartedSections(["whole-floor"], figures.settled && (attention.settled || !wantsAttention));
  return { figures, attention, floorStarts: started.has("whole-floor"), updating: figures.updating || attention.updating };
}
