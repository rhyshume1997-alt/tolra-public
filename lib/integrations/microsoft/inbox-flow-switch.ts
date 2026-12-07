// The company switch for the inbox flow (plan "email to invoice"; module 6). Inputs: a company's organization_settings.hidden_nav, read on
// the server for ONE company. Output: on or off. Off by default: no settings row, an empty list, a read error, wrong case or any other
// marker all mean OFF. Also the browser-safe helpers for the Inbox page and its Settings switch (who sees it, who switches it, the hidden_nav
// change). Must not change: the marker text (proposal p184's inbox_flow_on() checks the same text in the database).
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

/** Shown instead of the Inbox page while the company's switch is off. */
export const INBOX_FLOW_OFF_NOTICE = "The inbox is switched off for your company. An admin can switch it on in Settings.";

/** Who sees the Inbox page and sorts e-mails: admin and office (as p184's sort_inbound_email). Workshop, viewer and anything unknown: no. */
export function canSeeInbox(role: string | null | undefined): boolean {
  return role === "admin" || role === "office";
}

/** Who switches the inbox flow on or off: admin only (Settings is admin-only). */
export function canSwitchInboxFlow(role: string | null | undefined): boolean {
  return role === "admin";
}

/** The hidden_nav change that switches the inbox flow on or off (every other entry is kept by the caller's nextHiddenNav). */
export function inboxFlowSwitchChange(on: boolean): { add: string[]; remove: string[] } {
  return on ? { add: [INBOX_FLOW_ON_MARKER], remove: [] } : { add: [], remove: [INBOX_FLOW_ON_MARKER] };
}
