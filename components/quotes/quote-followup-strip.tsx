"use client";

/**
 * BOUNDARY (Module 3 — Quotes): the "Follow up" strip on the Quotes. READ-ONLY and query-free: it classifies the quote rows
 * the page has already loaded (lib/quote-followup.ts) and never reads or writes anything itself.
 * Inputs: `rows` — the page's loaded quotes, or null while loading / after a failed load (then nothing is shown, never "0").
 *   `waiting` — which of them the customer has answered, or never got, isn't known yet: a dash stands for every figure and nothing opens.
 * Output: two clickable pills — "Awaiting reply > 7 days" and "Expiring within 7 days", each with its count and value — that open a
 * highlighted list of exactly those quotes, and a Dismiss (for this visit). Renders nothing when neither list has a quote (zero clutter),
 * for roles other than admin and office, or when "quotes" is hidden. Says when the page's list may be incomplete (fetchAll cap).
 * Must not change: no queries, no writes; the rules live in lib/quote-followup.ts.
 */
import { useMemo, useState } from "react";

import { fmtDate, toDateInput } from "@/lib/dates";
import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { fromPence, gbp } from "@/lib/money";
import { type FollowUp, type FollowUpItem, type FollowUpQuote, quoteFollowUp } from "@/lib/quote-followup";
import { useUser } from "@/lib/use-user";

type Pill = "stale" | "expiring";
export const FOLLOWUP_INCOMPLETE_TEXT = `May be incomplete: the quote list reached its ${MAX_LIST_ROWS.toLocaleString("en-GB")}-record read limit.`;
const money = (pence: number) => gbp(fromPence(pence));

export function QuoteFollowupStrip({ rows, totalRows, today, waiting = false }: { rows: readonly FollowUpQuote[] | null; totalRows?: number; today?: string; waiting?: boolean }) {
  const { activeRole, hiddenSections } = useUser();
  const allowed = (activeRole === "admin" || activeRole === "office") && !(hiddenSections ?? []).includes("quotes");
  const day = today ?? toDateInput(new Date());
  const result = useMemo(() => (allowed && rows ? quoteFollowUp(rows, day) : null), [allowed, rows, day]);
  const [dismissed, setDismissed] = useState(false);
  const [open, setOpen] = useState<Pill | null>(null);
  if (!allowed || !rows || !result || dismissed || (!result.staleSent.length && !result.expiringSoon.length)) return null;
  return <QuoteFollowupView result={result} waiting={waiting} truncated={(totalRows ?? rows.length) >= MAX_LIST_ROWS} open={waiting ? null : open} onToggle={(pill) => setOpen((current) => (current === pill ? null : pill))} onDismiss={() => setDismissed(true)} />;
}

/** The strip itself (no state of its own): exported so the rendering can be unit tested. */
export function QuoteFollowupView({ result, truncated, open, onToggle, onDismiss, waiting = false }: {
  result: FollowUp; waiting?: boolean; truncated: boolean; open: Pill | null; onToggle: (pill: Pill) => void; onDismiss: () => void;
}) {
  const pill = (key: Pill, label: string, count: number, pence: number) => count ? (
    <button type="button" data-testid={`followup-${key}`} aria-pressed={open === key} disabled={waiting} onClick={() => onToggle(key)}
      className={`rounded-full border px-3 py-1 text-xs font-medium ${open === key ? "border-amber-600 bg-amber-100 text-amber-950" : "border-amber-300 bg-white text-amber-900 hover:bg-amber-50"}`}>
      {label}: {waiting ? "\u2014" : `${count} · ${money(pence)}`}
    </button>
  ) : null;
  const items: FollowUpItem[] = open === "stale" ? result.staleSent : open === "expiring" ? result.expiringSoon : [];
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-sm" data-testid="quote-followup">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-amber-950">Follow up</span>
        {pill("stale", "Awaiting reply 7+ days", result.staleSent.length, result.staleValuePence)}
        {pill("expiring", "Expiring within 7 days", result.expiringSoon.length, result.expiringValuePence)}
        <span className="text-xs text-slate-600">{waiting ? "Checking which have had a reply\u2026" : `${result.totalCount} quote${result.totalCount === 1 ? "" : "s"} · ${money(result.totalValuePence)} to chase`}</span>
        <button type="button" className="ml-auto text-xs text-slate-600 underline" onClick={onDismiss}>Dismiss</button>
      </div>
      {truncated ? <p className="mt-1 text-xs font-semibold text-red-700">{FOLLOWUP_INCOMPLETE_TEXT}</p> : null}
      {items.length ? (
        <ul className="mt-2 space-y-0.5 text-xs" data-testid="followup-list">
          {items.map(({ quote, days }) => (
            <li key={quote.id ?? quote.ref} className="rounded bg-amber-100/70 px-2 py-0.5">
              <strong>{quote.ref}</strong> · {quote.customer || "-"} · {gbp(quote.value)} · {open === "stale" ? `sent ${days} days ago` : days === 0 ? `expires today (${fmtDate(quote.validUntil)})` : `expires in ${days} day${days === 1 ? "" : "s"} (${fmtDate(quote.validUntil)})`}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
