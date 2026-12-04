"use client";

/**
 * BOUNDARY (Module 5 — Suppliers): read-only Delivery Performance (OTD) scorecard rendered inside the Edit Supplier dialog.
 * Inputs: saved supplierId and supplierName.
 * Outputs: shows live OTD %, late count / average days late, and open / overdue PO count from public.purchase_orders,
 * with an inline Retry banner on read failure. Renders nothing for unsaved ("Add supplier") drafts.
 * Must not change: strictly read-only; never shows a fake 100% when 0 deliveries have expected dates; fails closed on DB error.
 */
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";
import { supabase } from "@/lib/supabase";
import {
  type ScorecardReadClient,
  type SupplierScorecard,
  loadSupplierScorecard,
} from "@/lib/supplier-scorecard";

type Props = {
  supplierId?: string;
  supplierName: string;
};

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; card: SupplierScorecard }
  | { status: "error"; message: string };

export function SupplierScorecardSection({ supplierId, supplierName }: Props) {
  const enabled = Boolean(supplierId && supplierName.trim() && supabase);
  const [state, setState] = useState<State>(enabled ? { status: "loading" } : { status: "idle" });
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!supplierId || !supplierName.trim() || !supabase) {
      setState({ status: "idle" });
      return;
    }
    let active = true;
    setState({ status: "loading" });
    loadSupplierScorecard(supabase as unknown as ScorecardReadClient, supplierName)
      .then((card) => {
        if (active) setState({ status: "ready", card });
      })
      .catch((err) => {
        if (active) setState({ status: "error", message: friendlyError(err, "Couldn't load delivery history.") });
      });
    return () => {
      active = false;
    };
  }, [supplierId, supplierName, attempt]);

  if (state.status === "idle") return null;

  if (state.status === "loading") {
    return (
      <p className="text-xs text-slate-500" role="status" data-testid="supplier-scorecard-loading">
        Loading delivery performance…
      </p>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900" role="alert" data-testid="supplier-scorecard-error">
        <span>{state.message}</span>
        <Button type="button" variant="outline" size="sm" onClick={retry}>Retry</Button>
      </div>
    );
  }

  const { card } = state;

  return (
    <section aria-label="Delivery performance" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs" data-testid="supplier-scorecard">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold text-slate-900">Delivery performance (PO history)</h3>
        <span className="text-slate-500">{card.totalOrders} issued {card.totalOrders === 1 ? "order" : "orders"}</span>
      </div>
      {card.totalOrders === 0 ? (
        <p className="text-slate-600">No issued purchase orders recorded for this supplier yet.</p>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded border border-slate-200 bg-white p-2">
            <div className="text-[11px] text-slate-500">On-time delivery</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-950">
              {card.onTimeRatePct === null ? "—" : `${card.onTimeRatePct}%`}
            </div>
            <div className="text-[11px] text-slate-500">
              {card.measuredCount > 0 ? `${card.onTimeCount} of ${card.measuredCount} on time` : "No expected dates"}
            </div>
          </div>
          <div className="rounded border border-slate-200 bg-white p-2">
            <div className="text-[11px] text-slate-500">Late deliveries</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-950">{card.lateCount}</div>
            <div className="text-[11px] text-slate-500">
              {card.avgDaysLate !== null ? `Avg ${card.avgDaysLate}d late` : "None recorded"}
            </div>
          </div>
          <div className="rounded border border-slate-200 bg-white p-2">
            <div className="text-[11px] text-slate-500">Open POs</div>
            <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-950">{card.openCount}</div>
            <div className={card.openOverdueCount > 0 ? "text-[11px] font-medium text-red-700" : "text-[11px] text-slate-500"}>
              {card.openOverdueCount > 0 ? `${card.openOverdueCount} overdue` : "None overdue"}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
