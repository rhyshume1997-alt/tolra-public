// The company switch for the inbox flow (plan "email to invoice"; module 6). Inputs: a company's organization_settings.hidden_nav, read on
// the server for ONE company. Output: on or off. Off by default: no settings row, an empty list, a read error, wrong case or any other
// marker all mean OFF. Must not change: the marker text (proposal p183's inbox_flow_on() checks the same text in the database).
import type { SupabaseClient } from "@supabase/supabase-js";

export const INBOX_FLOW_ON_MARKER = "inbox-flow:on";

/** Is the marker in this hidden_nav list? Exact text only. */
export function inboxFlowEnabled(hiddenNav: readonly string[] | null | undefined): boolean {
  return Array.isArray(hiddenNav) && hiddenNav.includes(INBOX_FLOW_ON_MARKER);
}

/** The server's read for ONE company (the service role's client, so the read is filtered to that company). Never throws: a failure is off. */
export async function inboxFlowOnFor(service: SupabaseClient, org: string): Promise<boolean> {
  try {
    const { data, error } = await service.from("organization_settings").select("hidden_nav").eq("organization_id", org).maybeSingle();
    if (error || !data) return false;
    return inboxFlowEnabled((data as { hidden_nav?: string[] | null }).hidden_nav);
  } catch {
    return false;
  }
}
