"use client";

/**
 * BOUNDARY (Module 3 — Quotes; Track D, plan PR 7): "Looks like an acceptance / PO 12345: Accept QUO-0012?" on a sent quote.
 * Inputs: the quote's id and status, and `onAccept(po)`, which the quotes page wires to its own Mark accepted (askToAccept): that opens
 * today's Confirm Accepted box with the PO filled in. Output: the banner (a YES with "Accept QUO-0012…", or a neutral UNSURE one with
 * only "Open email" and no PO, such as "Newer email from the customer – check it before accepting" with the earlier yes underneath),
 * a note when an e-mail linked to this quote names another quote instead (so it isn't offered), or nothing.
 * Shows only when the company switch `inbox-flow:on` is on (off by default), for admin and office, on a SENT quote, and when an e-mail
 * from the customer reads as a yes or looks like one (lib/acceptance-match: the customer's newest e-mail decides). Reads only
 * (lib/acceptance-load).
 * Must not change: this component never accepts, writes a PO or calls the database to change anything. The click only opens the box;
 * the person checks it and clicks Confirm Accepted, which runs accept_quote exactly as before.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { Mail } from "lucide-react";

import { Button } from "@/components/ui/button";
import { fmtDate } from "@/lib/dates";
import { type QuoteAcceptanceFound, loadQuoteAcceptance } from "@/lib/acceptance-load";
import { type AcceptanceSuggestion, type EarlierSuggestion, type LinkedElsewhere, acceptanceHeadline } from "@/lib/acceptance-match";
import { useEmailLinksChanged } from "@/lib/email/unlink-inbound-email";
import { INBOX_FLOW_SWITCH } from "@/lib/inbox-flow-switch";
import { supabase } from "@/lib/supabase";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

export function QuoteAcceptanceSuggestion({ quoteId, status, onAccept, disabled }: { quoteId: string | null | undefined; status: string; onAccept: (po: string | null) => void; disabled?: boolean }) {
  const on = useCompanyUiSwitch(INBOX_FLOW_SWITCH);
  const { activeRole } = useUser();
  const allowed = on && (activeRole === "admin" || activeRole === "office") && status === "sent";
  const [found, setFound] = useState<QuoteAcceptanceFound>({ quoteRef: "", suggestions: [], linkedElsewhere: [] });

  const [tick, setTick] = useState(0);
  useEmailLinksChanged(() => setTick((t) => t + 1)); // an e-mail linked or unlinked below may be the acceptance offered here

  useEffect(() => {
    setFound({ quoteRef: "", suggestions: [], linkedElsewhere: [] });
    if (!allowed || !quoteId || !supabase) return;
    let live = true;
    void loadQuoteAcceptance(supabase, quoteId).then((next) => { if (live) setFound(next); });
    return () => { live = false; };
  }, [allowed, quoteId, tick]);

  const { quoteRef, suggestions, linkedElsewhere, unchecked } = found;
  if (!allowed || (!suggestions.length && !linkedElsewhere.length)) return null;
  return (
    <>
      {suggestions.length ? <QuoteAcceptanceView suggestion={suggestions[0]} unchecked={unchecked} onAccept={onAccept} disabled={disabled} /> : null}
      {linkedElsewhere.length ? <QuoteLinkedElsewhereNote linked={linkedElsewhere[0]} quoteRef={quoteRef || "this quote"} /> : null}
    </>
  );
}

/**
 * An e-mail a person linked to this quote names another quote (QUO-0011), so it isn't offered as this quote's acceptance: say why
 * rather than stay silent (a customer's PO sometimes cites an older quote that was re-issued under a new number).
 */
export function QuoteLinkedElsewhereNote({ linked, quoteRef }: { linked: LinkedElsewhere; quoteRef: string }) {
  return (
    <p data-testid="quote-linked-elsewhere" className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
      The email linked to this quote{linked.receivedAt ? ` (${fmtDate(linked.receivedAt)})` : ""} names {linked.names.join(", ")}, not {quoteRef}, so it isn&rsquo;t offered as an acceptance here. If it is for {quoteRef}, accept it by hand.{" "}
      <Link className="font-semibold underline" href={`/rfq?email=${encodeURIComponent(linked.emailId)}`}>View email</Link>
    </p>
  );
}

const TIE_TEXT: Record<AcceptanceSuggestion["tie"], string> = {
  named: "names this quote",
  quoted: "quotes our email about this quote",
  thread: "on this quote's RFQ thread",
  linked: "linked to this quote",
  po: "names this quote's PO",
};

