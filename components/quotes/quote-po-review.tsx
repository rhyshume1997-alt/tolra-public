"use client";

/**
 * Customer PO review, read only. On a quote with an e-mail linked to it (a customer's PO), the quote's lines and its PO number sit beside
 * what the e-mail says: the PO number(s) Tolra finds in it against the quote's, and the customer's original document (open it from the
 * attachment list). Tolra does NOT read quantities or prices out of a PO, so none are shown for the customer's side and none are guessed:
 * the person compares the lines by eye and decides (Accept, or revise the quote). Nothing here accepts, edits or sends anything.
 */
import { useEffect, useState } from "react";

import { LinkEmailPicker } from "@/components/link-email-picker";
import { EmailAttachments } from "@/components/rfq/email-attachments";
import { Badge } from "@/components/ui/badge";
import { loadLinkedEmails, type LinkedEmail } from "@/components/inbound-email-links";
import { fmtDate } from "@/lib/dates";
import { useEmailLinksChanged } from "@/lib/email/unlink-inbound-email";
import { extractPoNumbers, normalisePo } from "@/lib/po-capture";
import { supabase } from "@/lib/supabase";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";

const CUSTOMER_KINDS = ["customer_po", "acceptance", "unsure"] as const;
/** Only these are a customer's order: a drawing revision or a reply is correspondence, never compared as a PO. */
const PO_KINDS = new Set<string | null>(["customer_po", "acceptance", "unsure", null]);

export type ReviewLine = { description: string; quantity: number; unitPrice: number };
const gbp = (n: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(n);

/** Pure: how the PO numbers found in the e-mail compare with the quote's PO. */
export function poReference(quotePo: string | null | undefined, found: readonly string[]): { state: "match" | "differs" | "none_found" | "quote_blank"; text: string } {
  const want = quotePo?.trim() ? normalisePo(quotePo) : null;
  if (!found.length) return { state: "none_found", text: "No PO number found in the e-mail text. Open the attached PO to read it." };
  if (!want) return { state: "quote_blank", text: `The e-mail names PO ${found.join(", ")}. The quote has no customer PO yet.` };
  if (found.some((f) => normalisePo(f) === want)) return { state: "match", text: `The e-mail's PO number matches the quote's (${quotePo?.trim()}).` };
  return { state: "differs", text: `The e-mail names PO ${found.join(", ")} but the quote has ${quotePo?.trim()}. Check which is right.` };
}

export function QuotePoReview({ quoteId, quoteRef, customerPo, lines }: { quoteId: string; quoteRef: string; customerPo: string | null; lines: readonly ReviewLine[] }) {
  const [emails, setEmails] = useState<LinkedEmail[]>([]);
  const [tick, setTick] = useState(0);
  const on = useCompanyUiSwitch("inbox-flow:on");
  useEffect(() => {
    if (!supabase || !on) return;
    let live = true;
    // The e-mails linked to this quote, and those the inbox suggested for it (a person links them with one click).
    void loadLinkedEmails({ quoteId }).then((found) => { if (live) setEmails((found ?? []).filter((e) => PO_KINDS.has(e.kind)).slice(0, 5)); });
    return () => { live = false; };
  }, [quoteId, on, tick]);
  useEmailLinksChanged(() => setTick((t) => t + 1));
  if (!on) return null;
  return (
    <div data-testid="quote-po-review" className="space-y-3 rounded-lg border p-4 text-sm">
      <p className="font-semibold text-slate-950">Customer PO review <span className="font-normal text-slate-600">(read only: you decide)</span></p>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
        <div>
          <p className="text-xs font-semibold uppercase text-slate-600">Our quote {quoteRef}{customerPo ? ` · PO ${customerPo}` : ""}</p>
          <ul className="mt-1 space-y-1">
            {lines.map((l, i) => <li key={i} className="flex justify-between gap-2"><span className="min-w-0 truncate">{l.description}</span><span className="shrink-0 tabular-nums">{l.quantity} × {gbp(l.unitPrice)} = {gbp(l.quantity * l.unitPrice)}</span></li>)}
            {!lines.length ? <li className="text-slate-500">No lines loaded.</li> : null}
          </ul>
        </div>
        <div className="space-y-2">
          {!emails.length ? <p className="text-slate-600">No customer e-mail is linked to this quote yet. Link the customer&rsquo;s PO e-mail below to see it beside the quote.</p> : null}
          <LinkEmailPicker target={{ kind: "quote", id: quoteId, ref: quoteRef }} kinds={CUSTOMER_KINDS} />
          {emails.map((e) => {
            const found = [...new Set(extractPoNumbers({ fromAddress: e.fromAddress, subject: e.subject, bodyText: e.bodyText }).map((p) => p.value))];
            const ref = poReference(customerPo, found);
            return (
              <div key={e.id} className="space-y-1">
                <p className="text-xs font-semibold uppercase text-slate-600">Customer&rsquo;s e-mail · {fmtDate(e.receivedAt)}</p>
                <p>{e.subject || "(no subject)"} <span className="text-slate-500">· {e.fromName || e.fromAddress}</span></p>
                <p><Badge variant={ref.state === "match" ? "secondary" : "outline"}>{ref.state === "match" ? "PO number matches" : ref.state === "differs" ? "PO number differs" : ref.state === "quote_blank" ? "Quote has no PO" : "No PO number found"}</Badge> <span className="text-slate-700">{ref.text}</span></p>
                <EmailAttachments emailId={e.id} />
              </div>
            );
          })}
        </div>
      </div>
      <p className="text-xs text-slate-600">Tolra doesn&rsquo;t read quantities or prices from the customer&rsquo;s PO, so none are shown for it. Open the PO above and compare each line with the quote by eye. If they differ, revise the quote or ask the customer; nothing is accepted for you.</p>
    </div>
  );
}
