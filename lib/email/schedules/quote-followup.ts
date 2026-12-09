// The quote_followup schedule's run: DRAFTS ONLY (lib/email/quote-followup/run.ts). The schedule's own "follow up after" days are read here
// (after_days exists only once the SQL proposal p201 is applied; until then a run drafts nothing and says so).
import type { SupabaseClient } from "@supabase/supabase-js";

import { type FollowupDeps, runQuoteFollowups } from "@/lib/email/quote-followup/run";
import type { ExecResult } from "@/lib/email/schedules/reminders";
import { localDate } from "@/lib/email/schedules/due";
import type { EmailScheduleRow } from "@/lib/email/schedules/store";

export async function runQuoteFollowupSchedule(admin: SupabaseClient, schedule: EmailScheduleRow, now: Date, deps: FollowupDeps = {}): Promise<ExecResult> {
  const { data } = await admin.from("email_schedules").select("after_days").eq("id", schedule.id).maybeSingle();
  const afterDays = (data as { after_days?: number | null } | null)?.after_days ?? null;
  const { reasons, ...result } = await runQuoteFollowups(admin, { organizationId: schedule.organization_id, today: localDate(now, schedule.timezone ?? "Europe/London"), zone: schedule.timezone ?? undefined, afterDays, recipients: schedule.recipients, userId: null }, deps);
  void reasons;
  return result;
}
