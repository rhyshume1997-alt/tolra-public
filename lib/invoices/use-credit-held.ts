"use client";

/**
 * BOUNDARY (module 4, Invoices): the customer credit held across all customers, for the notice above the list.
 * Inputs: the company, a text that changes whenever the credit may have (the list was read again, a payment was recorded,
 * confirmed or reversed), and how to read it. Outputs: the figure, "unavailable", or nothing held until the first answer (`creditWaiting`); and Retry.
 * Must not change: the figure is the database's own answer, never worked out here. It is asked for beside the list, not after it, and not again
 * for a change that can't move it (a row marked as sent). Only the newest answer counts, and one company's figure is never shown for another.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { InvoiceCreditHeldState } from "@/lib/invoice-credit";

const NOTHING_YET: InvoiceCreditHeldState = { status: "loaded", total: 0, customers: 0 };

export function useCreditHeld(company: string | null, changes: string, read: () => Promise<InvoiceCreditHeldState> | null): { creditHeld: InvoiceCreditHeldState; creditWaiting: boolean; retryCredit: () => void } {
  const [answer, setAnswer] = useState<{ company: string | null; held: InvoiceCreditHeldState } | null>(null);
  const [tries, setTries] = useState(0);
  /** Nothing can be read (no database is set up), so nothing is waited for. */
  const [unread, setUnread] = useState(false);
  const latestRead = useRef(read);
  useEffect(() => { latestRead.current = read; });
  useEffect(() => {
    let cancelled = false;
    const reading = latestRead.current();
    setUnread(!reading);
    void reading?.then((held) => { if (!cancelled) setAnswer({ company, held }); });
    return () => { cancelled = true; };
  }, [company, changes, tries]);
  const retryCredit = useCallback(() => setTries((count) => count + 1), []);
  const answered = answer?.company === company ? answer : null;
  return { creditHeld: answered?.held ?? NOTHING_YET, creditWaiting: !answered && !unread, retryCredit };
}
