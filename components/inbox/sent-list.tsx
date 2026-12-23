"use client";

/**
 * The Inbox's Sent tab: e-mails Tolra has on record as going out (email_history), newest first, each with its state in words.
 * Read-only, under the person's own session (company RLS). Never says "Delivered": see lib/inbox/sent-state.ts.
 */
import { useCallback, useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState, FailedState, LoadingState } from "@/components/ui/premium";
import { fmtDate } from "@/lib/dates";
import { SENT_COLUMNS, sentState, toSentRow, type SentRow, type SentTone } from "@/lib/inbox/sent-state";
import { supabase } from "@/lib/supabase";

const TONE: Record<SentTone, string> = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-100",
  warn: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100",
  bad: "border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-100",
  muted: "border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200",
};

export function SentList() {
  const [rows, setRows] = useState<SentRow[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  const load = useCallback(async () => {
    const db = supabase;
    if (!db) return setState("error");
    setState("loading");
    const read = (cols: string) => db.from("email_history").select(cols).order("drafted_at", { ascending: false }).limit(100);
    // delivery_status exists only once database update 184 is applied: without it, read the history as before.
    let result = await read(`${SENT_COLUMNS}, delivery_status, delivery_reason`);
    if (result.error) result = await read(SENT_COLUMNS);
    if (result.error) return setState("error");
    setRows(((result.data ?? []) as unknown as Array<Record<string, unknown>>).map(toSentRow));
    setState("ready");
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (state === "loading") return <LoadingState label="Loading sent e-mails" />;
  if (state === "error") return <FailedState title="Couldn’t read sent e-mails" detail="Sent e-mails can’t be read right now." onRetry={() => void load()} retryLabel="Retry" headingLevel={2} />;
  if (rows.length === 0) return <EmptyState title="Nothing sent yet" detail="E-mails sent from Tolra, and drafts that were not sent, appear here." headingLevel={2} compact />;
  return (
    <ul className="space-y-3" aria-label="Sent e-mails">
      {rows.map((row) => {
        const st = sentState(row.status, row.deliveryStatus, row.deliveryReason);
        return (
          <li key={row.id}>
            <Card>
              <CardContent className="space-y-1 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONE[st.tone]}`}>{st.label}</span>
                  {row.relatedType && row.relatedType !== "general" ? <Badge variant="outline">{row.relatedType.replace(/_/g, " ")}</Badge> : null}
                  {row.at ? <span className="ml-auto text-xs text-slate-500 dark:text-slate-400">{fmtDate(row.at)}</span> : null}
                </div>
                <span className="block break-words font-medium text-slate-900 dark:text-slate-100">{row.subject}</span>
                <span className="block break-words text-sm text-slate-600 dark:text-slate-300">To: {row.to}</span>
                <span className="block text-sm text-slate-600 dark:text-slate-300">{st.detail}</span>
              </CardContent>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}
