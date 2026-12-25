"use client";

/**
 * BOUNDARY (module 4, Invoices): the compact list of invoices.
 * Inputs: the filtered invoices, the ticked references, and how many rows to draw. Outputs: open one (its reads begin at the press:
 * lib/invoices/invoice-press.ts), tick rows, draw more. Nothing is saved.
 * Must not change: the totals cover every row given, not just the ones drawn, and aren't there while the rows are only a `part`; ticking never opens an invoice; the header box ticks only
 * the rows drawn.
 */

import { type ChangeEvent, useState } from "react";

import { DateWithMonth } from "@/components/date-with-month";
import { InvoicePaginationBar } from "@/components/invoices/invoice-pagination";
import { RowsInParts } from "@/components/ui/rows-in-parts";
import { SentAndPaid } from "@/components/invoices/sent-and-paid";
import { StatusBadge } from "@/components/status-badge";
import { SelectBox } from "@/components/ui/select-box";
import { fmtDate } from "@/lib/dates";
import { shownInvoiceRef } from "@/lib/invoice-ref";
import { type CompactInvoiceFigures, compactInvoiceTotals, netAndVat } from "@/lib/invoice-list-totals";
import { INVOICE_PAGE_SIZE } from "@/lib/invoices/invoice-cache";
import type { InvoiceBase } from "@/lib/invoices/invoice-model";
import { pressInvoice } from "@/lib/invoices/invoice-press";
import { gbp } from "@/lib/money";
import { type RangeSelect, withTicks } from "@/lib/use-range-select";
import { invoiceStatusKey } from "@/lib/status-colours";

/** The fields of an Invoices list row this table reads; the page's rows (InvoiceRow) satisfy it as they are. */
export type CompactInvoice = CompactInvoiceFigures & {
  id?: string;
  reference: string;
  unnumbered?: boolean;
  customer: string;
  date?: string;
  dueDate?: string;
  rawStatus: string;
  status: "overdue" | "outstanding" | "paid" | "closed" | "unverified";
  daysOverdue: number;
  partPaid: boolean;
  sentAt?: string;
  paidAt?: string;
};

function statusLabel(invoice: CompactInvoice): string {
  if (invoice.status === "paid") return "PAID";
  if (invoice.status === "unverified") return "PAYMENT TO CONFIRM";
  if (invoice.status === "closed") return invoice.rawStatus.toUpperCase();
  if (invoice.partPaid) return "PART PAID";
  if (!invoice.dueDate) return "No due date";
  if (invoice.daysOverdue > 0) return `${invoice.daysOverdue} days overdue`;
  return invoice.daysOverdue === 0 ? "Due today" : `Due in ${Math.abs(invoice.daysOverdue)} days`;
}

const money = (value: number) => gbp(value, 2);
const NUM = "block whitespace-nowrap px-2 py-1.5 text-left tabular-nums desk:table-cell desk:text-right";
const HEAD = "whitespace-nowrap px-2 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-600 dark:text-slate-300";

/** What the box above the ticks says it does: every filtered invoice, or just the rows drawn when that is only part of them. */
export function invoiceHeaderTickLabel(drawn: number, filtered: number): string {
  return drawn < filtered ? `Select the ${drawn} invoices on this page` : `Select all ${filtered} filtered invoices`;
}

/**
 * The dense, accounting-package style list of invoices: number, date, customer, net, VAT, gross, paid, outstanding, status, due date,
 * with the totals of the rows given at the foot. `rows` is the list's own filtered set: only a page of it is drawn at a time, but the
 * totals always cover every row given, never just the ones drawn. A click on a row opens that invoice. The
 * table is a table from 1025px; below that (phone and tablet) each invoice is a stacked card with its columns as labelled lines
 * (data-tablet-cards in app/globals.css), so neither it nor the page scrolls sideways.
 * With `selected` (references) and `onSelect` each row also has a tick box, the same ticks as the full table's; ticking never opens the invoice.
 * `onTick` is the page's range select (Shift-click) and `onHeader` its header box, the same ones the full table uses. `limit` and `onLimit` let the page know which rows are drawn; without them the list keeps count itself.
 */
