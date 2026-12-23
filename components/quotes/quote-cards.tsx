"use client";

/**
 * BOUNDARY (module 3, Quotes): the quote cards under their status headings, and the bar that draws more of a long list.
 * Inputs: every filtered quote (newest first), how many cards may be drawn, whether the page is showing its table (then only a screen too
 * narrow for the table gets the cards), the ticked quotes, the columns shown, the archive choices, and what the page does on each button.
 * Outputs: the cards, each with labelled fields in the Quotes column order, or nothing at all beside the table on a computer; and
 * (useDrawnQuotes) the quotes on screen now, in the order they are read, which is what a Shift-click range and "Select this page" cover.
 * Must not change: the labels, test ids and order of the fields, and the full number of quotes in each heading. Nothing is read or saved
 * here, and ticks, exports and totals stay with the page: they cover every filtered quote, not just the cards drawn.
 */
import { type ChangeEvent, type ReactNode, useMemo, useSyncExternalStore } from "react";
import { Download, Send } from "lucide-react";

import { DateWithMonth } from "@/components/date-with-month";
import { ArchiveButton } from "@/components/phase-filter";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { Phase, useArchive } from "@/lib/archive";
import { customerPoBeside } from "@/lib/customer-po";
import { toDateInput } from "@/lib/dates";
import { canOfferSend } from "@/lib/quote-status";
import { cardGroups } from "@/lib/quotes/card-groups";
import { formatQuoteCurrency as currency, type QuoteRow, STATUS_ORDER, STATUS_STYLES, statusStyle } from "@/lib/quotes/quote-model";
import { SALES_PAGE_SIZE } from "@/lib/quotes/sales-cache";
import { quoteStatusKey } from "@/lib/status-colours";

/** Where Tailwind's md: starts, in its own unit (48rem is 768px at the usual text size), so this and the md: classes always agree. */
const TABLE_WIDTH = "(min-width: 48rem)";
/** Paper is usually narrower than that, whatever the screen, so a print has the cards on the page and the md: classes choose. */
let printing = false;

function onTableWidthChange(notify: () => void) {
  const width = window.matchMedia(TABLE_WIDTH);
  const print = (event: Event) => { printing = event.type === "beforeprint"; notify(); };
  width.addEventListener("change", notify);
  window.addEventListener("beforeprint", print);
  window.addEventListener("afterprint", print);
  return () => {
    width.removeEventListener("change", notify);
    window.removeEventListener("beforeprint", print);
    window.removeEventListener("afterprint", print);
    printing = false;
  };
}
const roomForTable = () => !printing && window.matchMedia(TABLE_WIDTH).matches;
/** The width isn't known on the server: the cards are drawn there and the md: classes choose. */
const roomForTableOnServer = () => false;

const useTableShown = (besideTable: boolean) => useSyncExternalStore(onTableWidthChange, roomForTable, roomForTableOnServer) && besideTable;

/** The quotes on screen, top to bottom: the table's rows, or the cards, which are grouped by status and so are in another order. */
export function useDrawnQuotes({ quotes, limit, besideTable, tableRows }: { quotes: QuoteRow[]; limit: number; besideTable: boolean; tableRows: QuoteRow[] }): QuoteRow[] {
  const tableShown = useTableShown(besideTable);
  return useMemo(() => (tableShown ? tableRows : cardGroups(quotes, STATUS_ORDER, limit).flatMap((group) => group.items)), [limit, quotes, tableRows, tableShown]);
}

export type QuoteCardsProps = {
  /** Every filtered quote, newest first. */
  quotes: QuoteRow[];
  /** How many cards may be drawn. */
  limit: number;
  /** The List or Table view: the cards are only for a screen too narrow for the table. */
  besideTable: boolean;
  selectedRefs: string[];
  /** A tick box was clicked (lib/use-range-select). */
  onTick: (ref: string, event: ChangeEvent<HTMLInputElement>) => void;
  /** Which of the Quotes columns are shown (lib/org-settings). */
  isVisible: (column: string) => boolean;
  /** Something is being saved: Send waits. */
  saving: boolean;
  archive: Pick<ReturnType<typeof useArchive>, "canManage" | "manual" | "setState">;
  phaseFor: (quote: QuoteRow) => Phase;
  /** The valid-until date as text: the page knows the company's quote terms, which decide it for a draft with none. */
  validUntil: (quote: QuoteRow) => ReactNode;
  onView: (quote: QuoteRow) => void;
  onSend: (quote: QuoteRow) => void;
  onDownload: (quote: QuoteRow) => void;
};

