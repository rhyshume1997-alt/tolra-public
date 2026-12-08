/**
 * The costing times (setup per batch, cycle per part) as they travel with a quote line on the quotes screen (proposal p197). Pure helpers
 * pulled out of app/(dashboard)/quotes/page.tsx (extract, don't grow). Inputs: db rows, builder lines, the company switch. Outputs: plain values.
 * Must not change: prices (hours never feed a price) or the rule that hours already saved are always kept across edits, the pre-send re-save
 * and new versions; only capturing NEW hours from "Price this part" is behind book-from-costing:on.
 */
import { BOOK_FROM_COSTING_ON_MARKER } from "@/lib/costing/book-from-costing-switch";
import { quoteLineHoursFields } from "@/lib/costing/booking-hours";
import { databaseHas068, databaseHas197 } from "@/lib/db-features";
import { type LineHours, lineHoursOf, resavableLineColumns } from "@/lib/quote-line-columns";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";

export { type LineHours, itemLineColumns, lineHoursOf, lineHoursOfRow, resavableLineColumns } from "@/lib/quote-line-columns";

/** The company switch book-from-costing:on as a hook (confirmed settings only; unconfirmed is OFF; off by default). */
export const useBookFromCosting = () => useCompanyUiSwitch(BOOK_FROM_COSTING_ON_MARKER);

/** The select for re-saving a draft's own lines unchanged: includes the costing times whenever the database has p197. */
export async function resaveColumns(): Promise<string> {
  return resavableLineColumns(await databaseHas068(), await databaseHas197());
}

/** The times a NEW line takes from "Price this part": only with the company switch on, otherwise none. */
export const hoursForNewLine = (line: LineHours, switchOn: boolean): LineHours => (switchOn ? lineHoursOf(line) : {});

/**
 * What to add to each line when saving: the two columns, only for a costed line and only when the database has p197. The database is asked
 * only when some line carries hours, so a quote with none behaves exactly as before.
 */
export async function lineHoursSaver(rows: LineHours[], has197: () => Promise<boolean> = databaseHas197): Promise<(line: LineHours | undefined) => { setup_hours?: number; cycle_hours?: number }> {
  const any = rows.some((line) => line.setupHours != null || line.cycleHours != null);
  const present = any && (await has197());
  return (line) => quoteLineHoursFields(line, present);
}