export function CompactInvoiceList<T extends CompactInvoice>({ rows, onOpen, selected, onSelect, onTick, onHeader, limit: pageLimit, onLimit, part = false }: {
  rows: T[];
  onOpen: (invoice: T) => void;
  selected?: string[];
  onSelect?: (references: string[]) => void;
  onTick?: RangeSelect["onTick"];
  onHeader?: (event: ChangeEvent<HTMLInputElement>) => void;
  limit?: number;
  onLimit?: (limit: number) => void;
  /** The rows are not every invoice yet: no totals, no count and no "show more". */
  part?: boolean;
}) {
  const ticks = selected && onSelect ? { chosen: new Set(selected), change: onSelect } : null;
  const totals = compactInvoiceTotals(rows);
  const [ownLimit, setOwnLimit] = useState(INVOICE_PAGE_SIZE);
  const limit = pageLimit ?? ownLimit;
  const setLimit = onLimit ?? setOwnLimit;
  const drawn = rows.length > limit ? rows.slice(0, limit) : rows;
  return (
    <>
    <div data-testid="compact-invoice-list" className="w-full max-w-full overflow-x-auto rounded-lg border border-slate-200 dark:border-white/10">
      <table role="table" className={`w-full border-collapse text-sm ${ticks ? "desk:[&_td]:px-1.5 desk:[&_th]:px-1.5 " : ""}desk:min-w-[56rem]`} data-tablet-cards>
        <thead role="rowgroup" className="hidden border-b border-slate-200 bg-slate-50 desk:table-header-group dark:border-white/10 dark:bg-white/5">
          <tr role="row">
            {ticks ? <th role="columnheader" scope="col" className={HEAD}><SelectBox aria-label={invoiceHeaderTickLabel(drawn.length, part ? Infinity : rows.length)} checked={drawn.length > 0 && drawn.every((invoice) => ticks.chosen.has(invoice.reference))} onChange={onHeader ?? ((event) => ticks.change(withTicks([...ticks.chosen], drawn.map((invoice) => invoice.reference), event.target.checked)))} /></th> : null}
            <th role="columnheader" scope="col" className={HEAD}>Invoice</th>
            <th role="columnheader" scope="col" className={HEAD}>Date</th>
            <th role="columnheader" scope="col" className={HEAD}>Customer</th>
            <th role="columnheader" scope="col" className={`${HEAD} text-right`}>Net</th>
            <th role="columnheader" scope="col" className={`${HEAD} text-right`}>VAT</th>
            <th role="columnheader" scope="col" className={`${HEAD} text-right`}>Gross</th>
            <th role="columnheader" scope="col" className={`${HEAD} text-right`}>Paid</th>
            <th role="columnheader" scope="col" className={`${HEAD} text-right`}>Outstanding</th>
            <th role="columnheader" scope="col" className={HEAD}>Status</th>
            <th role="columnheader" scope="col" className={HEAD}>Due</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          <RowsInParts rows={drawn}>{(now) => now.map((invoice) => {
            const { net, vat } = netAndVat(invoice);
            return (
              <tr
                role="row"
                key={invoice.id ?? invoice.reference}
                data-testid="compact-invoice-row"
                onPointerDown={() => pressInvoice(invoice as unknown as InvoiceBase)}
                onClick={() => onOpen(invoice)}
                className={`block cursor-pointer border-b border-slate-100 desk:table-row hover:bg-slate-50 dark:border-white/5 dark:hover:bg-white/5 ${invoice.status === "paid" ? "opacity-60" : ""}`}
              >
                {ticks ? (
                  <td role="cell" className="block px-2 py-1 desk:table-cell" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
                    <SelectBox aria-label={`Select ${shownInvoiceRef(invoice)}`} checked={ticks.chosen.has(invoice.reference)} onChange={(event) => (onTick ? onTick(invoice.reference, event) : ticks.change(withTicks([...ticks.chosen], [invoice.reference], event.target.checked)))} />
                  </td>
                ) : null}
                <td role="cell" className="block whitespace-nowrap px-2 py-1.5 font-mono font-semibold desk:table-cell">
                  <button type="button" className="text-left underline-offset-2 hover:underline focus-visible:underline" aria-label={`Open ${shownInvoiceRef(invoice)}`}>{shownInvoiceRef(invoice)}</button>
                </td>
                <td role="cell" data-label="Date" className="block whitespace-nowrap px-2 py-1.5 desk:table-cell"><DateWithMonth date={invoice.date} /></td>
                <td role="cell" data-label="Customer" className="block max-w-[16rem] truncate px-2 py-1.5 desk:table-cell">{invoice.customer}</td>
                <td role="cell" data-label="Net" className={NUM}>{money(net)}</td>
                <td role="cell" data-label="VAT" className={NUM}>{money(vat)}</td>
                <td role="cell" data-label="Gross" className={`${NUM} font-semibold`}>{money(invoice.amount)}</td>
                <td role="cell" data-label="Paid" className={NUM}>{money(invoice.amountPaid)}</td>
                <td role="cell" data-label="Outstanding" className={`${NUM} font-semibold`}>{money(invoice.balance)}</td>
                <td role="cell" data-label="Status" className="block whitespace-nowrap px-2 py-1.5 desk:table-cell"><StatusBadge status={invoiceStatusKey(invoice)} unmapped={{ variant: "outline" }} label={statusLabel(invoice)} /><SentAndPaid invoice={invoice} /></td>
                <td role="cell" data-label="Due" className="block whitespace-nowrap px-2 py-1.5 desk:table-cell">{fmtDate(invoice.dueDate)}</td>
              </tr>
            );
          })}</RowsInParts>
        </tbody>
        {part ? null : <tfoot role="rowgroup" className="block border-t-2 border-slate-300 bg-slate-50 font-semibold desk:table-footer-group dark:border-white/20 dark:bg-white/5" data-testid="compact-invoice-totals">
          <tr role="row" className="block desk:table-row">
            <td role="cell" className="block whitespace-nowrap px-2 py-2 desk:table-cell" colSpan={ticks ? 4 : 3}>Totals ({totals.count} invoice{totals.count === 1 ? "" : "s"})</td>
            <td role="cell" data-label="Net" className={NUM} data-total="net">{money(totals.net)}</td>
            <td role="cell" data-label="VAT" className={NUM} data-total="vat">{money(totals.vat)}</td>
            <td role="cell" data-label="Gross" className={NUM} data-total="gross">{money(totals.gross)}</td>
            <td role="cell" data-label="Paid" className={NUM} data-total="paid">{money(totals.paid)}</td>
            <td role="cell" data-label="Outstanding" className={NUM} data-total="outstanding">{money(totals.outstanding)}</td>
            <td role="cell" colSpan={2} className="hidden desk:table-cell" />
          </tr>
        </tfoot>}
      </table>
    </div>
    {part ? null : <InvoicePaginationBar shownCount={drawn.length} totalCount={rows.length} pageSize={INVOICE_PAGE_SIZE} onShowMore={() => setLimit(limit + INVOICE_PAGE_SIZE)} onShowAll={() => setLimit(rows.length)} />}
    </>
  );
}
