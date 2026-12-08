import { fmtDate, toDateInput } from "@/lib/dates";
import { shownValidUntil } from "@/lib/quote-status";

/**
 * A quote's Valid until as shown on the quotes page (PR 16). Inputs: the quote's stored status and date, the company's default quote
 * terms, and the text for no date. Output: its own date, or for a draft with none, today + the company's validity days marked
 * "(if sent today)": the date is fixed on the quote only when it is sent. Must not change: display only, nothing is saved here.
 */
export function ShownValidUntil({ quote, terms, empty }: { quote: { rawStatus: string; validUntil: string; terms?: string }; terms: string | null | undefined; empty: string }) {
  const shown = shownValidUntil(quote.rawStatus, quote.validUntil, toDateInput(new Date()), terms, quote.terms);
  if (!shown.date) return <>{empty}</>;
  return shown.provisional
    ? <span data-testid="quote-valid-until-provisional">{fmtDate(shown.date)} <span className="text-xs text-slate-500">(if sent today)</span></span>
    : <>{fmtDate(shown.date)}</>;
}
