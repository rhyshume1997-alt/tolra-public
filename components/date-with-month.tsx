/**
 * BOUNDARY (shared by the list pages): a record's date with its month in words under it ("18/11/2026", then "November 2026"), so that people looking
 * back, or matching a record to its e-mail, see the month at a glance.
 * Inputs: the date. Output: text only. Must not change: the date stays in the person's own format; no date shows nothing.
 */
import { fmtDate, fmtMonth } from "@/lib/dates";

export function DateWithMonth({ date }: { date?: string | null }) {
  return date ? <>{fmtDate(date)}<span className="block text-xs text-slate-500">{fmtMonth(date)}</span></> : null;
}
