/**
 * BOUNDARY (shared): when two spellings are the same customer, and when a document is made out to the record it is linked to. Pure: names in, the compared
 * form, a search pattern or a yes or no out.
 * Must not change: importNormName gives what the database's import_norm_name gives (supabase/migrations/076_data_import.sql, its only definition), which
 * is how the import links a sales order or delivery note to its customer while keeping the name as the file had it. tests/unit/customer-name.test.ts pins
 * it rule by rule, and tests/db/data-import.test.ts holds the SQL to the import script's own copy. It never finds an address by name: that stays exact.
 * A record with exactly the document's name always comes before one that only matches by the import's rule.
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

/**
 * Is a document with this name made out to the record it is linked to? Yes when the names are the same (nameKey). When they are the same only by the
 * import's rule, yes unless another record has exactly the document's name: "Pike Limited" linked to "Pike Ltd" is not that one's while the company also has a
 * "Pike Limited". `records`: the company's records, or at least every one with exactly this name.
 */
export function madeOutTo(name: unknown, linkedName: unknown, records: ReadonlyArray<{ name?: unknown }>): boolean {
  if (nameKey(name) === nameKey(linkedName)) return true;
  return sameCustomerName(name, linkedName) && !records.some((record) => nameKey(record.name) === nameKey(name));
}

/**
 * An ilike pattern that finds every spelling of a name nameKey calls the same, and some it doesn't: the rows are narrowed with nameKey afterwards.
 * The name's own wildcards are escaped; anything but plain letters is left open, as the database and nameKey may fold its capitals differently.
 */
export const namePattern = (name: string): string => `%${name.trim().replace(/[\\%_]/g, "\\$&").replace(/[^\x20-\x7e]+/g, "%")}%`;
