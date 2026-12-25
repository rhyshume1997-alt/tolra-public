"use client";

/**
 * The Inbox page body (plan "email to invoice", Track A, A1; module 6). Every e-mail the company's inbox check stored, newest first, with
 * its label, filed under To sort / each label / Ignored, and one-click actions (lib/integrations/microsoft/inbox-list.ts). Admin and office
 * only; nothing is read while the company switch inbox-flow:on is off. RFQs still show on the RFQ page as before.
 * Inputs: the company switch (useOrgSettings), the signed-in role (RoleGate), the rows loadInbox reads under the person's own session.
 * Outputs: Make RFQ / Ignore / Back to sort through p184's sort_inbound_email; links to the linked record; the stored e-mail in a viewer.
 * BUSINESS INBOX (Rhys, 8 Dec 2026): the default view is "Business inbox" (correspondence and what needs attention); "All emails" lists everything stored,
 * hidden mail included. One search box, one Filters panel (label, sender, customer, supplier, linked record, dates, attachments, status, and the
 * old To sort / Ignored / label views) and one Rules button. A person can Hide, Restore and relabel an e-mail (Tolra only: nothing in Outlook
 * changes). Without p200 the page reads and sorts exactly as before and says the new controls need the database update.
 * Each view is read from the database on its own, To sort uncapped in practice, the rest a page at a time with "Show older" (review #775
 * M1); a read that started before a newer read or a sort is dropped, so a sorted e-mail never comes back on screen (review #775 N2), and
 * a read a sort dropped is started again when the sort ends; the filter tabs wait while a sort runs (review #775, ChatGPT M1).
 * REPLIED AND TRAFFIC LIGHT (Rhys, 23 Dec 2026): each e-mail shows one colour with words (lib/inbox/traffic-light.ts). An answered one, from Tolra or
 * Outlook (read by lib/inbox/replied.ts), leaves the Business inbox for the Replied view, and comes back only as a new e-mail when the
 * customer writes again. If replies can't be checked the page says so and claims nothing.
 * WHAT WAITS FOR WHAT: the e-mails show as soon as they are read. Which were answered, and the numbers on the tabs, follow; until the replies are
 * known the page says it is still checking and no e-mail is called "Needs a reply". A change of tab reads no number again. On a return visit
 * the list as it was left shows at once, unusable and marked as updating until this visit's own read is in (lib/integrations/microsoft/inbox-kept.ts).
 * Must not change: it never sends e-mail, sets a price or records money; it calls no Microsoft Graph write (hiding is Tolra-side only); "All emails" hides nothing.
 */
import { type ReactNode, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Paperclip, RefreshCw, SlidersHorizontal } from "lucide-react";

import { HighlightedText } from "@/components/inbox/highlighted-text";
import { EmailViewer } from "@/components/inbound-email-links";
import { SentList } from "@/components/inbox/sent-list";
import { UpdatingArea } from "@/components/invoices/updating-area";
import { InboxFiltersPanel } from "@/components/integrations/inbox-filters-panel";
import { InboxRulesDialog } from "@/components/integrations/inbox-rules-panel";
import { RoleGate } from "@/components/role-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState, FailedState, LoadingState, premiumTokens } from "@/components/ui/premium";
import { Input } from "@/components/ui/input";
import { fetchReplied, type RepliedState } from "@/lib/inbox/replied";
import { inboxLight } from "@/lib/inbox/traffic-light";
import { fmtDate, fmtDateTime } from "@/lib/dates";
import { DEMO_MODE } from "@/lib/demo";
import { NEEDS_DATABASE_UPDATE } from "@/lib/db-missing";
import { INBOX_NEW_EVENT } from "@/lib/inbox-auto-check";
import { InboxCheckBar } from "@/components/integrations/inbox-check-bar";
import {
  activeFilterCount, hideInboxEmail, loadCustomerChoices, NO_FILTERS, reclassifyInboxEmail, restoreInboxEmail, type InboxFilters,
} from "@/lib/integrations/microsoft/inbox-business";
import { inBusinessInbox } from "@/lib/integrations/microsoft/inbox-business";
import { INBOX_KINDS, type InboxKind } from "@/lib/integrations/microsoft/inbox-kinds";
import { type KeptInboxList, keepInbox, readKeptInbox } from "@/lib/integrations/microsoft/inbox-kept";
import { INBOX_FLOW_OFF_NOTICE, inboxFlowEnabled } from "@/lib/integrations/microsoft/inbox-flow-switch";
import {
  clearNotDelivered, countInbox, type InboxCounts, type InboxCursor, inboxActions, inboxFilterOptions, inboxLabel, inFilter, loadInbox, findSimilarRfq, sortInboxEmail, TO_SORT_CAP,
  type InboxFilter, type InboxRow, type RepliedAt, type SortAction,
} from "@/lib/integrations/microsoft/inbox-list";
import { startListAfresh, useKeptView, viewOwner } from "@/lib/kept-view";
import { useOrgSettings } from "@/lib/org-settings";
import { COLOUR_CLASSES } from "@/lib/status-colours";
import { supplierInboxAction } from "@/lib/supplier-side/inbox-actions";
import { supabase } from "@/lib/supabase";
import { useMaybeUser } from "@/lib/use-user";

