"use client";

/**
 * BOUNDARY (Settings): the three choices about finished records, orders and sign-offs that sit in the company's settings row, read together for
 * the cards that show them. Inputs: the company this page works in (lib/page-company). Outputs: the row as stored; `{ row: null }` for a company
 * with nothing saved yet; null when it could not be read, or was another company's (another tab switched company meanwhile).
 * Must not change: only a read still on its way is shared, never an old answer, and never between companies. A failed read is never an empty row,
 * so a card can't offer, or save, a value nobody chose. On a database that lacks one of the columns, that one is missing from the answer.
 */
import { missingDbObject } from "@/lib/db-features";
import { keptList } from "@/lib/kept-lists";
import { currentPageCompany } from "@/lib/page-company";
import { supabase } from "@/lib/supabase";

export type RecordRules = { row: { organization_id?: unknown; archive_after_months?: unknown; auto_convert_sales_orders?: unknown; customer_signoff_enabled?: unknown } | null } | null;

const COLUMNS = "organization_id, archive_after_months, auto_convert_sales_orders, customer_signoff_enabled";

async function read(company: string | null): Promise<RecordRules> {
  if (!supabase) return null;
  try {
    let { data, error } = await supabase.from("organization_settings").select(COLUMNS).maybeSingle();
    if (error && missingDbObject(error)) ({ data, error } = await supabase.from("organization_settings").select("*" as typeof COLUMNS).maybeSingle());
    if (error) throw error;
    if (data && company !== null && data.organization_id !== company) return null;
    return { row: data };
  } catch (error) {
    console.error(error);
    return null;
  }
}

let coming: { company: string | null; reading: Promise<RecordRules> } | null = null;
keptList(() => { coming = null; });

/** Never rejects. */
export function readRecordRules(): Promise<RecordRules> {
  const company = currentPageCompany();
  if (coming && coming.company === company) return coming.reading;
  const mine = { company, reading: read(company) };
  coming = mine;
  void mine.reading.then(() => { if (coming === mine) coming = null; });
  return mine.reading;
}
