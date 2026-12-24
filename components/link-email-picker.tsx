"use client";

/**
 * "Link an e-mail" for a record that has none yet (a purchase order's supplier e-mail, a quote's customer PO e-mail): lists the company's recent
 * e-mails of the right kinds that aren't linked to a record, and links the chosen one with the same one-click Link the Inbox uses
 * (link_inbound_email), after which every list of linked e-mails on the screen reads itself again. Nothing is created or sent. Hidden when the inbox switch is off or the read fails.
 */
import { useCallback, useEffect, useState } from "react";

import { LINKED_EMAIL_COLUMNS, linkEmail, toLinkedEmail, type LinkedEmail } from "@/components/inbound-email-links";
import { Button } from "@/components/ui/button";
import { fmtDate } from "@/lib/dates";
import { useEmailLinksChanged } from "@/lib/email/unlink-inbound-email";
import { supabase } from "@/lib/supabase";

export function LinkEmailPicker({ target, kinds }: { target: { kind: "quote" | "purchase_order"; id: string; ref: string }; kinds: readonly string[] }) {
  const [emails, setEmails] = useState<LinkedEmail[] | null>(null);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const col = target.kind === "quote" ? "linked_quote_id" : "linked_purchase_order_id";
  const load = useCallback(async () => {
    if (!supabase) return;
    const { data, error } = await supabase.from("inbound_emails").select(LINKED_EMAIL_COLUMNS).in("kind", [...kinds]).is(col, null).order("received_at", { ascending: false }).limit(30);
    setEmails(error ? null : (data ?? []).map((r) => toLinkedEmail(r as Record<string, unknown>)));
  }, [kinds, col]);
  useEffect(() => { void load(); }, [load]);
  useEmailLinksChanged(() => void load());
  if (!emails?.length) return null;
  const chosen = emails.find((e) => e.id === picked);
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="link-email-picker">
      <select aria-label={`E-mail to link to ${target.ref}`} className="h-9 min-w-0 max-w-full flex-1 rounded-md border px-2" value={picked} onChange={(e) => setPicked(e.target.value)}>
        <option value="">Link an e-mail to {target.ref}…</option>
        {emails.map((e) => <option key={e.id} value={e.id}>{fmtDate(e.receivedAt)} · {e.fromName || e.fromAddress} · {e.subject || "(no subject)"}</option>)}
      </select>
      <Button size="sm" disabled={!chosen || busy} onClick={async () => { if (!chosen) return; setBusy(true); try { if (await linkEmail(chosen, { kind: target.kind, id: target.id, ref: target.ref, po: null })) setPicked(""); } finally { setBusy(false); } }}>Link</Button>
    </div>
  );
}