/** The replies read is used again for this long, so changing view doesn't read Outlook each time; Refresh and new mail read it afresh. */
const REPLIES_FRESH_MS = 120_000;
/** The Replied view (a list of exactly those e-mails) and the numbers on the tabs wait this long for it, then go on without it. */
const REPLIES_WAIT_MS = 4_000;
/** Drawn at once; the rest of the list follows in the background. */
const FIRST_ROWS = 20;
const NO_REPLIES: RepliedAt = new Map();
const repliedTimes = (state: RepliedState | null): RepliedAt => (state ? new Map(Object.entries(state.replied).map(([id, r]) => [id, r.at])) : NO_REPLIES);
const sameTimes = (a: RepliedAt | undefined, b: RepliedAt | undefined) => a === b || (a !== undefined && a.size === b?.size && [...a].every(([id, at]) => b.get(id) === at));
const waitFor = async (read: Promise<void> | undefined) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([read, new Promise<void>((done) => { timer = setTimeout(done, REPLIES_WAIT_MS); })]);
  clearTimeout(timer);
};

export function InboxPage() {
  const owner = viewOwner(useMaybeUser()?.profile);
  return (
    <RoleGate allowed={["admin", "office"]}>
      <InboxBody key={owner ?? ""} owner={owner} />
    </RoleGate>
  );
}

/** The list. Mounted when there are e-mails to show, so FIRST_ROWS applies each time a list arrives. */
function InboxRows({ rows, draw }: { rows: InboxRow[]; draw: (row: InboxRow) => ReactNode }) {
  const drawn = useDeferredValue(rows.length, Math.min(rows.length, FIRST_ROWS));
  return <ul className="space-y-3">{rows.slice(0, drawn).map(draw)}</ul>;
}

/** The read behind the rows on screen: its view and filters, and the replies it was made with. `older`: Show older was pressed since. */
type ListRead = { view: InboxFilter; filters: InboxFilters; replied: RepliedAt | undefined; rows: InboxRow[]; more: boolean; older?: boolean };
/** One asking for the numbers. `done`: they are on screen, and right for these filters and replies. */
type CountsRead = { filters: InboxFilters; labels: boolean; replied: RepliedAt | undefined; done: boolean };

/**
 * The replies are now known (or others) and this list was read without them: the Replied view, or a page left short by answered e-mails (not
 * once older e-mails were asked for: reading from the top would take them off the screen).
 */
function needsReadingAgain(list: ListRead, replied: RepliedAt | undefined): boolean {
  if (!replied || list.replied === replied) return false;
  return list.view === "replied" || (list.view === "business" && list.more && !list.older && list.rows.some((row) => replied.has(row.id)));
}

