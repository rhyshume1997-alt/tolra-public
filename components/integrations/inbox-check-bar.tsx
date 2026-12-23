"use client";

// BOUNDARY: components/integrations/inbox-check-bar.tsx. Input: nothing. Output: a "Check mail now" button and one line saying when this company's
// mailbox was last checked, or why the last check failed. It only asks the SERVER to check (POST /api/mail/check: the same throttled, read-only
// check the browser timer and the background pass use) and tells the Inbox to reload (INBOX_NEW_EVENT). Must not change: it never sends,
// moves or deletes mail, and never calls Microsoft itself. Kept apart from inbox-page.tsx, which is tested to make no fetch.
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { INBOX_CHECK_URL, INBOX_NEW_EVENT, type InboxCheckReply } from "@/lib/inbox-auto-check";

const FAILED: InboxCheckReply = { checked_at: null, new: 0, status: "failed", reason: "Couldn't check mail just now." };

export function inboxCheckLine(check: InboxCheckReply | null): string | null {
  if (!check) return null;
  const last = check.checked_at ? new Date(check.checked_at).toLocaleString("en-GB") : null;
  if (check.status === "checked" || check.status === "recent") return `Last checked ${last ?? "just now"}${check.new > 0 ? ` · ${check.new} new` : ""}`;
  return `${check.reason}${last ? ` Last successful check ${last}.` : ""}`;
}

export function InboxCheckBar() {
  const [check, setCheck] = useState<InboxCheckReply | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const run = useCallback(async (manual: boolean) => {
    setBusy(true);
    let reply: InboxCheckReply = FAILED;
    try {
      const res = await fetch(INBOX_CHECK_URL, { method: "POST" });
      reply = ((await res.json().catch(() => null)) as InboxCheckReply | null) ?? FAILED;
    } catch {
      reply = FAILED;
    }
    if (!alive.current) return;
    setCheck(reply);
    setBusy(false);
    if (manual || reply.new > 0) window.dispatchEvent(new CustomEvent(INBOX_NEW_EVENT, { detail: reply }));
  }, []);
  useEffect(() => {
    alive.current = true;
    void run(false);
    return () => { alive.current = false; };
  }, [run]);
  const line = inboxCheckLine(check);
  const bad = check?.status === "failed" || check?.status === "needs_reconnect";
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => void run(true)}><RefreshCw className="size-4" /> {busy ? "Checking…" : "Check mail now"}</Button>
      {line ? <p role="status" className={`text-sm ${bad ? "text-red-700" : "text-slate-600"}`}>{line}</p> : null}
    </div>
  );
}