/** "Earlier (3 Dec 2026): go ahead, PO 45821", with a link to that e-mail. */
function EarlierLine({ earlier }: { earlier: EarlierSuggestion }) {
  const said = earlier.outcome === "yes" ? `go ahead${earlier.po ? `, PO ${earlier.po}` : ", no PO"}` : "looked like a go-ahead, but unclear";
  return (
    <p data-testid="quote-acceptance-earlier" className="text-xs text-slate-700">
      Earlier{earlier.receivedAt ? ` (${fmtDate(earlier.receivedAt)})` : ""}: {said}.{" "}
      <Link className="font-semibold underline" href={`/rfq?email=${encodeURIComponent(earlier.emailId)}`}>View earlier email</Link>
    </p>
  );
}

/** The banner itself (no state): exported so it can be rendered in unit tests. */
/** Some of the customer's e-mails about the quote couldn't be read (the main read, or the one by PO): a newer one may have been missed. */
function UncheckedNote() {
  return <p data-testid="quote-acceptance-unchecked" className="text-xs font-medium text-amber-800">Couldn&rsquo;t check all of the customer&rsquo;s emails about this quote: open the email and the inbox before accepting.</p>;
}

export function QuoteAcceptanceView({ suggestion, unchecked = false, onAccept, disabled }: { suggestion: AcceptanceSuggestion; unchecked?: boolean; onAccept: (po: string | null) => void; disabled?: boolean }) {
  if (suggestion.outcome === "unsure") {
    // Mixed or unclear: nothing filled in, no Accept button. The person reads the email and, if it is a yes, accepts by hand as today.
    return (
      <div data-testid="quote-acceptance-unsure" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
        <p className="font-semibold">{acceptanceHeadline(suggestion)}</p>
        <p className="text-xs text-slate-600">
          Customer email{suggestion.receivedAt ? ` of ${fmtDate(suggestion.receivedAt)}` : ""}, {TIE_TEXT[suggestion.tie]}: <span className="italic">&ldquo;{suggestion.snippet}&rdquo;</span>
        </p>
        {suggestion.earlier ? <EarlierLine earlier={suggestion.earlier} /> : null}
        {unchecked ? <UncheckedNote /> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Link className="inline-flex items-center gap-1 text-xs font-semibold underline" href={`/rfq?email=${encodeURIComponent(suggestion.emailId)}`}><Mail className="size-3.5" /> Open email</Link>
        </div>
        <p className="text-xs text-slate-600">Nothing is filled in from this email. If it is a go-ahead, accept the quote by hand.</p>
      </div>
    );
  }
  return (
    <div data-testid="quote-acceptance-suggestion" className="space-y-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-950">
      <p className="font-semibold">{acceptanceHeadline(suggestion)}</p>
      <p className="text-xs text-slate-600">
        Customer email{suggestion.receivedAt ? ` of ${fmtDate(suggestion.receivedAt)}` : ""}, {TIE_TEXT[suggestion.tie]}.
      </p>
      {/* The customer's whole new text and the subject, so whatever the matcher misses, the person reads it before clicking Accept. */}
      <div data-testid="quote-acceptance-wrote" className="space-y-1 rounded border border-green-200 bg-white px-2 py-1.5 text-xs text-slate-800">
        {suggestion.subject ? <p><span className="font-semibold">Subject:</span> {suggestion.subject}</p> : null}
        <p className="font-semibold">Customer wrote:</p>
        <p className="whitespace-pre-line italic">{suggestion.wrote ?? suggestion.snippet}</p>
      </div>
      {unchecked ? <UncheckedNote /> : null}
      {suggestion.poDiffers ? <p className="text-xs font-medium text-amber-800">The quote already has a different customer PO: check which is right in the box.</p> : null}
      {suggestion.po ? null : <p className="text-xs text-slate-600">{suggestion.quoteHasPo ? "No PO number in the email: the quote keeps the PO it already holds." : "No PO number in the email: the order gets a provisional number until the PO arrives."}</p>}
      {suggestion.earlier ? <EarlierLine earlier={suggestion.earlier} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" className="bg-green-600 text-white hover:bg-green-700" disabled={disabled} onClick={() => onAccept(suggestion.po)}>
          Accept {suggestion.quoteRef}…
        </Button>
        <Link className="inline-flex items-center gap-1 text-xs font-semibold underline" href={`/rfq?email=${encodeURIComponent(suggestion.emailId)}`}><Mail className="size-3.5" /> View email</Link>
      </div>
      <p className="text-xs text-slate-600">Nothing is accepted until you check the details and click Confirm Accepted.</p>
    </div>
  );
}
