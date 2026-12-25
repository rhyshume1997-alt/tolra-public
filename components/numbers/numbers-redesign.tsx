"use client";

/**
 * BOUNDARY (Numbers): how the page is laid out. Inputs: the state of lib/use-numbers-view.ts. Outputs: the totals, the three questions,
 * the months control and Retry.
 * Must not change: a figure that could not be read is a dash with "Couldn't load this.", never 0. While the figures are the last ones
 * seen (`updating`) the page says so, in the gap above them, so nothing moves when the fresh ones are in.
 */
import { useEffect } from "react";

import { BarList } from "@/components/dashboard-panels";
import { CashBars, loadCashChart } from "@/components/numbers-charts";
import { Callout, FailedState, LoadingState, PageHeader, Panel, ScrollTable, SegmentedControl, StatTile, StatTiles, premiumTokens } from "@/components/ui/premium";
import { gbp } from "@/lib/money";
import { MONTH_CHOICES, type NumbersScreen } from "@/lib/use-numbers-view";

const monthsOptions = MONTH_CHOICES.map((months) => ({ value: String(months), label: String(months) }));
const money = (value: number | null) => value === null ? "—" : gbp(value, 0);

export function NumbersRedesign({ months, setMonths, retry, view, updating, customers, customerRows, anyCash, span }: NumbersScreen) {
  // The chart's code is fetched beside the figures, not after them.
  useEffect(() => { void loadCashChart(); }, []);
  const failure = <FailedState title="Couldn’t load this." detail="Try loading the figures again." onRetry={retry} retryLabel="Retry" />;

  return (
    <div className={`${premiumTokens} min-w-0 space-y-4`} data-testid="numbers-v2">
      <PageHeader title="Business Finances" description={`${span}. Months follow the UK calendar.`} actions={(
        <SegmentedControl label="Months to show" value={String(months)} options={monthsOptions} onChange={(value) => setMonths(Number(value))} />
      )} />
      {!view ? <LoadingState label="Loading Numbers" /> : (
        <>
          <div className="relative" aria-busy={updating || undefined}>
            <p role="status" className="absolute inset-x-0 -top-4 truncate text-xs leading-4 text-muted-foreground">{updating ? "Showing your last figures, updating…" : null}</p>
            <StatTiles label="Invoice and payment totals" columns={2}>
              <StatTile label="Invoiced ex VAT" value={money(view.invoicedTotal)} hint={view.invoicedTotal === null ? "Couldn’t load this." : "Issued invoices, less credit notes on their own date"} data-testid="numbers-invoiced" />
              <StatTile label="Received" value={money(view.receivedTotal)} hint={view.receivedTotal === null ? "Couldn’t load this." : "Payments by the date received, reversals included"} data-testid="numbers-received" />
            </StatTiles>
          </div>
          <Panel title="Which customers are we relying on?" busy={updating} className="min-w-0" data-testid="numbers-customers">
            {customers && customers.topCustomer && customers.topShare !== null && <p className="mb-3 text-sm">Largest: {customers.topCustomer}, {customers.topShare}%</p>}
            {customers === undefined ? failure : customers === null ? (
              <Callout tone="warn">Some invoices have no figures, so the shares can’t be worked out yet.</Callout>
            ) : <BarList rows={customerRows} format={(value) => gbp(value, 0)} empty="No invoiced work in these months." />}
          </Panel>
          <Panel title="Are invoices turning into cash?" busy={updating} className="min-w-0" data-testid="numbers-cash">
            {!anyCash ? failure : (
              <div className="min-w-0 space-y-3">
                <CashBars data={view.cash} />
                <p className="text-sm">The gap is invoiced less received in that month, not money owed: a payment can settle an invoice from an earlier month.</p>
                <ScrollTable label="Invoiced, received and gap by month" dense flush>
                  <thead><tr><th scope="col">Month</th><th scope="col">Invoiced</th><th scope="col">Received</th><th scope="col">Gap</th></tr></thead>
                  <tbody>
                    {view.cash.map((month) => (
                      <tr key={month.key} data-testid={`numbers-cash-${month.key}`}>
                        <th scope="row">{month.label}</th>
                        <td className="tabular-nums">{money(month.invoiced)}</td>
                        <td className="tabular-nums">{money(month.received)}</td>
                        <td className="tabular-nums">{money(month.gap)}</td>
                      </tr>
                    ))}
                  </tbody>
                </ScrollTable>
                {(!view.invoicedRead || !view.receivedRead) && failure}
              </div>
            )}
          </Panel>
          <Panel title="Where is machine time going?" busy={updating} className="min-w-0" data-testid="numbers-machines">
            <p className="mb-3 text-sm">Recorded machine runs, not booked hours.</p>
            {view.machines === null ? failure : (
              <BarList rows={view.machines.map((row) => ({ key: row.id, label: row.machine, value: row.hours }))} format={(value) => `${value} h`} empty="No machine time recorded in these months." />
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
