"use client";

/**
 * BOUNDARY (Module 5 — Customers): read-only commercial history hub mounted inside the Edit Customer dialog.
 * Inputs: saved customerId and customerName.
 * Outputs: displays Quotes & Win Rate %, Active Jobs, Open Sales Orders, and (admin only) Invoiced ex VAT / Balance owed.
 * Must not change: strictly read-only; never reads `invoices` for non-admin roles; fails closed with Retry on DB error.
 */
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  type CustomerHistoryClient,
  type CustomerHistorySummary,
  loadCustomerHistory,
} from "@/lib/customer-history";
import { friendlyError } from "@/lib/friendly-error";
import { gbp } from "@/lib/money";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

type Props = {
  customerId?: string;
  customerName: string;
};

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; summary: CustomerHistorySummary }
  | { status: "error"; message: string };

export function CustomerHistorySection({ customerId, customerName }: Props) {
  const { activeRole } = useUser();
  const includeMoney = activeRole === "admin";
  const enabled = Boolean(customerId && customerName.trim() && supabase);
  const [state, setState] = useState<State>(enabled ? { status: "loading" } : { status: "idle" });
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!customerId || !customerName.trim() || !supabase) {
      setState({ status: "idle" });
      return;
    }
    let active = true;
    setState({ status: "loading" });
    loadCustomerHistory(supabase as unknown as CustomerHistoryClient, customerName, { includeMoney })
      .then((summary) => {
        if (active) setState({ status: "ready", summary });
      })
      .catch((err) => {
        if (active) setState({ status: "error", message: friendlyError(err, "Couldn't load customer history.") });
      });
    return () => {
      active = false;
    };
  }, [customerId, customerName, includeMoney, attempt]);

  if (state.status === "idle") return null;

  if (state.status === "loading") {
    return (
      <p className="text-xs text-slate-500" role="status" data-testid="customer-history-loading">
        Loading commercial history…
      </p>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900" role="alert" data-testid="customer-history-error">
        <span>{state.message}</span>
        <Button type="button" variant="outline" size="sm" onClick={retry}>Retry</Button>
      </div>
    );
  }

  const { summary } = state;
  const hasAny =
    summary.quotesTotal > 0 ||
    summary.jobsTotal > 0 ||
    summary.salesOrdersTotal > 0 ||
    (summary.invoicedExVat !== null && summary.invoicedExVat > 0);

  return (
    <section aria-label="Commercial history" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs" data-testid="customer-history">
      <h3 className="font-semibold text-slate-900">Commercial history</h3>
      {!hasAny ? (
        <p className="text-slate-600">No quotes, orders, or jobs recorded for this customer yet.</p>
      ) : (
        <div className={`grid gap-2 ${summary.invoicedExVat !== null ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"}`}>
          <div className="rounded border border-slate-200 bg-white p-2">
            <div className="text-[11px] text-slate-500">Quotes</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-950">{summary.quotesTotal}</div>
            <div className="text-[11px] text-slate-500">
              {summary.winRatePct !== null ? `${summary.winRatePct}% won (${summary.quotesWon}/${summary.quotesDecided})` : `${summary.quotesOpen} open`}
            </div>
          </div>
          <div className="rounded border border-slate-200 bg-white p-2">
            <div className="text-[11px] text-slate-500">Active jobs</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-950">{summary.jobsActive}</div>
            <div className="text-[11px] text-slate-500">{summary.jobsTotal} total</div>
          </div>
          <div className="rounded border border-slate-200 bg-white p-2">
            <div className="text-[11px] text-slate-500">Open orders</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-950">{summary.salesOrdersOpen}</div>
            <div className="text-[11px] text-slate-500">{summary.salesOrdersTotal} total</div>
          </div>
          {summary.invoicedExVat !== null ? (
            <div className="rounded border border-slate-200 bg-white p-2">
              <div className="text-[11px] text-slate-500">Invoiced (ex VAT)</div>
              <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-950">{gbp(summary.invoicedExVat, 0)}</div>
              <div className={summary.balanceOwed && summary.balanceOwed > 0 ? "text-[11px] font-medium text-amber-800" : "text-[11px] text-slate-500"}>
                {summary.balanceOwed && summary.balanceOwed > 0 ? `${gbp(summary.balanceOwed, 2)} owed` : "£0 owed"}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
