"use client";

/**
 * BOUNDARY (Module 3 — Sales Orders): read-only Order Lines section mounted inside the Sales Order View dialog.
 * Inputs: orderId, optional quoteId, and ex-VAT orderValue.
 * Outputs: renders a compact line-items table when stored (or matching quote) lines exist, an inline retryable error if loading fails,
 * or nothing when an order is a legacy/manual lump-sum order with 0 lines.
 * Must not change: strictly read-only (never writes to sales_order_lines or any other table); never hides a load failure as "no lines".
 */
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";
import { gbp } from "@/lib/money";
import { lineReference } from "@/lib/quote-versions";
import { loadSalesOrderLines, type SalesOrderLine, type SalesOrderReadClient, salesOrderLineTotal } from "@/lib/sales-order-lines";
import { supabase } from "@/lib/supabase";

type Props = {
  orderId?: string;
  quoteId?: string;
  orderValue: number;
};

type LoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; lines: SalesOrderLine[] }
  | { status: "error"; message: string };

export function SalesOrderLinesSection({ orderId, quoteId, orderValue }: Props) {
  const [state, setState] = useState<LoadState>(orderId && supabase ? { status: "loading" } : { status: "idle" });
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!orderId || !supabase) {
      setState({ status: "idle" });
      return;
    }
    let active = true;
    setState({ status: "loading" });
    loadSalesOrderLines(supabase as unknown as SalesOrderReadClient, { id: orderId, quoteId, value: orderValue })
      .then((lines) => {
        if (active) setState({ status: "ready", lines });
      })
      .catch((err) => {
        if (active) setState({ status: "error", message: friendlyError(err, "Couldn't load order lines.") });
      });
    return () => {
      active = false;
    };
  }, [orderId, quoteId, orderValue, attempt]);

  if (state.status === "idle") return null;

  if (state.status === "loading") {
    return (
      <p className="text-xs text-slate-500" role="status" data-testid="so-lines-loading">
        Loading order lines…
      </p>
    );
  }

  if (state.status === "error") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900" role="alert" data-testid="so-lines-error">
        <span>{state.message}</span>
        <Button type="button" variant="outline" size="sm" onClick={retry}>Retry</Button>
      </div>
    );
  }

  if (!state.lines.length) return null;

  return (
    <div className="space-y-1.5" data-testid="so-lines-section">
      <p className="font-semibold text-slate-900">Order lines ({state.lines.length})</p>
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full border-collapse text-xs">
          <thead className="bg-slate-50 text-left text-slate-600">
            <tr>
              <th className="border-b px-2.5 py-1.5 font-medium">Description</th>
              <th className="border-b px-2.5 py-1.5 text-right font-medium">Qty</th>
              <th className="border-b px-2.5 py-1.5 text-right font-medium">Unit</th>
              <th className="border-b px-2.5 py-1.5 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {state.lines.map((line) => {
              const ref = lineReference({
                partNumber: line.partNumber,
                drawingNumber: line.drawingNumber,
                drawingRevision: line.drawingRevision,
              });
              return (
                <tr key={line.id} className="border-b last:border-b-0">
                  <td className="px-2.5 py-1.5 align-top text-slate-900">
                    <div>{line.description}</div>
                    {ref ? <div className="mt-0.5 font-mono text-[11px] text-slate-500">{ref}</div> : null}
                  </td>
                  <td className="px-2.5 py-1.5 text-right align-top tabular-nums text-slate-700">{line.quantity}</td>
                  <td className="px-2.5 py-1.5 text-right align-top tabular-nums text-slate-700">{gbp(line.unitPrice)}</td>
                  <td className="px-2.5 py-1.5 text-right align-top font-medium tabular-nums text-slate-900">{gbp(salesOrderLineTotal(line))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
