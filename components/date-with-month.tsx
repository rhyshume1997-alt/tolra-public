/**
 * BOUNDARY (shared by the list pages): a record's date with its month in words under it ("18/11/2026", then "November 2026"), so that people looking
 * back, or matching a record to its e-mail, see the month at a glance.
 * Inputs: the date, and anything to show straight after it. Output: text only. Must not change: the date stays in the person's own format; no date
 * shows no date and no month.
 */
import type { ReactNode } from "react";

import { fmtDate, fmtMonth } from "@/lib/dates";

export function DateWithMonth({ date, children }: { date?: string | null; children?: ReactNode }) {
  return <>{fmtDate(date)}{children}{date ? <span className="block whitespace-nowrap text-xs text-slate-500">{fmtMonth(date)}</span> : null}</>;
}
