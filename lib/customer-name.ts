/**
 * BOUNDARY (shared): when two spellings are the same customer. Pure: names in, the compared form or a yes or no out.
 * Must not change: importNormName gives what the database's import_norm_name gives (supabase/migrations/076_data_import.sql, its only definition), which
 * is how the import links a sales order or delivery note to its customer while keeping the name as the file had it. tests/unit/customer-name.test.ts pins
 * it rule by rule, and tests/db/data-import.test.ts holds the SQL to the import script's own copy. It never finds an address by name: that stays exact.
 */
import { nameKey } from "@/lib/list-lookup";

/** import_norm_name, step by step: accents off, small letters, "&" is "and", anything but a to z, 0 to 9 and spaces is a space, "limited" is "ltd", one space at a time. */
export function importNormName(name: unknown): string {
  return String(name ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ").replace(/\blimited\b/g, "ltd").replace(/ +/g, " ").trim();
}

/** The same customer by the import's rule. Names it leaves nothing of (no a to z or 0 to 9 in them) are the same only when spelled the same. */
export function sameCustomerName(a: unknown, b: unknown): boolean {
  if (nameKey(a) === nameKey(b)) return true;
  const key = importNormName(a);
  return key !== "" && key === importNormName(b);
}
