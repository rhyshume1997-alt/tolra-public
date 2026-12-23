"use client";

/**
 * BOUNDARY (module 7, shared archive hook): Open / Done / Archived state for list pages (migration 028 & 100).
 * Inputs: archive table key, signed-in organization id and role, Supabase settings + record_archive_state reads.
 * Outputs: archive months, manual override map, admin/office setters (one record, or many), load error state, and whether this visit's own
 * read has succeeded (`fresh`). A copy per company and list is held in
 * memory for half an hour, as long as the lists themselves (a kept list without its marks would show archived records as open for a
 * moment), so a list opened again shows it at once while the fresh read runs.
 * Must not change:
 * - nothing is ever deleted; missing orgId never reads/writes the copy; load failures still surface the Retry toast.
 * - every open (and Retry) reads again and replaces the copy; only a complete, successful read is saved.
 * - an archive click corrects the copy without making it look newer, also when its answer comes after the page closed, and a read
 *   that began before the click never undoes it.
 * - many at once is still one database call per record, a few at a time: one failure never stops the rest, and only the records the
 *   database confirmed are shown as changed, kept in the copy or audited.
 * - `fresh` is false while the copy or the defaults are shown and after a failed read: a bulk Restore chooses by the months, so it waits.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { auditEvent } from "@/lib/audit";
import { fetchAll } from "@/lib/fetch-all";
import { friendlyError } from "@/lib/friendly-error";
import type { AuditTable } from "@/lib/audit-contract";
import { keptList } from "@/lib/kept-lists";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

/** "customers" (migration 100): archived by hand only (no age rule); an archived customer leaves the pickers and the default list. */
export type ArchiveTable = "jobs" | "quotes" | "invoices" | "purchase_orders" | "sales_orders" | "delivery_notes" | "customers";
export type Phase = "open" | "done" | "archived";
export type PhaseFilterValue = Phase | "all";
export type ManualState = "archived" | "active";

/** What a record can be set to: archived now, kept out of the archive, or back to the age rule. */
export type ArchiveChoice = ManualState | "auto";
export type ArchiveChange = { id: string; state: ArchiveChoice };
export type ArchiveManyProgress = { done: number; total: number };
/** Every id asked for is in exactly one of the two lists. `firstError` is the first failure's error (null when none failed). */
export type ArchiveManyResult = { confirmed: string[]; failed: string[]; firstError: unknown };
export type SetArchiveMany = (changes: readonly ArchiveChange[], onProgress?: (progress: ArchiveManyProgress) => void) => Promise<ArchiveManyResult>;

type CachedArchive = {
  orgId: string;
  storedAt: number;
  months: number;
  manual: Map<string, ManualState>;
};

export const ARCHIVE_CACHE_TTL_MS = 30 * 60_000;
/** A saved choice list is never changed in place (a click saves a new Map), so the pages can show the saved one itself. */
const archiveCache = new Map<string, CachedArchive>();
const cacheKey = (orgId: string | null | undefined, table: ArchiveTable) => `${orgId ?? ""}::${table}`;
const DEFAULT_MONTHS = 12;
const NO_CHOICES: Map<string, ManualState> = new Map();

export function readArchiveCache(
  orgId: string | null | undefined,
  table: ArchiveTable,
  now = Date.now(),
): { months: number; manual: Map<string, ManualState> } | null {
  if (!orgId) return null;
  const key = cacheKey(orgId, table);
  const entry = archiveCache.get(key);
  if (!entry || entry.orgId !== orgId || now - entry.storedAt > ARCHIVE_CACHE_TTL_MS) {
    archiveCache.delete(key);
    return null;
  }
  return { months: entry.months, manual: entry.manual };
}

export function writeArchiveCache(
  orgId: string | null | undefined,
  table: ArchiveTable,
  months: number,
  manual: Map<string, ManualState>,
  now = Date.now(),
): void {
  if (!orgId) return;
  archiveCache.set(cacheKey(orgId, table), { orgId, storedAt: now, months, manual: new Map(manual) });
}

export function clearArchiveCache(orgId?: string): void {
  if (!orgId) {
    archiveCache.clear();
    return;
  }
  for (const [key, entry] of archiveCache) {
    if (entry.orgId === orgId) archiveCache.delete(key);
  }
}

keptList(() => clearArchiveCache());

