"use client";

/**
 * The Inbox page body (plan "email to invoice", Track A, A1; module 6). Every e-mail the company's inbox check stored, newest first, with
 * its label, filed under To sort / each label / Ignored, and one-click actions (lib/integrations/microsoft/inbox-list.ts). Admin and office
 * only; nothing is read while the company switch inbox-flow:on is off. RFQs still show on the RFQ page as before.
 * Inputs: the company switch (useOrgSettings), the signed-in role (RoleGate), the rows loadInbox reads under the person's own session.
 * Outputs: Make RFQ / Ignore / Back to sort through p184's sort_inbound_email; links to the linked record; the stored e-mail in a viewer.
 * Each view is read from the database on its own, To sort uncapped in practice, the rest a page at a time with "Show older" (review #775
 * M1); a read that started before a newer read or a sort is dropped, so a sorted e-mail never comes back on screen (review #775 N2), and
 * a read a sort dropped is started again when the sort ends; the filter tabs wait while a sort runs (review #775, ChatGPT M1).
 * Must not change: it never sends e-mail, sets a price or records money; it hides no e-mail (machine mail stays listed under its label).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Paperclip, RefreshCw } from "lucide-react";

import { EmailViewer } from "@/components/inbound-email-links";
import { RoleGate } from "@/components/role-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState, FailedState, LoadingState, premiumTokens } from "@/components/ui/premium";
import { fmtDate } from "@/lib/dates";
import { DEMO_MODE } from "@/lib/demo";
import { NEEDS_DATABASE_UPDATE } from "@/lib/db-missing";
import { INBOX_NEW_EVENT } from "@/lib/inbox-auto-check";
import { INBOX_FLOW_OFF_NOTICE, inboxFlowEnabled } from "@/lib/integrations/microsoft/inbox-flow-switch";
import {
  clearNotDelivered, countInbox, type InboxCounts, type InboxCursor, inboxActions, inboxFilterOptions, inFilter, loadInbox, sortInboxEmail, TO_SORT_CAP,
  type InboxFilter, type InboxRow, type SortAction,
} from "@/lib/integrations/microsoft/inbox-list";
import { useOrgSettings } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";

export function InboxPage() {
  return (
    <RoleGate allowed={["admin", "office"]}>
      <InboxBody />
    </RoleGate>
  );
}

function InboxBody() {
  const { hiddenNav, loaded } = useOrgSettings();
  const on = inboxFlowEnabled(hiddenNav);
  const available = !DEMO_MODE && Boolean(supabase);
  const [rows, setRows] = useState<InboxRow[]>([]);
  const [counts, setCounts] = useState<InboxCounts>({});
  const [more, setMore] = useState<{ cursor: InboxCursor | null } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "needs_update" | "error">("idle");
  const [filter, setFilter] = useState<InboxFilter>("to_sort");
  const [busy, setBusy] = useState<string | null>(null);
  const [older, setOlder] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  // Every read and every sort takes the next number; a read's answer is used only if nothing newer started since (review #775 N2).
  const seq = useRef(0);
  // Reads on their way, and whether a sort dropped one: then the view is read again when the sort ends, so it is never left on the
  // skeleton (review #775, ChatGPT M1).
  const reading = useRef(0);
  const restart = useRef(false);
  const currentView = useRef<InboxFilter>(filter);
  useEffect(() => { currentView.current = filter; }, [filter]);

  const load = useCallback(async (view: InboxFilter) => {
    if (!supabase) return;
    const mine = ++seq.current;
    setState((s) => (s === "ready" ? s : "loading"));
    reading.current += 1;
    let result: Awaited<ReturnType<typeof loadInbox>>;
    let counted: InboxCounts;
    try {
      [result, counted] = await Promise.all([loadInbox(supabase, view), countInbox(supabase)]);
    } finally {
      reading.current -= 1;
    }
    if (mine !== seq.current) return;
    if (!result.ok) return setState(result.reason === "needs_update" ? "needs_update" : "error");
    setRows(result.rows);
    setMore(result.more ? { cursor: result.cursor } : null);
    setCounts(counted);
    setState("ready");
  }, []);

  async function loadOlder() {
    if (!supabase || !more?.cursor || older) return;
    const mine = ++seq.current;
    setOlder(true);
    try {
      const result = await loadInbox(supabase, filter, { before: more.cursor });
      if (mine !== seq.current) return;
      if (!result.ok) return void toast.error("Couldn't read older e-mails. Try again.");
      setRows((all) => { const seen = new Set(all.map((r) => r.id)); return [...all, ...result.rows.filter((r) => !seen.has(r.id))]; });
      setMore(result.more ? { cursor: result.cursor } : null);
    } finally {
      setOlder(false);
    }
  }

  useEffect(() => {
    if (!loaded || !on || !available) return;
    void load(filter);
    // The browser's inbox check (lib/inbox-auto-check.ts) says when it stored new e-mails.
    const reload = () => void load(filter);
    window.addEventListener(INBOX_NEW_EVENT, reload);
    return () => window.removeEventListener(INBOX_NEW_EVENT, reload);
  }, [loaded, on, available, load, filter]);

  const options = useMemo(() => inboxFilterOptions(counts), [counts]);
  const shown = useMemo(() => rows.filter((r) => inFilter(r, filter)), [rows, filter]);

  async function sort(row: InboxRow, action: SortAction, label: string) {
    if (!supabase || busy) return;
    setBusy(row.id);
    try {
      const result = await sortInboxEmail(supabase, row.id, action);
      if (!result.ok) return void toast.error(result.message);
      const mine = dropReadsInFlight();
      setRows((all) => all.map((r) => (r.id === row.id ? { ...r, sortStatus: result.sortStatus, rfqId: result.rfqId ?? r.rfqId } : r)));
      toast.success(action === "make_rfq" ? "RFQ made. Open RFQ shows it." : `${label}: done`);
      const counted = await countInbox(supabase);
      // Only if nothing newer started meanwhile (review #775, Neon): a new-mail read in this window has fresher counts of its own.
      if (mine === seq.current) setCounts(counted);
    } finally {
      setBusy(null);
      restartDroppedRead();
    }
  }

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
          <p className="mt-2 text-sm text-slate-500">Every e-mail in the company inbox, with what Tolra thinks it is. Nothing is sent or changed until you click.</p>
        </div>
        <Button variant="outline" className="min-h-11" disabled={state === "loading"} onClick={() => void load(filter)}><RefreshCw className="size-4" /> Refresh</Button>
      </div>

      {state === "needs_update" ? <EmptyState title="Inbox needs a database update" detail={`${NEEDS_DATABASE_UPDATE} (database update 184)`} headingLevel={2} />
        : state === "error" ? <FailedState title="Couldn’t read the inbox" detail="The inbox can’t be read right now." onRetry={() => void load(filter)} retryLabel="Retry" headingLevel={2} />
        : state !== "ready" ? <LoadingState label="Loading e-mails" /> : (
          <>
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter e-mails">
              {options.map((o) => (
                <Button key={o.value} role="tab" aria-selected={filter === o.value} size="sm" variant={filter === o.value ? "default" : "outline"} className="min-h-9" disabled={busy !== null} onClick={() => { if (o.value === filter) return; setMore(null); setState("loading"); setFilter(o.value); }}>
                  {o.count === null ? o.label : `${o.label} (${o.count})`}
                </Button>
              ))}
            </div>
            {more && filter === "to_sort" ? <p className="text-xs text-amber-800">More than {TO_SORT_CAP} e-mails are waiting to be sorted. The newest are shown; Show older lists the rest.</p> : null}
            {shown.length === 0 ? <EmptyState title={filter === "to_sort" ? "Nothing to sort" : "No e-mails here"} headingLevel={2} compact /> : (
              <ul className="space-y-3">
                {shown.map((row) => (
                  <li key={row.id}>
                    <Card>
                      <CardContent className="space-y-2 p-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline">{row.label}</Badge>
                          {row.sortStatus === "ignored" ? <Badge variant="secondary">Ignored</Badge> : row.sortStatus === "to_sort" ? <Badge>To sort</Badge> : null}
                          {row.hasAttachments ? <Paperclip className="size-4 text-slate-500" aria-label="Has attachments" /> : null}
                          <span className="ml-auto text-xs text-slate-500">{fmtDate(row.receivedAt)}</span>
                        </div>
                        <button type="button" className="block text-left" onClick={() => setViewing(row.id)}>
                          <span className="block font-medium text-slate-900">{row.subject}</span>
                          <span className="block text-sm text-slate-600">{row.fromName ? `${row.fromName} <${row.from}>` : row.from}</span>
                          {row.preview ? <span className="mt-1 block line-clamp-2 text-sm text-slate-500">{row.preview}</span> : null}
                        </button>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <Button size="sm" variant="outline" className="min-h-9" onClick={() => setViewing(row.id)}>View</Button>
                          {inboxActions(row).map((a) => a.type === "open"
                            ? <Button key={a.label} asChild size="sm" variant="outline" className="min-h-9"><Link href={a.href}>{a.label}</Link></Button>
                            : a.type === "clear_not_delivered"
                              ? <Button key={a.label} size="sm" variant="outline" className="min-h-9" disabled={busy !== null} onClick={() => void clearMark(row, a.historyId)}>{a.label}</Button>
                              : <Button key={a.label} size="sm" variant={a.action === "make_rfq" ? "default" : "outline"} className="min-h-9" disabled={busy !== null} onClick={() => void sort(row, a.action, a.label)}>{a.label}</Button>)}
                        </div>
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
            {more ? <Button variant="outline" className="min-h-11" disabled={older} onClick={() => void loadOlder()}>{older ? "Reading…" : "Show older e-mails"}</Button> : null}
          </>
        )}
      <EmailViewer emailId={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
