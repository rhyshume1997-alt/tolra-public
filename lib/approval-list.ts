"use client";

/**
 * BOUNDARY (Needs Approval): the drafts on the page, which of the answers still arriving are used, and what is kept for the next visit.
 * Inputs: how a draft is shown (`toItem`), the signed-in person, the answers of lib/approval-load.ts, the drafts in lib/approval-cache.ts.
 * Outputs: `approvals` (read on this visit: the only ones to act on), `shown` (those, or the last visit's while `fromLastVisit`), `updating`
 * (what is shown is out of date and a fresh list is on its way: draw it unusable), `loading` (nothing to show yet), `listRead` (how many
 * lists have come in or failed), `chaseContexts` (lib/approval-chase.ts), the error, what needs checking, the last sent, who may choose
 * Resend; `reload` (after a change, or Retry), `removeLocal` (drafts that have left the queue) and `setApprovals` (a saved change to
 * one: call clearApprovalCache with it).
 * Must not change: the last visit's drafts never get into `approvals`, and leave the screen as soon as this visit's first list is in or has
 * failed. While the list is read again the drafts stay on screen, `updating`; with none left it is `loading`, never "nothing waiting".
 * Only the newest load's answers are used, and the list waits for no other. A failed reload leaves the drafts read before it.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { NeedsCheckingItem } from "@/components/approval-recovery";
import { approvalChanges, clearApprovalCache, readApprovalCache, writeApprovalCache } from "@/lib/approval-cache";
import { readChaseContexts, type ChaseContexts, type ChaseDraftRef } from "@/lib/approval-chase";
import type { ApprovalCountDetail } from "@/lib/approval-count";
import { askApprovals, type ApprovalItem, type DraftRow, type SentItem } from "@/lib/approval-load";
import { takeApprovals } from "@/lib/approval-early-read";
import { friendlyError } from "@/lib/friendly-error";
import { viewOwner } from "@/lib/kept-view";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

/** `owner`: the company and person whose queue was counted, so the menu never shows it to anyone else (lib/approval-count.ts). */
function updateSharedApprovalCount(owner: string | null, count: number) {
  window.dispatchEvent(new CustomEvent<ApprovalCountDetail>("approval-count-change", { detail: { owner, count } }));
}

const NO_CONTEXTS: ChaseContexts = new Map();

/** `toItem` must be one constant function: a new one starts a new load. */
export function useApprovalList(toItem: (row: DraftRow) => ApprovalItem) {
  const { profile, user } = useUser();
  const orgId = profile?.organization_id ?? null;
  const userId = user?.id ?? null;
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  /** The last visit's drafts, until this visit's first list is in or has failed; then null. */
  const [remembered, setRemembered] = useState(() => readApprovalCache<ApprovalItem>(orgId, userId));
  const [loading, setLoading] = useState(remembered === null);
  /** The list on screen, read on this visit, is being read again. */
  const [refreshing, setRefreshing] = useState(false);
  const [listRead, setListRead] = useState(0);
  /** The payment reminders of the list that came in last. */
  const [reminders, setReminders] = useState<ChaseDraftRef[]>([]);
  const [contexts, setContexts] = useState<{ orgId: string; byDraft: ChaseContexts } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState<NeedsCheckingItem[]>([]);
  const [recent, setRecent] = useState<SentItem[]>([]);
  const [recentLoading, setRecentLoading] = useState(true);
  const [options, setOptions] = useState({ resend: false, admin: false });
  /** This page's loads, counted. Leaving the page counts too, so one still running then is no longer the newest. */
  const loads = useRef(0);
  /** The list just read, until it is kept for the next visit: on a first load it can be in before the company and person are known. */
  const toKeep = useRef<{ drafts: ApprovalItem[]; asOf: number } | null>(null);

  const owner = viewOwner(profile);
  const ownerNow = useRef(owner);
  useEffect(() => { ownerNow.current = owner; }, [owner]);

  const load = useCallback(async () => {
    // Whose queue this load reads; on a first load it may only be known once the answer is in.
    const askedFor = ownerNow.current;
    const mine = (loads.current += 1);
    const newest = () => loads.current === mine;
    setError(null);
    setRecentLoading(true);
    try {
      if (!supabase) throw new Error("Supabase is not configured.");
      // The answers begun at the tap or refresh that opened the page, unless they failed or something was changed since: then this page asks.
      const begun = takeApprovals(askedFor);
      const early = begun && (await begun.list.catch(() => null));
      if (!newest()) return;
      const usable = begun !== null && early?.asOf === approvalChanges();
      const asked = usable ? begun : askApprovals(supabase);
      const { rows, chase, refused, asOf } = await asked.list;
      if (!newest()) return;
      const items = rows.map(toItem).map((item) => ({ ...item, chase: chase.has(item.id), failedBefore: refused.has(item.related) }));
      toKeep.current = { drafts: items, asOf };
      setApprovals(items);
      setReminders(items.filter((item) => item.chase).map(({ id, related }) => ({ id, related })));
      setRemembered(null);
      setLoading(false);
      setRefreshing(false);
      setListRead((n) => n + 1);
      updateSharedApprovalCount(askedFor ?? ownerNow.current, items.length);
      void asked.options.then((answer) => { if (newest()) setOptions(answer); });
      void asked.sent.then((answer) => { if (newest()) { setRecent(answer); setRecentLoading(false); } });
      const held = await asked.held;
      if (newest()) setChecking(held);
    } catch (err) {
      if (!newest()) return;
      clearApprovalCache();
      setRemembered(null);
      setError(friendlyError(err, "Couldn't load Needs Approval."));
      setLoading(false);
      setRefreshing(false);
      setListRead((n) => n + 1);
      setRecentLoading(false);
    }
  }, [toItem]);

  useEffect(() => {
    void load();
    return () => { loads.current += 1; };
  }, [load]);

  useEffect(() => {
    if (!toKeep.current || !orgId || !userId) return;
    writeApprovalCache(orgId, userId, toKeep.current.drafts, toKeep.current.asOf);
    toKeep.current = null;
  }, [approvals, orgId, userId]);

  useEffect(() => {
    if (!supabase || !orgId || !reminders.length) return;
    let current = true;
    void readChaseContexts(supabase, orgId, reminders).then((byDraft) => { if (current) setContexts({ orgId, byDraft }); });
    return () => { current = false; };
  }, [orgId, reminders]);

  function reload() {
    clearApprovalCache();
    setRefreshing(true);
    return load();
  }

  function removeLocal(...ids: string[]) {
    clearApprovalCache();
    setApprovals((current) => {
      const next = current.filter((item) => !ids.includes(item.id));
      updateSharedApprovalCount(owner, next.length);
      return next;
    });
  }

  return {
    approvals, setApprovals, shown: remembered ?? approvals, fromLastVisit: remembered !== null, updating: remembered !== null || refreshing,
    loading: loading || (refreshing && remembered === null && !approvals.length), listRead, chaseContexts: contexts?.orgId === orgId ? contexts.byDraft : NO_CONTEXTS,
    error, checking, recent, recentLoading, resendAvailable: options.resend, isAdminUser: options.admin, reload, removeLocal,
  };
}