type Choices = ReadonlyMap<string, ArchiveChoice>;

function withChoices(manual: Map<string, ManualState>, choices: Choices): Map<string, ManualState> {
  const next = new Map(manual);
  for (const [id, state] of choices) {
    if (state === "auto") next.delete(id);
    else next.set(id, state);
  }
  return next;
}

/** An open list page. `since`: the choices saved after its read began, which that read may not have seen. */
type OpenList = { key: string; since: Map<string, ArchiveChoice>; show: (choices: Choices) => void };
const openLists = new Set<OpenList>();

/**
 * Puts saved archive choices on the copy (its age stays as it was; without a copy nothing is saved, the choices alone aren't the
 * list) and on every open page of that list. It doesn't need the page that asked: the answer can come after that page closed.
 */
function applyChoices(key: string, choices: Choices): void {
  const entry = archiveCache.get(key);
  if (entry) archiveCache.set(key, { ...entry, manual: withChoices(entry.manual, choices) });
  for (const list of openLists) {
    if (list.key !== key) continue;
    for (const [id, state] of choices) list.since.set(id, state);
    list.show(choices);
  }
}

/** The one database call archiving needs; a stand-in for the real client in tests. */
export type ArchiveClient = {
  rpc(name: "set_archive_state", args: { p_table: ArchiveTable; p_id: string; p_state: ArchiveChoice }): PromiseLike<{ error: unknown }>;
};

/** Saves one record's choice. Throws the database's error; only a confirmed save is audited. */
async function saveChoice(client: ArchiveClient, table: ArchiveTable, id: string, state: ArchiveChoice): Promise<void> {
  const { error } = await client.rpc("set_archive_state", { p_table: table, p_id: id, p_state: state });
  if (error) throw error;
  void auditEvent({ action: "UPDATE", entityTable: table as AuditTable, entityId: id, metadata: { archive: state } });
}

/** How many records are saved at the same time. */
export const ARCHIVE_BATCH_SIZE = 5;

/**
 * Saves many records' choices, a few at a time (the database has one function, for one record). A failure is noted and the rest go on.
 * The kept copy and open pages are corrected after each few. A repeated id counts once (its first state); blank ids are ignored, and
 * nothing valid at all is refused.
 */
export async function setArchiveMany({ client, orgId, table, changes, onProgress }: {
  client: ArchiveClient;
  orgId: string | null | undefined;
  table: ArchiveTable;
  changes: readonly ArchiveChange[];
  onProgress?: (progress: ArchiveManyProgress) => void;
}): Promise<ArchiveManyResult> {
  const wanted = new Map<string, ArchiveChoice>();
  for (const { id, state } of changes) if (typeof id === "string" && id.trim() && !wanted.has(id)) wanted.set(id, state);
  if (!wanted.size) throw new Error("There is nothing to archive or restore.");
  const all = [...wanted];
  const result: ArchiveManyResult = { confirmed: [], failed: [], firstError: null };
  for (let start = 0; start < all.length; start += ARCHIVE_BATCH_SIZE) {
    const batch = all.slice(start, start + ARCHIVE_BATCH_SIZE);
    const answers = await Promise.allSettled(batch.map(([id, state]) => saveChoice(client, table, id, state)));
    const saved = batch.filter((_, index) => answers[index].status === "fulfilled");
    answers.forEach((answer, index) => {
      if (answer.status === "fulfilled") return;
      if (!result.failed.length) result.firstError = answer.reason;
      result.failed.push(batch[index][0]);
    });
    result.confirmed.push(...saved.map(([id]) => id));
    if (saved.length) applyChoices(cacheKey(orgId, table), new Map(saved));
    onProgress?.({ done: start + batch.length, total: all.length });
  }
  return result;
}

/** Whether the age rule alone would archive this record, whatever was chosen by hand. */
export function ageArchives(record: { final: boolean; finalDate?: string | null }, months: number, now = new Date()): boolean {
  return phaseOf(record, undefined, months, now) === "archived";
}

/**
 * What to save so an archived record really leaves the archive: back to the age rule only when it was archived by hand and the rule
 * wouldn't archive it again; otherwise kept out ('active').
 */
export function restoreChoice(record: { manual: ManualState | undefined; ageArchived: boolean }): "auto" | "active" {
  return record.manual === "archived" && !record.ageArchived ? "auto" : "active";
}

