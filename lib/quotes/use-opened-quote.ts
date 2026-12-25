/**
 * BOUNDARY (module 3, Quotes): what is read when a quote is opened: its lines, and the company and customer details it was issued with.
 * Inputs: the opened quote (null when none is), and the page's own read of a quote's lines. Outputs: the lines, the issued details, what
 * couldn't be read, and `readId`, the quote whose lines have been read, for the panels that make reads of their own to wait for.
 * A read begun as View was pressed is taken over (lib/quotes/quote-press.ts); the rest is asked for here.
 * Must not change:
 * - the two reads run side by side and arrive together, so no total is worked out without the details the quote was issued with;
 * - `issued` stays null when they couldn't be read (issuedError says so); today's company details never stand in for them;
 * - an answer for a quote that is no longer the opened one is dropped. `readId` stays while the same quote is read again after a change.
 */
import { useEffect, useRef, useState } from "react";

import { friendlyError } from "@/lib/friendly-error";
import type { QuoteItem, QuoteRow } from "@/lib/quotes/quote-model";
import { pressedQuoteRead } from "@/lib/quotes/quote-press";
import { type QuoteSnapshots, readQuoteSnapshots } from "@/lib/quotes/quote-snapshots";
import { userMessage } from "@/lib/validation/schemas";

export function useOpenedQuote(quote: QuoteRow | null, readItems: (quote: QuoteRow) => Promise<QuoteItem[]>) {
  const [items, setItems] = useState<QuoteItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<QuoteSnapshots | null>(null);
  const [issuedError, setIssuedError] = useState<string | null>(null);
  const [readId, setReadId] = useState<string | null>(null);
  const read = useRef(readItems);
  useEffect(() => { read.current = readItems; });

  useEffect(() => {
    let cancelled = false;
    setItems([]);
    setError(null);
    setIssued(null);
    setIssuedError(null);
    if (quote) {
      setLoading(true);
      const issuedRead = pressedQuoteRead(quote.id, "issued", () => readQuoteSnapshots(quote.id)).catch((err) => { if (!cancelled) setIssuedError(userMessage(err)); return null; });
      Promise.all([pressedQuoteRead(quote.id, "lines", () => read.current(quote)), issuedRead])
        .then(([lines, details]) => { if (!cancelled) { setItems(lines); setIssued(details); } })
        .catch((err) => { if (!cancelled) setError(friendlyError(err, "Couldn't load the line items.")); })
        .finally(() => { if (!cancelled) { setLoading(false); setReadId(quote.id ?? null); } });
    } else {
      setReadId(null);
    }
    return () => { cancelled = true; };
  }, [quote]);

  return { items, setItems, loading, error, issued, issuedError, readId: quote?.id && readId === quote.id ? quote.id : null };
}
