/**
 * The columns of a draft quote's lines that replace_draft_quote takes back, for the places that re-save a draft's own lines unchanged
 * (the quotes screen's freshDraft before a send). Inputs: whether the database has 068 (part / drawing / revision) and p197 (costing hours).
 * Output: the select list. Must not change: every column replace_draft_quote keeps must be here, or re-saving silently wipes it.
 */
export function resavableLineColumns(has068: boolean, has197: boolean): string {
  return `description, quantity, unit_price, vat_pct, vat_exempt, source${has068 ? ", part_number, drawing_number, drawing_revision" : ""}${has197 ? ", setup_hours, cycle_hours" : ""}`;
}

/** The columns the quotes screen reads for one quote's lines (fetchQuoteItems): part / drawing / revision and declined from 068, the costing times from p197. */
export function itemLineColumns(has068: boolean, has197: boolean): string {
  return `id, description, quantity, unit_price, source, vat_pct, vat_exempt${has068 ? ", part_number, drawing_number, drawing_revision, declined" : ""}${has197 ? ", setup_hours, cycle_hours" : ""}`;
}

/** The costing times (setup per batch, cycle per part) as they travel with a quote line (p197). */
export type LineHours = { setupHours?: number | null; cycleHours?: number | null };

/** A quote_line_items row's times (null when not costed). */
export const lineHoursOfRow = (row: Record<string, unknown>): LineHours => ({
  setupHours: row.setup_hours == null ? null : Number(row.setup_hours),
  cycleHours: row.cycle_hours == null ? null : Number(row.cycle_hours),
});

/** The times a builder line carries (null when not costed). */
export const lineHoursOf = (line: LineHours): LineHours => ({ setupHours: line.setupHours ?? null, cycleHours: line.cycleHours ?? null });