export function QuoteCards({ quotes, limit, besideTable, selectedRefs, onTick, isVisible, saving, archive, phaseFor, validUntil, onView, onSend, onDownload }: QuoteCardsProps) {
  const tableShown = useTableShown(besideTable);
  const groups = useMemo(() => (tableShown ? [] : cardGroups(quotes, STATUS_ORDER, limit)), [limit, quotes, tableShown]);
  if (tableShown) return null;
  return (
    <div className={`space-y-6 ${besideTable ? "md:hidden" : ""}`}>
      {groups.map((group) => (
        <section key={group.status} aria-label={`${STATUS_STYLES[group.status].label} quotes`}>
          <h2 className={`mb-2 flex items-center gap-2 text-sm font-semibold ${STATUS_STYLES[group.status].text}`}><span className={`size-2.5 rounded-none ${STATUS_STYLES[group.status].bar}`} />{group.status === "draft" ? "Drafts" : STATUS_STYLES[group.status].label} ({group.total})</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {group.items.map((quote) => (
              <Card key={quote.id ?? quote.ref} className={selectedRefs.includes(quote.ref) ? "border-brand-accent/60 ring-1 ring-brand-accent/40" : undefined}>
                {isVisible("ref") ? <CardHeader><CardTitle className="font-bold break-words">{quote.ref}</CardTitle>{quote.customerPo ? <p data-testid="quote-customer-po" className="text-xs text-slate-500">{customerPoBeside(quote.customerPo)}</p> : null}</CardHeader> : null}
                <CardContent className="space-y-4">
                  <label className="flex items-center gap-2 text-sm text-slate-600 pointer-coarse:min-h-11"><input type="checkbox" className="pointer-coarse:size-6" aria-label={`Select ${quote.ref}`} checked={selectedRefs.includes(quote.ref)} onChange={(event) => onTick(quote.ref, event)} /> Select</label>
                  {/* Labelled fields in the Quotes column order (Quote above; Actions below): Date, Customer, Description, Status, Value, Valid until. */}
                  <dl className="min-w-0 space-y-2 break-words text-sm">
                    {isVisible("date") ? <div><dt className="label-mono field-caption">Date</dt><dd>{quote.date ? null : "\u2014"}<DateWithMonth date={quote.date}>{quote.notDelivered ? <span data-testid="quote-not-delivered-badge" className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-xs font-semibold text-red-800">E-mail not delivered</span> : null}</DateWithMonth></dd></div> : null}
                    {isVisible("customer") ? <div><dt className="label-mono field-caption">Customer</dt><dd className="font-semibold text-slate-950">{quote.customer}</dd></div> : null}
                    {isVisible("description") ? <div><dt className="label-mono field-caption">Description</dt><dd data-testid="quote-card-description" className="text-slate-600 dark:text-slate-300">{quote.description || "\u2014"}</dd></div> : null}
                    {isVisible("status") ? <div><dt className="label-mono field-caption">Status</dt><dd><StatusBadge status={quoteStatusKey(quote.status)} label={quote.status} className="capitalize" unmapped={{ className: statusStyle(quote.status).badge }} /></dd></div> : null}
                    {isVisible("value") ? <div><dt className="label-mono field-caption">Value</dt><dd className="text-2xl font-bold text-brand">{currency(quote.value)}</dd></div> : null}
                    {isVisible("valid") ? <div><dt className="label-mono field-caption">Valid until</dt><dd>{validUntil(quote)}</dd></div> : null}
                  </dl>
                  {quote.rawStatus === "draft" && quote.validUntil && quote.validUntil < toDateInput(new Date()) ? <p className="text-sm font-medium text-red-700">Date has passed: edit before sending</p> : null}
                  <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => onView(quote)}>View</Button>{!canOfferSend(quote.rawStatus) ? null : <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving} onClick={() => onSend(quote)}><Send className="size-4" /> {quote.rawStatus === "draft" ? "Send" : "Resend"}</Button>}<Button variant="outline" onClick={() => onDownload(quote)}><Download className="size-4" /> PDF</Button>{archive.canManage ? <ArchiveButton id={quote.id} phase={phaseFor(quote)} manual={quote.id ? archive.manual.get(quote.id) : undefined} onSet={archive.setState} size="default" /> : null}</div>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/** Under the table and under the cards alike: how many of the filtered quotes are drawn, and the buttons that draw more. Nothing when all are. */
export function ShowMoreQuotes({ shown, total, onShowMore, onShowAll }: { shown: number; total: number; onShowMore: () => void; onShowAll: () => void }) {
  if (total <= shown) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm text-slate-600" data-testid="quotes-pagination">
      <span>Showing {shown.toLocaleString("en-GB")} of {total.toLocaleString("en-GB")} quotes</span>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onShowMore}>Show {Math.min(SALES_PAGE_SIZE, total - shown)} more</Button>
        <Button variant="ghost" size="sm" onClick={onShowAll}>Show all</Button>
      </div>
    </div>
  );
}
