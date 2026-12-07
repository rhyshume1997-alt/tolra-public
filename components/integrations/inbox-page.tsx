"use client";

/**
 * The Inbox page body (plan "email to invoice", Track A, A1; module 6). Every e-mail the company's inbox check stored, newest first, with
 * its label, filed under To sort / each label / Ignored, and one-click actions (lib/integrations/microsoft/inbox-list.ts). Admin and office
 * only; nothing is read while the company switch inbox-flow:on is off. RFQs still show on the RFQ page as before.
 * Inputs: the company switch (useOrgSettings), the signed-in role (RoleGate), the rows loadInbox reads under the person's own session.
 * Outputs: Make RFQ / Ignore / Back to sort through p184's sort_inbound_email; links to the linked record; the stored e-mail in a viewer.
 * Must not change: it never sends e-mail, sets a price or records money; it hides no e-mail (machine mail stays listed under its label).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Paperclip, RefreshCw } from "lucide-react";

import { EmailViewer } from "@/components/inbound-email-links";
import { RoleGate } from "@/components/role-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { fmtDate } from "@/lib/dates";
import { DEMO_MODE } from "@/lib/demo";
import { NEEDS_DATABASE_UPDATE } from "@/lib/db-missing";
import { INBOX_NEW_EVENT } from "@/lib/inbox-auto-check";
import { INBOX_FLOW_OFF_NOTICE, inboxFlowEnabled } from "@/lib/integrations/microsoft/inbox-flow-switch";
import {
  clearNotDelivered, filterInbox, INBOX_LIMIT, inboxActions, inboxFilterOptions, loadInbox, sortInboxEmail, type InboxFilter, type InboxRow, type SortAction,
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
  const [truncated, setTruncated] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "needs_update" | "error">("idle");
  const [filter, setFilter] = useState<InboxFilter>("to_sort");
  const [busy, setBusy] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase) return;
    setState((s) => (s === "ready" ? s : "loading"));
    const result = await loadInbox(supabase);
    if (!result.ok) return setState(result.reason === "needs_update" ? "needs_update" : "error");
    setRows(result.rows);
    setTruncated(result.truncated);
    setState("ready");
  }, []);

  useEffect(() => {
    if (!loaded || !on || !available) return;
    void load();
    // The browser's inbox check (lib/inbox-auto-check.ts) says when it stored new e-mails.
    const reload = () => void load();
    window.addEventListener(INBOX_NEW_EVENT, reload);
    return () => window.removeEventListener(INBOX_NEW_EVENT, reload);
  }, [loaded, on, available, load]);

  const options = useMemo(() => inboxFilterOptions(rows), [rows]);
  const shown = useMemo(() => filterInbox(rows, filter), [rows, filter]);

  async function sort(row: InboxRow, action: SortAction, label: string) {
    if (!supabase || busy) return;
    setBusy(row.id);
    try {
      const result = await sortInboxEmail(supabase, row.id, action);
      if (!result.ok) return void toast.error(result.message);
      setRows((all) => all.map((r) => (r.id === row.id ? { ...r, sortStatus: result.sortStatus, rfqId: result.rfqId ?? r.rfqId } : r)));
      toast.success(action === "make_rfq" ? "RFQ made. It is on the RFQ page." : `${label}: done`);
    } finally {
      setBusy(null);
    }
  }

  async function clearMark(row: InboxRow, historyId: string) {
    if (!supabase || busy) return;
    setBusy(row.id);
    try {
      const result = await clearNotDelivered(supabase, historyId);
      if (!result.ok) return void toast.error(result.message);
      setRows((all) => all.map((r) => (r.id === row.id ? { ...r, notDeliveredMark: false } : r)));
      toast.success(result.changed ? "Cleared: the e-mail is no longer marked Not delivered." : "That e-mail was already cleared.");
    } finally {
      setBusy(null);
    }
  }

  if (!loaded) return <Skeleton className="h-80" />;
  if (!on) return <p className="text-sm text-slate-500">{INBOX_FLOW_OFF_NOTICE}</p>;
  if (!available) return <p className="text-sm text-slate-500">The inbox is not available in this mode.</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Inbox</h1>
          <p className="mt-2 text-sm text-slate-500">Every e-mail in the company inbox, with what Tolra thinks it is. Nothing is sent or changed until you click.</p>
        </div>
        <Button variant="outline" className="min-h-11" disabled={state === "loading"} onClick={() => void load()}><RefreshCw className="size-4" /> Refresh</Button>
      </div>

      {state === "needs_update" ? <p className="text-sm text-slate-500">{NEEDS_DATABASE_UPDATE} (database update 184)</p>
        : state === "error" ? <p className="text-sm text-slate-500">The inbox can&apos;t be read right now.</p>
        : state !== "ready" ? <Skeleton className="h-80" /> : (
          <>
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter e-mails">
              {options.map((o) => (
                <Button key={o.value} role="tab" aria-selected={filter === o.value} size="sm" variant={filter === o.value ? "default" : "outline"} className="min-h-9" onClick={() => setFilter(o.value)}>
                  {o.label} ({o.count})
                </Button>
              ))}
            </div>
            {truncated ? <p className="text-xs text-slate-500">Showing the newest {INBOX_LIMIT} e-mails.</p> : null}
            {shown.length === 0 ? <p className="text-sm text-slate-500">{filter === "to_sort" ? "Nothing to sort." : "No e-mails here."}</p> : (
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
          </>
        )}
      <EmailViewer emailId={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
