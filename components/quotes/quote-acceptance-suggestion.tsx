"use client";

/**
 * BOUNDARY (Module 3 — Quotes; Track D, plan PR 7): "Looks like an acceptance / PO 12345: Accept QUO-0012?" on a sent quote.
 * Inputs: the quote's id and status, and `onAccept(po)`, which the quotes page wires to its own Mark accepted (askToAccept): that opens
 * today's Confirm Accepted box with the PO filled in. Output: the banner, or nothing.
 * Shows only when the company switch `inbox-flow:on` is on (off by default), for admin and office, on a SENT quote, and when an e-mail
 * from the customer reads as a yes (lib/acceptance-match). Reads only (lib/acceptance-load).
 * Must not change: this component never accepts, writes a PO or calls the database to change anything. The click only opens the box;
 * the person checks it and clicks Confirm Accepted, which runs accept_quote exactly as before.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { Mail } from "lucide-react";

import { Button } from "@/components/ui/button";
import { fmtDate } from "@/lib/dates";
import { loadQuoteAcceptanceSuggestions } from "@/lib/acceptance-load";
import { type AcceptanceSuggestion, acceptanceHeadline } from "@/lib/acceptance-match";
import { INBOX_FLOW_SWITCH } from "@/lib/inbox-flow-switch";
import { supabase } from "@/lib/supabase";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

export function QuoteAcceptanceSuggestion({ quoteId, status, onAccept, disabled }: { quoteId: string | null | undefined; status: string; onAccept: (po: string | null) => void; disabled?: boolean }) {
  const on = useCompanyUiSwitch(INBOX_FLOW_SWITCH);
  const { activeRole } = useUser();
  const allowed = on && (activeRole === "admin" || activeRole === "office") && status === "sent";
  const [suggestions, setSuggestions] = useState<AcceptanceSuggestion[]>([]);

  useEffect(() => {
    setSuggestions([]);
    if (!allowed || !quoteId || !supabase) return;
    let live = true;
    void loadQuoteAcceptanceSuggestions(supabase, quoteId).then((found) => { if (live) setSuggestions(found); });
    return () => { live = false; };
  }, [allowed, quoteId]);

  if (!allowed || !suggestions.length) return null;
  return <QuoteAcceptanceView suggestion={suggestions[0]} more={suggestions.length - 1} onAccept={onAccept} disabled={disabled} />;
}

const TIE_TEXT: Record<AcceptanceSuggestion["tie"], string> = {
  named: "names this quote",
  thread: "on this quote's RFQ thread",
  linked: "linked to this quote",
};

/** The banner itself (no state): exported so it can be rendered in unit tests. */
export function QuoteAcceptanceView({ suggestion, more = 0, onAccept, disabled }: { suggestion: AcceptanceSuggestion; more?: number; onAccept: (po: string | null) => void; disabled?: boolean }) {
  return (
    <div data-testid="quote-acceptance-suggestion" className="space-y-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-950">
      <p className="font-semibold">{acceptanceHeadline(suggestion)}</p>
      <p className="text-xs text-slate-600">
        Customer email{suggestion.receivedAt ? ` of ${fmtDate(suggestion.receivedAt)}` : ""}, {TIE_TEXT[suggestion.tie]}: <span className="italic">&ldquo;{suggestion.snippet}&rdquo;</span>
      </p>
      {suggestion.poDiffers ? <p className="text-xs font-medium text-amber-800">The quote already has a different customer PO: check which is right in the box.</p> : null}
      {suggestion.po ? null : <p className="text-xs text-slate-600">No PO number in the email: the order gets a provisional number until the PO arrives.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" className="bg-green-600 text-white hover:bg-green-700" disabled={disabled} onClick={() => onAccept(suggestion.po)}>
          Accept {suggestion.quoteRef}…
        </Button>
        <Link className="inline-flex items-center gap-1 text-xs font-semibold underline" href={`/rfq?email=${encodeURIComponent(suggestion.emailId)}`}><Mail className="size-3.5" /> View email</Link>
        {more > 0 ? <span className="text-xs text-slate-600">{more} more email{more === 1 ? "" : "s"} may also be about this.</span> : null}
      </div>
      <p className="text-xs text-slate-600">Nothing is accepted until you check the details and click Confirm Accepted.</p>
    </div>
  );
}
