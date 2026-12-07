/**
 * The company switch "inbox-flow:on" read straight from the database, for code that runs once on a page's first load (before the
 * useCompanyUiSwitch hook has its answer), such as the quote builder reading /quotes?rfq=...&customer=... Client-safe.
 * INPUTS: the raw ?customer= value; a Supabase-like reader and the session's company (injected for tests). OUTPUTS: the customer name to
 * open the quote with, or "" when the switch is off, unreadable, or the value is blank. MUST NOT CHANGE: off unless the company's own
 * settings row says on; an error is off.
 */
import { supabase } from "@/lib/supabase";
import { getCurrentOrganizationId } from "@/lib/supabase-business";

export const INBOX_FLOW_ON_MARKER = "inbox-flow:on";

type SettingsReader = {
  from: (table: "organization_settings") => { select: (columns: string) => { eq: (column: string, value: string) => { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> } } };
};

/** Whether the company's settings row has inbox-flow:on. False on any error or when nothing is configured. */
export async function inboxFlowOnFor(db: SettingsReader | null, org: string | null): Promise<boolean> {
  if (!db || !org) return false;
  try {
    const { data, error } = await db.from("organization_settings").select("hidden_nav").eq("organization_id", org).maybeSingle();
    const list = (data as { hidden_nav?: unknown } | null)?.hidden_nav;
    return !error && Array.isArray(list) && list.includes(INBOX_FLOW_ON_MARKER);
  } catch {
    return false;
  }
}

/** inbox-flow:on for the signed-in person's company, read now (false when signed out or unreadable). */
export async function inboxFlowOnNow(): Promise<boolean> {
  const org = await getCurrentOrganizationId().catch(() => null);
  return inboxFlowOnFor(supabase as unknown as SettingsReader | null, org);
}

/** ?customer= is honoured only with the switch on (Codex #768): with it off, the quote opens with the RFQ's own name as before. */
export async function rfqCustomerParam(raw: string | null, deps: { db: SettingsReader | null; org: () => Promise<string> } = {
  db: supabase as unknown as SettingsReader | null,
  org: getCurrentOrganizationId,
}): Promise<string> {
  const name = raw?.trim().slice(0, 200) || "";
  if (!name) return "";
  const org = await deps.org().catch(() => null);
  return (await inboxFlowOnFor(deps.db, org)) ? name : "";
}
