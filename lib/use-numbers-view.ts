"use client";

/**
 * BOUNDARY (Numbers): the page's state and its read-only queries.
 * Inputs: the signed-in person (company, active role), the months they choose.
 * Outputs: the figures (lib/numbers-figures.ts) with `updating` (they are the last figures seen, the fresh read is on its way), the
 * months and their setter, `retry`.
 * Must not change: only an admin's session reads anything, kept or fresh; anyone else is sent to the dashboard. Every open, month change
 * and Retry reads the database again. Kept figures (lib/numbers-cache.ts) only stand in until that answer is in, whatever it is: a list
 * that then failed is a dash with Retry, never the kept figure. After Retry nothing kept is shown. An answer for other months, another
 * company or person, or a page that has been left is neither shown nor kept.
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchAll } from "@/lib/fetch-all";
import { useKeptView, viewOwner } from "@/lib/kept-view";
import { londonMonthsEnding, windowOf, type NumberCredit, type NumberInvoice, type NumberMachine, type NumberPayment, type NumberRun } from "@/lib/numbers";
import { readKeptNumbers, writeKeptNumbers } from "@/lib/numbers-cache";
import { numbersPeriods, numbersView, type NumbersRead, type NumbersRows } from "@/lib/numbers-figures";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

export const MONTH_CHOICES = [3, 6, 12] as const;
export const SHOWN_CUSTOMERS = 8;

const iso = (ms: string) => ms.replace(".000Z", "Z");

/** One list, every row of it (page by page); a failed or cut-short read is a failure, never a smaller list. */
async function readAll<T extends Record<string, unknown>>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<NumbersRead<T>> {
  try {
    const { rows, truncated } = await fetchAll<T>(page);
    return truncated ? { failed: true } : { rows };
  } catch {
    return { failed: true };
  }
}

async function loadNumbers(months: number): Promise<NumbersRows> {
  const db = supabase;
  const now = new Date();
  if (!db) {
    const failed = { failed: true } as const;
    return { now, invoices: failed, credits: failed, payments: failed, machines: failed, runs: failed };
  }
  const w = windowOf(londonMonthsEnding(now, months));
  const startAt = iso(w.startAt);
  const endAt = iso(w.endAt);
  const [invoices, credits, payments, machines, runs] = await Promise.all([
    // An invoice counts on its invoice date, else the day it was made (London): the window is applied to whichever it has.
    readAll<NumberInvoice & Record<string, unknown>>((from, to) => db.from("invoices").select("id, customer, status, subtotal, vat, carriage, total, invoice_date, created_at")
      .or(`invoice_date.gte.${w.start},and(invoice_date.is.null,created_at.gte.${startAt})`)
      .or(`invoice_date.lt.${w.end},and(invoice_date.is.null,created_at.lt.${endAt})`)
      .order("created_at", { ascending: false }).order("id").range(from, to)),
    readAll<NumberCredit & Record<string, unknown>>((from, to) => db.from("credit_notes").select("id, customer, status, vat, total, credit_date").eq("status", "issued").gte("credit_date", w.start).lt("credit_date", w.end).order("id").range(from, to)),
    readAll<NumberPayment & Record<string, unknown>>((from, to) => db.from("invoice_payments").select("id, amount, paid_on").gte("paid_on", w.start).lt("paid_on", w.end).order("id").range(from, to)),
    readAll<NumberMachine & Record<string, unknown>>((from, to) => db.from("machines").select("id, name").order("id").range(from, to)),
    // Runs that touch the window: started before it ends, and either still going or ended after it starts.
    readAll<NumberRun & Record<string, unknown>>((from, to) => db.from("machine_runs").select("id, machine_id, started_at, ended_at")
      .lt("started_at", endAt).or(`ended_at.is.null,ended_at.gt.${startAt}`).order("id").range(from, to)),
  ]);
  return { now, invoices, credits, payments, machines, runs };
}

export function useNumbersView() {
  const router = useRouter();
  const { activeRole, loading: userLoading, profile, user } = useUser();
  const admin = !userLoading && activeRole === "admin";
  const orgId = profile?.organization_id ?? null;
  const userId = user?.id ?? null;
  const [months, chooseMonths] = useKeptView<number>(viewOwner(profile), "numbers", "months", 6);
  /** The last answer on this visit, and what it answers. */
  const [answer, setAnswer] = useState<{ orgId: string | null; userId: string | null; months: number; rows: NumbersRows } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [retried, setRetried] = useState(false);
  const setMonths = useCallback((next: number) => { setRetried(false); chooseMonths(next); }, [chooseMonths]);
  const retry = useCallback(() => { setAnswer(null); setRetried(true); setAttempt((n) => n + 1); }, []);

  // The middleware already turns a real non-admin away; this covers an admin working in another role's view.
  useEffect(() => {
    if (!userLoading && activeRole !== "admin") router.replace("/dashboard");
  }, [userLoading, activeRole, router]);

  useEffect(() => {
    if (!admin) return;
    let current = true;
    void loadNumbers(months).then((rows) => {
      if (!current) return;
      setAnswer({ orgId, userId, months, rows });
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
