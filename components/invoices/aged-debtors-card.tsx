"use client";

/**
 * BOUNDARY (Module 4 — Invoices): the admin-only Aged Debtors strip at the top of /invoices. READ-ONLY and query-free: it works only on
 * the invoice rows the page has already loaded, through lib/aged-debtors.ts (which uses lib/receivables' rules).
 * Inputs: `rows` — the page's loaded invoices, or null while they are loading or failed to load (the page shows its own error and
 * Retry; this card then shows nothing rather than £0). Role and hidden sections come from useUser.
 * Output: a collapsed one-line summary (closed by default, so the page looks as before) that opens to the bucket tiles, the per-customer
 * breakdown and "Download Aged Debtors CSV". Renders nothing for any role but admin, when "invoices" is hidden, or when nothing is owed.
 * If the page's list reached fetchAll's cap the card says the figures may be incomplete.
 * Must not change: no queries, no writes; no money maths here (lib/aged-debtors.ts).
 */
import { useMemo } from "react";

import { AGED_BUCKETS, AGED_CSV_COLUMNS, type AgedDebtors, type AgedInvoiceInput, agedCsvRows, agedDebtors } from "@/lib/aged-debtors";
import { toDateInput } from "@/lib/dates";
import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { fromPence, gbp } from "@/lib/money";
import { CSV_TYPE, downloadFile, toCsv } from "@/lib/spreadsheet";
import { useUser } from "@/lib/use-user";

export const AGED_INCOMPLETE_TEXT = `These figures may be incomplete: the invoice list reached its ${MAX_LIST_ROWS.toLocaleString("en-GB")}-record read limit.`;
const money = (pence: number) => gbp(fromPence(pence));

export function AgedDebtorsCard({ rows, today }: { rows: readonly AgedInvoiceInput[] | null; today?: string }) {
  const { activeRole, hiddenSections } = useUser();
  const allowed = activeRole === "admin" && !(hiddenSections ?? []).includes("invoices");
  const day = today ?? toDateInput(new Date());
  const result = useMemo(() => (allowed && rows ? agedDebtors(rows, day) : null), [allowed, rows, day]);
  if (!allowed || !rows || !result || result.totalPence <= 0) return null;
  return <AgedDebtorsSummary result={result} truncated={rows.length >= MAX_LIST_ROWS} today={day} />;
}

/** The summary itself (no reads): exported so the rendering can be unit tested. */
export function AgedDebtorsSummary({ result, truncated, today }: { result: AgedDebtors; truncated: boolean; today: string }) {
  const over90 = result.buckets.d90_plus;
  const download = () => downloadFile(`aged-debtors-${today}.csv`, toCsv(AGED_CSV_COLUMNS, agedCsvRows(result)), CSV_TYPE);
  return (
    <details className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm" data-testid="aged-debtors">
      <summary className="cursor-pointer select-none">
        <span className="font-semibold">Aged debtors</span>{" "}
        <span data-testid="aged-debtors-headline">{money(result.totalPence)} owed · {money(result.overduePence)} overdue{over90 ? <span className="font-semibold text-red-700"> · {money(over90)} over 90 days</span> : null}</span>
      </summary>
      {truncated ? <p className="mt-1 text-xs font-semibold text-red-700" data-testid="aged-debtors-incomplete">{AGED_INCOMPLETE_TEXT}</p> : null}
      <div className="mt-2 grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {AGED_BUCKETS.map((b) => (
          <div key={b.key} className="rounded border border-slate-200 p-2" data-testid={`aged-bucket-${b.key}`}>
            <p className="text-xs text-slate-500">{b.label}</p>
            <p className="font-semibold tabular-nums">{money(result.buckets[b.key])}</p>
          </div>
        ))}
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-xs tabular-nums">
          {/* No table-head element here: the invoices page's list-header tests take the first one on the page, which must stay the invoices table's. */}
          <tbody>
            <tr className="text-left text-slate-500"><th scope="col" className="py-1 pr-2">Customer</th>{AGED_BUCKETS.map((b) => <th scope="col" key={b.key} className="py-1 pr-2 text-right">{b.label}</th>)}<th scope="col" className="py-1 text-right">Total</th></tr>
            {result.customers.map((c) => (
              <tr key={c.customer} className="border-t border-slate-100" data-testid="aged-customer">
                <td className="py-1 pr-2">{c.customer}</td>
                {AGED_BUCKETS.map((b) => <td key={b.key} className="py-1 pr-2 text-right">{c.buckets[b.key] ? money(c.buckets[b.key]) : "-"}</td>)}
                <td className="py-1 text-right font-semibold">{money(c.totalPence)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" className="mt-2 rounded border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-50" onClick={download}>Download Aged Debtors CSV</button>
    </details>
  );
}