/** The phase of one record. `finalDate` is when it became done (or its document date when that isn't stored). */
export function phaseOf(record: { final: boolean; finalDate?: string | null }, manual: ManualState | undefined, months: number, now = new Date()): Phase {
  if (manual === "archived") return "archived";
  if (!record.final) return "open";
  if (manual === "active" || !record.finalDate) return "done";
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - months);
  const at = new Date(record.finalDate);
  return !Number.isNaN(at.getTime()) && at < cutoff ? "archived" : "done";
}

/** The company's archive setting and manual choices for one kind of record, plus the admin/office action. */
export function useArchive(table: ArchiveTable) {
  const { activeRole, profile } = useUser();
  const orgId = profile?.organization_id ?? null;
  const [months, setMonths] = useState(() => readArchiveCache(orgId, table)?.months ?? DEFAULT_MONTHS);
  const [manual, setManual] = useState<Map<string, ManualState>>(() => readArchiveCache(orgId, table)?.manual ?? NO_CHOICES);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** The company and list whose settings this visit has read. */
  const [readFor, setReadFor] = useState<string | null>(null);
  const canManage = activeRole === "admin" || activeRole === "office";

  // The saved copy of this company's list, or the defaults: never what another company's list showed. On opening it is already shown.
  useEffect(() => {
    const saved = readArchiveCache(orgId, table);
    setMonths(saved?.months ?? DEFAULT_MONTHS);
    setManual(saved?.manual ?? NO_CHOICES);
    setReadFor(null);
  }, [table, orgId]);

  // Read again on every open, whatever copy is shown. Every override, page by page (audit L6: a single request stops at 1,000 rows).
  // A failure is said, with Retry, rather than quietly treating every record as following the age rule or the copy as up to date.
  useEffect(() => {
    if (!supabase) return;
    let active = true;
    const list: OpenList = { key: cacheKey(orgId, table), since: new Map(), show: (choices) => setManual((current) => withChoices(current, choices)) };
    openLists.add(list);
    void (async () => {
      try {
        const [{ data: settings, error: settingsError }, { rows: states }] = await Promise.all([
          supabase!.from("organization_settings").select("archive_after_months").maybeSingle(),
          fetchAll((from, to) => supabase!.from("record_archive_state").select("record_id, state").eq("record_table", table).order("record_id").range(from, to), { maxRows: Number.MAX_SAFE_INTEGER }),
        ]);
        if (settingsError) throw settingsError;
        if (!active) return;
        const value = Number((settings as { archive_after_months?: unknown } | null)?.archive_after_months);
        const nextMonths = Number.isFinite(value) && value >= 1 ? value : DEFAULT_MONTHS;
        const nextManual = withChoices(new Map(states.map((row) => [String(row.record_id), row.state as ManualState])), list.since);
        setMonths(nextMonths);
        setManual(nextManual);
        setLoadError(null);
        setReadFor(list.key);
        writeArchiveCache(orgId, table, nextMonths, nextManual);
        toast.dismiss(`archive-${table}`);
      } catch (err) {
        if (!active) return;
        const message = friendlyError(err, "Couldn't load which records were archived by hand, so some may show under Open or Done instead of Archived.");
        setLoadError(message);
        toast.error(message, { id: `archive-${table}`, duration: Infinity, action: { label: "Retry", onClick: () => setAttempt((n) => n + 1) } });
      }
    })();
    return () => { active = false; openLists.delete(list); };
  }, [table, attempt, orgId]);

  /** Archive now ('archived'), keep out of the archive ('active'), or back to the age rule ('auto'). */
  const setState = useCallback(async (id: string, state: ArchiveChoice) => {
    if (!supabase) throw new Error("Supabase is not configured.");
    await saveChoice(supabase, table, id, state);
    applyChoices(cacheKey(orgId, table), new Map([[id, state]]));
  }, [table, orgId]);

  /** The same for many records, each with its own state: see setArchiveMany. */
  const setMany: SetArchiveMany = useCallback(async (changes, onProgress) => {
    if (!supabase) throw new Error("Supabase is not configured.");
    return setArchiveMany({ client: supabase, orgId, table, changes, onProgress });
  }, [table, orgId]);

  return { months, manual, canManage, setState, setMany, loadError, fresh: readFor === cacheKey(orgId, table) && !loadError, retry: () => setAttempt((n) => n + 1) };
}
