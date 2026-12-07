/**
 * The columns of a draft quote's lines that replace_draft_quote takes back, for the places that re-save a draft's own lines unchanged
 * (the quotes screen's freshDraft before a send). Inputs: whether the database has 068 (part / drawing / revision) and p197 (costing hours).
 * Output: the select list. Must not change: every column replace_draft_quote keeps must be here, or re-saving silently wipes it.
 */
export function resavableLineColumns(has068: boolean, has197: boolean): string {
  return `description, quantity, unit_price, vat_pct, vat_exempt, source${has068 ? ", part_number, drawing_number, drawing_revision" : ""}${has197 ? ", setup_hours, cycle_hours" : ""}`;
}
