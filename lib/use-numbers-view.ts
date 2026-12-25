"use client";

/**
 * BOUNDARY (Numbers): the page's state and its read-only queries.
 * Inputs: the signed-in person (company, active role), the months they choose.
 * Outputs: the figures (lib/numbers-figures.ts) with `updating` (they are the last figures seen, the fresh read is on its way), the
 * months and their setter, `retry`.
 * Must not change: only an admin's session reads anything, kept or fresh; anyone else is sent to the dashboard. Every open, month change
 * and Retry reads the database again; the read of an open may have begun at the tap or the refresh that opens the page
 * (lib/numbers-early-read.ts), and is used for that open only. Kept figures (lib/numbers-cache.ts) only stand in until that answer is
 * in, whatever it is: a list that then failed is a dash with Retry, never the kept figure. After Retry nothing kept is shown. An answer for other months, another
 * company or person, or a page that has been left is neither shown nor kept.
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { takePageRead } from "@/lib/confirmed-reads";
import { useKeptView, viewOwner } from "@/lib/kept-view";
import { readKeptNumbers, writeKeptNumbers } from "@/lib/numbers-cache";
import { type NumbersAsk, NUMBERS_PATH, numbersQuestion, USUAL_MONTHS } from "@/lib/numbers-early-read";
import { allRead, numbersPeriods, numbersView, type NumbersRows } from "@/lib/numbers-figures";
import { loadNumbers } from "@/lib/numbers-read";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

export const MONTH_CHOICES = [3, 6, 12] as const;
export const SHOWN_CUSTOMERS = 8;

export function useNumbersView() {
  const router = useRouter();
  const { activeRole, loading: userLoading, profile, user } = useUser();
  const admin = !userLoading && activeRole === "admin";
  const orgId = profile?.organization_id ?? null;
  const userId = user?.id ?? null;
  const [months, chooseMonths] = useKeptView<number>(viewOwner(profile), "numbers", "months", USUAL_MONTHS);
  /** The read begun before the page was there, for the person, company and months it opened with. */
  const [early] = useState(() => {
    const asked = admin ? takePageRead<NumbersAsk>(NUMBERS_PATH, viewOwner(profile), numbersQuestion(months)) : null;
    return asked && { asked, orgId, userId, months };
  });
  /** The same until anything else is asked for: other months, another person or company, or Retry. */
  const waiting = useRef(early);
  /** The last answer on this visit, and what it answers. */
  const [answer, setAnswer] = useState<{ orgId: string | null; userId: string | null; months: number; rows: NumbersRows } | null>(() => {
    const rows = early?.asked.inHand();
    return early && rows ? { orgId, userId, months, rows } : null;
  });
  const [attempt, setAttempt] = useState(0);
  const [retried, setRetried] = useState(false);
  const setMonths = useCallback((next: number) => { setRetried(false); chooseMonths(next); }, [chooseMonths]);
  const retry = useCallback(() => { waiting.current = null; setAnswer(null); setRetried(true); setAttempt((n) => n + 1); }, []);

  // The middleware already turns a real non-admin away; this covers an admin working in another role's view.
  useEffect(() => {
    if (!userLoading && activeRole !== "admin") router.replace("/dashboard");
  }, [userLoading, activeRole, router]);

  useEffect(() => {
    if (!admin) return;
    let current = true;
    const begun = waiting.current;
    const mine = begun && begun.orgId === orgId && begun.userId === userId && begun.months === months ? begun.asked : null;
    if (!mine) waiting.current = null;
    // A list the early read could not bring is asked for once more here, before the page says so.
    const reading = mine ? mine.answer.then((rows) => (!current || allRead(rows) ? rows : loadNumbers(supabase, months))) : loadNumbers(supabase, months);
    void reading.then((rows) => {
      if (!current) return;
      // Shown from the first frame already: nothing to draw again.
      setAnswer((shown) => (shown?.rows === rows ? shown : { orgId, userId, months, rows }));
      writeKeptNumbers(orgId, userId, months, rows);
    });
    return () => { current = false; };
  }, [admin, orgId, userId, months, attempt]);

  const kept = useMemo(() => (admin && !retried ? readKeptNumbers(orgId, userId, months, MONTH_CHOICES) : null), [admin, retried, orgId, userId, months]);
  const fresh = admin && answer?.orgId === orgId && answer.userId === userId && answer.months === months ? answer.rows : null;
  const data = fresh ?? kept;
  const updating = !fresh && kept !== null;

  const periods = useMemo(() => numbersPeriods(data, months), [data, months]);
  const view = useMemo(() => (data ? numbersView(data, periods) : null), [data, periods]);
  const customers = view?.customers;
  const customerRows = customers
    ? [
        ...customers.rows.slice(0, SHOWN_CUSTOMERS).map((row) => ({ key: row.customer, label: `${row.customer} · ${row.share}%`, value: row.value })),
        ...(customers.rows.length > SHOWN_CUSTOMERS
          ? [{ key: "others", label: `${customers.rows.length - SHOWN_CUSTOMERS} other customers`, value: customers.rows.slice(SHOWN_CUSTOMERS).reduce((sum, row) => sum + row.value, 0) }]
          : []),
      ]
    : [];
  const anyCash = view?.cash.some((m) => m.invoiced !== null || m.received !== null);
  const span = `Last ${months} months, ${periods[0].label} to ${periods[periods.length - 1].label}`;

  return { admin, months, setMonths, retry, view, updating, customers, customerRows, anyCash, span };
}

export type NumbersScreen = ReturnType<typeof useNumbersView>;
