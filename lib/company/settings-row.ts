/**
 * BOUNDARY (module 7, Shell): the company's one settings row, asked for once when a page starts. Its details (lib/company.ts) and its menu and
 * column choices (lib/org-settings.ts) are both in it, and both are wanted at the same moment.
 * Inputs: the company this page works in (lib/page-company). Outputs: the read that is on its way, or a new one; null while no company is known.
 * Must not change: only a read that is still on its way is shared, never an old answer; it is made as the signed-in person under RLS, and names the
 * company it belongs to, which the caller checks; a failed read answers null (never an empty row), and the caller then reads for itself; forced
 * reloads, and every save, make their own read.
 */
import { currentPageCompany } from "@/lib/page-company";
import { supabase } from "@/lib/supabase";

export type SettingsRow = { organization_id: string | null; company_profile: unknown; hidden_nav: unknown; hidden_columns: unknown };

let coming: { company: string; reading: Promise<{ row: SettingsRow | null } | null> } | null = null;

async function read(): Promise<{ row: SettingsRow | null } | null> {
  try {
    if (!supabase) return null;
    const { data, error } = await supabase.from("organization_settings").select("organization_id, company_profile, hidden_nav, hidden_columns").maybeSingle();
    return error ? null : { row: data as SettingsRow | null };
  } catch {
    return null;
  }
}

/** `{ row: null }` is a company with nothing saved yet. Null: it could not be read. Never rejects. */
export function comingSettingsRow(): Promise<{ row: SettingsRow | null } | null> | null {
  const company = currentPageCompany();
  if (!company) return null;
  if (coming?.company === company) return coming.reading;
  const mine = { company, reading: read() };
  coming = mine;
  void mine.reading.then(() => { if (coming === mine) coming = null; });
  return mine.reading;
}

/** Sign-out or a company switch: nobody joins a read that began before it. */
export function forgetComingSettingsRow() {
  coming = null;
}