function InboxBody({ owner }: { owner: string | null }) {
  const { hiddenNav, loaded } = useOrgSettings();
  const on = inboxFlowEnabled(hiddenNav);
  const available = !DEMO_MODE && Boolean(supabase);
  const [filter, setFilter] = useKeptView<InboxFilter>(owner, "inbox", "view", "business");
  // The person's filters: `draft` follows the boxes at once, `filters` (what is read) follows it after a short pause, so typing reads once.
  const [filters, setFilters] = useKeptView<InboxFilters>(owner, "inbox", "filters", NO_FILTERS);
  const [draft, setDraft] = useState<InboxFilters>(filters);
  // The Inbox as this person left it, if that was this view with these filters.
  const [left] = useState<{ list?: KeptInboxList; replies: RepliedState | null; replied?: RepliedAt }>(() => {
    const kept = readKeptInbox(owner);
    const list = kept?.list?.view === filter && kept.list.rows.length && JSON.stringify(kept.list.filters) === JSON.stringify(filters) ? kept.list : undefined;
    return { list, replies: kept?.replies ?? null, replied: kept?.replies ? repliedTimes(kept.replies) : undefined };
  });
  const [rows, setRows] = useState<InboxRow[]>(left.list?.rows ?? []);
  const [counts, setCounts] = useState<InboxCounts>(left.list?.counts ?? {});
  const [more, setMore] = useState<{ cursor: InboxCursor | null } | null>(left.list?.more ? { cursor: null } : null);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "needs_update" | "error">(left.list ? "ready" : "idle");
  /** A list has been read since the page opened: until then the rows on screen, if any, are the ones that were left. */
  const [fresh, setFresh] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [customers, setCustomers] = useState<Array<{ id: string; name: string }>>([]);
  // Whether p200 (hide, restore, labels, rules) is in the database: unknown until the first read; false keeps every read on the old columns.
  const [p200, setP200] = useState<boolean | null>(left.list?.p200 ?? null);
  const p200Ref = useRef<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [older, setOlder] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  // The Sent tab (read-only list of outgoing e-mail, components/inbox/sent-list.tsx) replaces the inbox list while it is chosen.
  const [sent, setSent] = useState(false);
  // Every read and every sort takes the next number; a read's answer is used only if nothing newer started since (review #775 N2).
  const seq = useRef(0);
  // Reads on their way, and whether a sort dropped one: then the view is read again when the sort ends, so it is never left on the
  // skeleton (review #775, ChatGPT M1).
  const reading = useRef(0);
  const restart = useRef(false);
  const currentView = useRef<InboxFilter>(filter);
  const listRead = useRef<ListRead | null>(null);
  const countsRead = useRef<CountsRead | null>(null); // null: the numbers must be asked for with the next list
  const countedFor = useRef<InboxFilters | null>(null); // what the numbers on the tabs were counted for; null: not on this visit
  const labelsWanted = useRef(false);
  const alive = useRef(true);
  // Which e-mails have been answered: the read in use, what it said (null: not known), and its times by e-mail id for the reads and counts.
  const repliesRead = useRef<{ at: number; read?: Promise<void>; done?: boolean } | null>(null);
  const [replies, setReplies] = useState<RepliedState | null>(left.replies);
  const [checkingReplies, setCheckingReplies] = useState(true);
  const repliedRef = useRef<RepliedAt | undefined>(left.replied); // undefined: not known, so nothing is counted or left out as answered
  const lastReplies = useRef<RepliedState | null>(left.replies);
  const reloadRef = useRef<() => void>(() => undefined);
  const recountRef = useRef<() => void>(() => undefined);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { currentView.current = filter; }, [filter]);
  useEffect(() => {
    if (JSON.stringify(draft) === JSON.stringify(filters)) return;
    const t = setTimeout(() => { setMore(null); setFilters(draft); }, 350);
    return () => clearTimeout(t);
  }, [draft, filters, setFilters]);

  /** The replies, read at most once per REPLIES_FRESH_MS. Nothing on screen waits for them; what they change is put right when they come. */
  const readReplies = useCallback((): void => {
    const last = repliesRead.current;
    if (last && Date.now() - last.at <= REPLIES_FRESH_MS) return;
    const mine: NonNullable<typeof repliesRead.current> = { at: Date.now() };
    repliesRead.current = mine;
    setCheckingReplies(true);
    mine.read = fetchReplied().then((read) => {
      mine.done = true;
      if (repliesRead.current !== mine || !alive.current) return;
      if (!read) repliesRead.current = null; // not read: the next load tries again
      // A failed read keeps the replies already found (they stay true), but nothing counts as checked any more.
      const found = lastReplies.current = read ?? (lastReplies.current ? { ...lastReplies.current, checkedFrom: null } : null);
      const times = found ? repliedTimes(found) : undefined;
      if (!sameTimes(times, repliedRef.current)) repliedRef.current = times;
      setReplies(found);
      setCheckingReplies(false);
      if (found) keepInbox(owner, { replies: found });
      if (reading.current > 0) return; // the list on its way looks at them itself when it is in
      if (listRead.current && needsReadingAgain(listRead.current, repliedRef.current)) reloadRef.current();
      else if (countsRead.current?.done && countsRead.current.replied !== repliedRef.current) recountRef.current();
    });
  }, [owner]);

  /** The numbers on the tabs (and, with the Filters panel open, on every label). Only the latest asking is used, however late the others answer. */
  const readCounts = useCallback(async () => {
    if (!supabase) return;
    const mine: CountsRead = { filters, labels: labelsWanted.current, replied: undefined, done: false };
    countsRead.current = mine;
    if (repliesRead.current && !repliesRead.current.done) await waitFor(repliesRead.current.read);
    if (countsRead.current !== mine || !alive.current) return;
    mine.replied = repliedRef.current;
    const counted = await countInbox(supabase, { filters, replied: mine.replied, labels: mine.labels, ...(p200Ref.current === false ? { p200: false } : {}) });
    if (countsRead.current !== mine || !alive.current) return;
    if (mine.replied !== repliedRef.current) return recountRef.current(); // the replies came meanwhile
    setCounts(counted);
    countedFor.current = mine.filters;
    mine.done = true;
    // A number that couldn't be read is asked for again with the next list.
    if (counted.business === undefined || counted.all === undefined || (mine.replied && counted.replied === undefined)) countsRead.current = null;
  }, [filters]);

  const load = useCallback(async (view: InboxFilter) => {
    if (!supabase) return;
    const mine = ++seq.current;
    setState((s) => (s === "ready" ? s : "loading"));
    reading.current += 1;
    let result: Awaited<ReturnType<typeof loadInbox>>;
    let replied: RepliedAt | undefined;
    try {
      readReplies();
      if (view === "replied" && !repliedRef.current) {
        await waitFor(repliesRead.current?.read);
        if (mine !== seq.current) return;
      }
      replied = repliedRef.current;
      result = await loadInbox(supabase, view, { filters, replied, ...(p200Ref.current === false ? { p200: false } : {}) });
    } finally {
      reading.current -= 1;
    }
    if (mine !== seq.current) return;
    if (!result.ok) return setState(result.reason === "needs_update" ? "needs_update" : "error");
    p200Ref.current = result.p200 === true;
    listRead.current = { view, filters, replied, rows: result.rows, more: result.more };
    setP200(result.p200 === true);
    setRows(result.rows);
    setMore(result.more ? { cursor: result.cursor } : null);
    if (countedFor.current !== filters) setCounts({}); // another search's numbers, or last visit's: none until this one is counted
    setFresh(true);
    setState("ready");
    if (needsReadingAgain(listRead.current, repliedRef.current)) return reloadRef.current();
    const asked = countsRead.current;
    if (!asked || asked.filters !== filters || (labelsWanted.current && !asked.labels) || (asked.done && asked.replied !== repliedRef.current)) void readCounts();
  }, [filters, readReplies, readCounts]);
  useEffect(() => {
    reloadRef.current = () => { if (alive.current) void load(currentView.current); };
    recountRef.current = () => void readCounts();
  }, [load, readCounts]);

  // The counts of the labels are asked for when the Filters panel, the only place that shows them, is opened.
  useEffect(() => {
    labelsWanted.current = showFilters;
    if (showFilters && fresh && !countsRead.current?.labels) void readCounts();
  }, [showFilters, fresh, readCounts]);

  // What is on screen is kept for the next visit, as it is after every sort, hide or new label.
  useEffect(() => {
    const read = listRead.current;
    if (fresh && state === "ready" && read) keepInbox(owner, { list: { view: read.view, filters: read.filters, rows, more: more !== null, counts, p200 } });
  }, [owner, fresh, state, rows, more, counts, p200]);

  async function loadOlder() {
    if (!supabase || !more?.cursor || older) return;
    const mine = dropReadsInFlight();
    if (listRead.current) listRead.current.older = true;
    setOlder(true);
    try {
      const result = await loadInbox(supabase, filter, { before: more.cursor, filters, replied: repliedRef.current, ...(p200Ref.current === false ? { p200: false } : {}) });
      if (mine !== seq.current) return;
      if (!result.ok) return void toast.error("Couldn't read older e-mails. Try again.");
      setRows((all) => { const seen = new Set(all.map((r) => r.id)); return [...all, ...result.rows.filter((r) => !seen.has(r.id))]; });
      setMore(result.more ? { cursor: result.cursor } : null);
    } finally {
      setOlder(false);
      restartDroppedRead(); // new e-mail was being read when Show older was pressed: read it again, or it would stay missing
    }
  }

  useEffect(() => {
    if (!loaded || !on || !available) return;
    void load(filter);
    // The browser's inbox check (lib/inbox-auto-check.ts) says when it stored new e-mails.
    const reload = () => { repliesRead.current = null; countsRead.current = null; void load(filter); };
    window.addEventListener(INBOX_NEW_EVENT, reload);
    return () => window.removeEventListener(INBOX_NEW_EVENT, reload);
  }, [loaded, on, available, load, filter]);

  const options = useMemo(() => inboxFilterOptions(counts), [counts]);
  const tabs: typeof options = [
    ...options.filter((o) => o.value === "business"),
    { value: "replied", label: "Replied", count: counts.replied ?? null },
    ...options.filter((o) => o.value === "all"),
  ];
  const filterBadge = activeFilterCount(filters) + (tabs.some((t) => t.value === filter) ? 0 : 1);

  // The customers for the customer filter: read once, when the Filters panel is first opened.
  useEffect(() => {
    if (!showFilters || !supabase || customers.length) return;
    void loadCustomerChoices(supabase).then(setCustomers);
  }, [showFilters, customers.length]);
  const shown = useMemo(() => rows.filter((r) => inFilter(r, filter, repliedTimes(replies))), [rows, filter, replies]);

  async function sort(row: InboxRow, action: SortAction, label: string) {
    if (!supabase || busy) return;
    setBusy(row.id);
    try {
      if (action === "make_rfq") {
        const same = await findSimilarRfq(supabase, row);
        if (same && !window.confirm(`An RFQ from ${row.from} with this subject was already made in the last 30 days${same.customer ? ` (${same.customer})` : ""}. Is this the same enquiry sent again? Press Cancel to keep one RFQ, or OK to make another.`)) return;
      }
      const result = await sortInboxEmail(supabase, row.id, action);
      if (!result.ok) return void toast.error(result.message);
      dropReadsInFlight();
      setRows((all) => all.map((r) => (r.id === row.id ? { ...r, sortStatus: result.sortStatus, rfqId: result.rfqId ?? r.rfqId } : r)));
      toast.success(action === "make_rfq" ? "RFQ made. Open RFQ shows it." : `${label}: done`);
      void readCounts(); // used only if nothing newer asks meanwhile (review #775, Neon): a new-mail read has fresher counts of its own
    } finally {
      setBusy(null);
      restartDroppedRead();
    }
  }

  /** Hide, Restore or a new label: one call, then the row on screen is updated (never read again unless a read was on its way). */
  async function change(row: InboxRow, run: () => Promise<{ ok: true } | { ok: false; message: string }>, patch: Partial<InboxRow>, done: string) {
    if (!supabase || busy) return;
    setBusy(row.id);
    try {
      const result = await run();
      if (!result.ok) return void toast.error(result.message);
      dropReadsInFlight();
      setRows((all) => all.map((r) => (r.id === row.id ? { ...r, ...patch } : r)));
      toast.success(done);
      void readCounts();
    } finally {
      setBusy(null);
      restartDroppedRead();
    }
  }
  const hide = (row: InboxRow) => change(row, () => hideInboxEmail(supabase!, row.id), { hiddenState: "hidden", hiddenReason: "manual" }, "Hidden from the Business inbox. It is still in All emails.");
  const restore = (row: InboxRow) => change(row, () => restoreInboxEmail(supabase!, row.id), { hiddenState: "shown", hiddenReason: "manual" }, "Restored to the Business inbox.");
  const relabel = (row: InboxRow, kind: InboxKind) =>
    change(row, () => reclassifyInboxEmail(supabase!, row.id, kind), { kind, label: inboxLabel(kind), kindAuto: row.kindAuto ?? row.kind,
      ...(row.hiddenState === "hidden" && row.hiddenReason === "rule" && (kind === "unsure" || kind === "bounce") ? { hiddenState: null, hiddenReason: null } : {}) },
    `Label changed to ${inboxLabel(kind)}.`);

  /** A read already on its way started before this change: its answer is dropped, and the view is read again once the change ends. */
  function dropReadsInFlight() {
    seq.current++;
    if (reading.current > 0) restart.current = true;
    return seq.current;
  }
  function restartDroppedRead() {
    if (!restart.current) return;
    restart.current = false;
    void load(currentView.current);
  }

  async function clearMark(row: InboxRow, historyId: string) {
    if (!supabase || busy) return;
    setBusy(row.id);
    try {
      const result = await clearNotDelivered(supabase, historyId);
      if (!result.ok) return void toast.error(result.message);
      dropReadsInFlight(); // a read that started before the clear would bring the mark back
      setRows((all) => all.map((r) => (r.id === row.id ? { ...r, notDeliveredMark: false } : r)));
      toast.success(result.changed ? "Cleared: the e-mail is no longer marked Not delivered." : "That e-mail was already cleared.");
    } finally {
      setBusy(null);
      restartDroppedRead();
    }
  }

  if (!loaded) return <LoadingState label="Loading the inbox" />;
  if (!on) return <div className={premiumTokens}><EmptyState title="Inbox is off" detail={INBOX_FLOW_OFF_NOTICE} headingLevel={2} /></div>;
  if (!available) return <div className={premiumTokens}><EmptyState title="Inbox unavailable" detail="The inbox is not available in this mode." headingLevel={2} /></div>;

  return (
    <div className={`${premiumTokens} space-y-6`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Inbox</h1>
          <p className="mt-2 text-sm text-slate-500">Business inbox is your correspondence and anything that needs you. Replied is what has been answered, from Tolra or Outlook. All emails is everything Tolra read, hidden mail included. Nothing is sent or changed in Outlook.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="min-h-11" onClick={() => setRulesOpen(true)}>Rules</Button>
          <Button variant="outline" className="min-h-11" disabled={state === "loading"} onClick={() => { p200Ref.current = null; countsRead.current = null; if (repliesRead.current?.done) repliesRead.current = null; void load(filter); }}><RefreshCw className="size-4" /> Refresh</Button>
        </div>
      </div>
      <InboxCheckBar />

      {state === "needs_update" ? <EmptyState title="Inbox needs a database update" detail={`${NEEDS_DATABASE_UPDATE} (database update 184)`} headingLevel={2} />
        : state === "error" ? <FailedState title="Couldn’t read the inbox" detail="The inbox can’t be read right now." onRetry={() => { countsRead.current = null; void load(filter); }} retryLabel="Retry" headingLevel={2} />
        : state !== "ready" ? <LoadingState label="Loading e-mails" /> : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap gap-2" role="tablist" aria-label="Choose the view">
                {tabs.map((o) => (
                  <Button key={o.value} role="tab" aria-selected={!sent && filter === o.value} size="sm" variant={!sent && filter === o.value ? "default" : "outline"} className="min-h-11 sm:min-h-9" disabled={busy !== null} onClick={() => { if (sent) setSent(false); if (o.value === filter) return; setMore(null); setState("loading"); setFilter(o.value); }}>
                    {o.count === null ? o.label : `${o.label} (${o.count})`}
                  </Button>
                ))}
                <Button role="tab" aria-selected={sent} size="sm" variant={sent ? "default" : "outline"} className="min-h-11 sm:min-h-9" disabled={busy !== null} onClick={() => setSent(true)}>Sent</Button>
              </div>
              {sent ? null : <><form role="search" className="flex min-w-0 flex-1 basis-56 gap-2" onSubmit={(e) => { e.preventDefault(); setMore(null); setFilters(draft); }}>
                <Input type="search" className="max-sm:min-h-11!" aria-label="Search e-mails" placeholder="Search subject, sender or preview" maxLength={100} value={draft.search} onChange={(e) => setDraft({ ...draft, search: e.target.value })} />
              </form>
              <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-9" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
                <SlidersHorizontal className="size-4" /> Filters{filterBadge ? ` (${filterBadge})` : ""}
              </Button></>}
            </div>
            {sent ? <SentList /> : <>
            {showFilters ? (
              <InboxFiltersPanel filters={draft} onChange={setDraft} customers={customers} views={options} view={filter} disabled={busy !== null}
                onView={(v) => { setMore(null); setState("loading"); setFilter(v === filter ? "business" : v); }} />
            ) : null}
            {p200 === false ? <p className="text-sm text-slate-600" role="note">Hide, Restore, labels and Rules need the database update (p200). The Business inbox is shown using each e-mail&apos;s label and status only.</p> : null}
            {/* In the space above the list, so no e-mail moves when it goes. */}
            {checkingReplies ? <div className="relative mb-0! h-0"><p className="absolute inset-x-0 bottom-0.5 truncate text-xs leading-5 text-slate-600 sm:text-sm" role="note">Still checking which e-mails have been replied to.</p></div>
              : replies?.checkedFrom ? null : <p className="text-sm text-slate-600" role="note">{replies ? "Tolra couldn’t check Outlook for replies just now, so some answered e-mails may not be marked." : "Tolra couldn’t check which e-mails have been replied to just now."} Press Refresh to try again.</p>}
            {more && fresh && filter === "to_sort" ? <p className="text-xs text-amber-800">More than {TO_SORT_CAP} e-mails are waiting to be sorted. The newest are shown; Show older lists the rest.</p> : null}
            <UpdatingArea updating={!fresh && shown.length > 0} className="space-y-6">
            {shown.length === 0 && !fresh ? <LoadingState label="Loading e-mails" /> : shown.length === 0 ? <EmptyState title={filter === "to_sort" ? "Nothing to sort" : filter === "replied" ? (replies ? "No replies yet" : "Replies not checked yet") : filter === "business" && activeFilterCount(filters) + (filters.search.trim() ? 1 : 0) === 0 ? "Nothing needs you" : "No e-mails here"} detail={filter === "business" ? "Mail hidden or set aside is still in All emails." : undefined} headingLevel={2} compact /> : (
              <InboxRows rows={shown} draw={(row) => {
                  const reply = replies?.replied[row.id] ?? null;
                  const light = inboxLight(row, reply, checkingReplies ? null : replies?.checkedFrom ?? null);
                  return (
                  <li key={row.id}>
                    <Card className="relative">
                      <span aria-hidden="true" data-testid="inbox-light-edge" className={`absolute inset-y-0 left-0 w-1.5 ${COLOUR_CLASSES[light.colour].dot}`} />
                      <CardContent className="space-y-2 p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span data-testid="inbox-light" className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${COLOUR_CLASSES[light.colour].badge}`}>{light.words}</span>
                          {reply ? <span className="text-xs text-slate-600">{fmtDateTime(reply.at)}, from {reply.via === "outlook" ? "Outlook" : "Tolra"}</span> : null}
                          <Badge variant="outline">{row.label}</Badge>
                          {row.sortStatus === "ignored" ? <Badge variant="secondary">Ignored</Badge> : row.sortStatus === "to_sort" ? <Badge>To sort</Badge> : null}
                          {row.hiddenState === "hidden" ? <Badge variant="secondary">{row.hiddenReason === "rule" ? "Hidden by a rule" : "Hidden"}</Badge> : null}
                          {row.kindAuto && row.kindAuto !== row.kind ? <Badge variant="outline">Was: {inboxLabel(row.kindAuto)}</Badge> : null}
                          {row.hasAttachments ? <Paperclip className="size-4 text-slate-500" aria-label="Has attachments" /> : null}
                          <span className="ml-auto text-xs text-slate-500">{fmtDate(row.receivedAt)}</span>
                        </div>
                        <button type="button" className="block text-left" onClick={() => setViewing(row.id)}>
                          <span className="block font-medium text-slate-900">{row.subject}</span>
                          <span className="block text-sm text-slate-600">{row.fromName ? `${row.fromName} <${row.from}>` : row.from}</span>
                          {row.preview ? <span className="mt-1 block line-clamp-2 text-sm text-slate-500"><HighlightedText text={row.preview} /></span> : null}
                        </button>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" onClick={() => setViewing(row.id)}>View</Button>
                          {inboxActions(row).map((a) => a.type === "open"
                            ? <Button key={a.label} asChild size="sm" variant="outline" className="min-h-11 sm:min-h-9"><Link href={a.href}>{a.label}</Link></Button>
                            : a.type === "clear_not_delivered"
                              ? <Button key={a.label} size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy !== null} onClick={() => void clearMark(row, a.historyId)}>{a.label}</Button>
                              : <Button key={a.label} size="sm" variant={a.action === "make_rfq" ? "default" : "outline"} className="min-h-11 sm:min-h-9" disabled={busy !== null} onClick={() => void sort(row, a.action, a.label)}>{a.label}</Button>)}
                          {(() => {
                            const a = supplierInboxAction(row.kind, { inboundEmailId: row.id, purchaseOrderId: row.purchaseOrderId }, hiddenNav);
                            return a ? <Button key={a.label} asChild size="sm" className="min-h-11 sm:min-h-9"><Link href={a.href} onClick={() => startListAfresh(a.href.split("?")[0])}>{a.label}</Link></Button> : null;
                          })()}
                          {p200 ? (
                            <>
                              {inBusinessInbox(row)
                                ? <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy !== null} onClick={() => void hide(row)}>Hide</Button>
                                : <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy !== null} onClick={() => void restore(row)}>Restore</Button>}
                              <select aria-label={`Change label of: ${row.subject}`} className="min-h-11 min-w-0 max-w-full rounded-lg border border-input bg-surface px-2 text-base text-ink sm:min-h-9 sm:text-sm" disabled={busy !== null}
                                value={row.kind ?? ""} onChange={(e) => { if (e.target.value && e.target.value !== row.kind) void relabel(row, e.target.value as InboxKind); }}>
                                {row.kind === null ? <option value="">Not labelled</option> : null}
                                {INBOX_KINDS.map((k) => <option key={k} value={k}>{inboxLabel(k)}</option>)}
                              </select>
                            </>
                          ) : null}
                        </div>
                      </CardContent>
                    </Card>
                  </li>
                  );
                }} />
            )}
            {more ? <Button variant="outline" className="min-h-11" disabled={older} onClick={() => void loadOlder()}>{older ? "Reading…" : "Show older e-mails"}</Button> : null}
            </UpdatingArea>
            </>}
          </>
        )}
      <InboxRulesDialog open={rulesOpen} onOpenChange={setRulesOpen} onChanged={() => { countsRead.current = null; void load(currentView.current); }} />
      <EmailViewer emailId={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
