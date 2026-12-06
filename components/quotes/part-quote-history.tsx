"use client";

/**
 * BOUNDARY (Module 3 — Quotes): Compact inline lookup banner under a Quote Builder line item showing previous quotes
 * matching that line's part number or drawing number, with a 1-click "Use price" button.
 *
 * Inputs: part, drawing, optional excludeQuoteId (when editing an existing draft), onUsePrice(unitPrice).
 * Outputs: renders null when inputs are blank/short or no history matches; inline summary + expandable list when matches
 * exist; muted Retry line on read failure. Never writes to the database or submits the parent form.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { fmtDate } from "@/lib/dates";
import { gbp } from "@/lib/money";
import { loadPartQuoteHistory, MIN_PART_HISTORY_CHARS, type PartQuoteHistoryResult } from "@/lib/part-quote-history";
import type { QuoteStatus } from "@/lib/quote-status";
import { supabase } from "@/lib/supabase";

const STATUS_LABEL: Record<QuoteStatus, string> = {
  draft: "Draft",
  sent: "Sent",
  accepted: "Accepted",
  rejected: "Rejected",
  expired: "Expired",
  superseded: "Superseded",
};

type LoadState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; data: PartQuoteHistoryResult };

const DEBOUNCE_MS = 350;

export function PartQuoteHistory({
  part,
  drawing,
  excludeQuoteId,
  onUsePrice,
}: {
  part: string;
  drawing: string;
  excludeQuoteId?: string;
  onUsePrice: (unitPrice: number) => void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "idle" });
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ticketRef = useRef(0);

  const trimmedPart = part.trim();
  const trimmedDrawing = drawing.trim();
  const active = Boolean(supabase) && (trimmedPart.length >= MIN_PART_HISTORY_CHARS || trimmedDrawing.length >= MIN_PART_HISTORY_CHARS);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!active || !supabase) {
      ticketRef.current += 1;
      setState({ kind: "idle" });
      setExpanded(false);
      return;
    }
    const client = supabase;
    const ticket = ++ticketRef.current;
    const timer = setTimeout(() => {
      setState({ kind: "loading" });
      void loadPartQuoteHistory(client, { part: trimmedPart, drawing: trimmedDrawing, excludeQuoteId })
        .then((data) => {
          if (ticketRef.current === ticket) setState({ kind: "ready", data });
        })
        .catch(() => {
          if (ticketRef.current === ticket) setState({ kind: "error" });
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [active, trimmedPart, trimmedDrawing, excludeQuoteId, attempt]);

  if (!active || state.kind === "idle" || state.kind === "loading") return null;

  if (state.kind === "error") {
    return (
      <div className="col-span-2 flex flex-wrap items-center gap-2 text-xs text-slate-500 md:col-span-6" data-testid="part-history-error">
        <span>Couldn&apos;t check previous quotes for this part.</span>
        <button type="button" onClick={retry} className="font-semibold text-ink underline">Retry</button>
      </div>
    );
  }

  const { matches, totalMatches } = state.data;
  if (!matches.length) return null;

  const latest = matches[0];
  const visible = expanded ? matches : [latest];

  return (
    <div className="col-span-2 rounded-md border border-slate-200 bg-slate-50/80 px-3 py-2 text-xs text-slate-700 md:col-span-6" data-testid="part-history">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-slate-800">
          Previously quoted ({totalMatches} {totalMatches === 1 ? "match" : "matches"})
        </span>
        {matches.length > 1 ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="font-medium text-brand-accent hover:underline"
          >
            {expanded ? "Show latest only" : `Show ${matches.length} recent`}
          </button>
        ) : null}
      </div>
      <div className="mt-1.5 space-y-1">
        {visible.map((m) => (
          <div key={m.lineId} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 truncate">
              <strong className="font-semibold text-ink">{gbp(m.unitPrice)}</strong>
              {" "}each (qty {m.quantity}) · {m.quoteRef || "Quote"} · {m.customer || "No customer"} · {STATUS_LABEL[m.status]}
              {m.quotedAt ? ` · ${fmtDate(m.quotedAt)}` : ""}
            </span>
            <button
              type="button"
              onClick={() => onUsePrice(m.unitPrice)}
              className="shrink-0 rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-ink hover:bg-slate-100"
            >
              Use {gbp(m.unitPrice)}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
