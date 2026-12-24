"use client";

/**
 * Supplier correspondence on a purchase order: the e-mails linked to it (from the Inbox, p186/125), and, when the person came from an Inbox
 * e-mail ("Enter the bill", "Book goods in"), a one-click Link for that e-mail. Each opens in Tolra with its attachments (the supplier's
 * invoice or delivery note), so nothing needs the mailbox. Reads, links and unlinks only; nothing is sent. Hides itself when there is nothing to show.
 */
import { useCallback, useEffect, useState } from "react";
import { Mail } from "lucide-react";

import { UnlinkEmailButton } from "@/components/email/unlink-email-button";
import { EmailViewer, LINKED_EMAIL_COLUMNS, linkEmail, toLinkedEmail, type LinkedEmail } from "@/components/inbound-email-links";
import { LinkEmailPicker } from "@/components/link-email-picker";
import { Button } from "@/components/ui/button";
import { fmtDate } from "@/lib/dates";
import { useEmailLinksChanged } from "@/lib/email/unlink-inbound-email";
import { supabase } from "@/lib/supabase";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";

const SUPPLIER_KINDS = ["supplier_invoice", "supplier_delivery_note", "material_cert", "supplier_quote", "supplier", "unsure"] as const;

export function PoLinkedEmails({ purchaseOrderId, poRef, inboxEmailId }: { purchaseOrderId: string; poRef: string; inboxEmailId?: string | null }) {
  const [emails, setEmails] = useState<LinkedEmail[]>([]);
  const [candidate, setCandidate] = useState<LinkedEmail | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const on = useCompanyUiSwitch("inbox-flow:on");

  const load = useCallback(async () => {
    if (!supabase) return;
    const { data, error } = await supabase.from("inbound_emails").select(LINKED_EMAIL_COLUMNS).eq("linked_purchase_order_id", purchaseOrderId).order("received_at", { ascending: false }).limit(50);
    let list: LinkedEmail[] = !error && data ? data.map((r) => toLinkedEmail(r as Record<string, unknown>)) : [];
    // E-mails a bill on this order was entered from count too (the bill keeps the e-mail it came from).
    const billed = await supabase.from("supplier_bills").select("inbound_email_id").eq("purchase_order_id", purchaseOrderId).not("inbound_email_id", "is", null).limit(50);
    const ids = [...new Set(((billed.error ? [] : billed.data) ?? []).map((b) => String((b as { inbound_email_id: string }).inbound_email_id)))].filter((id) => !list.some((e) => e.id === id));
    if (ids.length) {
      const more = await supabase.from("inbound_emails").select(LINKED_EMAIL_COLUMNS).in("id", ids);
      if (!more.error && more.data) list = [...list, ...more.data.map((r) => toLinkedEmail(r as Record<string, unknown>))];
    }
    setEmails(list);
    setReady(!error);
    if (inboxEmailId) {
      const one = await supabase.from("inbound_emails").select(LINKED_EMAIL_COLUMNS).eq("id", inboxEmailId).maybeSingle();
      setCandidate(!one.error && one.data ? toLinkedEmail(one.data as Record<string, unknown>) : null);
    }
  }, [purchaseOrderId, inboxEmailId]);
  useEffect(() => { void load(); }, [load]);
  useEmailLinksChanged(() => void load());

  const toLink = candidate && candidate.linkedPurchaseOrderId !== purchaseOrderId ? candidate : null;
  if (!on || (!ready && !emails.length && !toLink)) return null;

  async function link(e: LinkedEmail) {
    setBusy(true);
    try { await linkEmail(e, { kind: "purchase_order", id: purchaseOrderId, ref: poRef, po: null }); } finally { setBusy(false); }
  }

  return (
    <div data-testid="po-linked-emails" className="space-y-2 rounded-lg border p-3">
      <p className="text-sm font-medium">Supplier e-mails</p>
      {toLink ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900">
          <span className="min-w-0 flex-1">From the Inbox: <em>{toLink.subject || "(no subject)"}</em> ({toLink.fromName || toLink.fromAddress})</span>
          <Button size="sm" variant="outline" onClick={() => setViewing(toLink.id)}>View</Button>
          <Button size="sm" disabled={busy} onClick={() => void link(toLink)}>Link to {poRef}</Button>
        </div>
      ) : null}
      {!emails.length && !toLink ? <p className="text-sm text-slate-500">No supplier e-mails linked to this order yet. Use the Inbox (Enter the bill / Book goods in) to bring one in.</p> : null}
      {emails.map((e) => (
        <div key={e.id} className="flex flex-wrap items-center gap-2 text-sm">
          <Mail className="size-4 text-slate-500" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{e.subject || "(no subject)"} <span className="text-slate-500">· {e.fromName || e.fromAddress} · {fmtDate(e.receivedAt)}</span></span>
          <Button size="sm" variant="outline" onClick={() => setViewing(e.id)}>View</Button>
          {/* An e-mail listed only because a bill came from it isn't linked to this order: there is nothing to unlink. */}
          {e.linkedPurchaseOrderId === purchaseOrderId ? <UnlinkEmailButton emailId={e.id} emailPo={null} target={{ kind: "purchase_order", id: purchaseOrderId, ref: poRef }} /> : null}
        </div>
      ))}
      <LinkEmailPicker target={{ kind: "purchase_order", id: purchaseOrderId, ref: poRef }} kinds={SUPPLIER_KINDS} />
      <EmailViewer emailId={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
