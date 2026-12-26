// First office dashboard document only. Read counts as the signed-in person under RLS, never cache or return rows.
import { archivedOpenQuotes } from "@/lib/dashboard-tile-figures";
import { dueWindow } from "@/lib/dates";
import { OPEN_JOBS_FILTER } from "@/lib/job-flow";
import { NOT_CANCELLED_JOBS_FILTER } from "@/lib/job-status";
import { createSupabaseServerClient } from "@/lib/server/auth";
import type { SessionInfo } from "@/lib/session-info";

export type OpeningCounts = { userId: string; orgId: string; rfqs: number; jobs: number; quotes: number };

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function read(scope: string): Promise<OpeningCounts | null> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return null;
  // The middleware has already enforced profile, idle, password and MFA checks. Independently confirm
  // the person, live session and membership in parallel. The request hint alone grants nothing.
  const [auth, live, allowed] = await Promise.all([
    supabase.auth.getUser(),
    supabase.rpc("my_session"),
    supabase.rpc("has_org_role", { allowed_roles: ["office"] }),
  ]);
  const user = auth.data.user;
  const session: SessionInfo | null = live.data;
  if (auth.error || !user || live.error || allowed.error || allowed.data !== true
      || session?.user_id !== user.id || !session.organization_id || scope !== JSON.stringify([user.id, session.organization_id])
      || session.role !== "office" || session.secondary_role !== null || session.platform_admin !== false
      || session.support !== false || session.needs_choice !== false
      || !Array.isArray(session.hidden_sections) || session.hidden_sections.length) return null;

  const { today } = dueWindow();
  const [rfqs, jobs, quotes, archived, settings] = await Promise.all([
    supabase.rpc("dashboard_rfqs_to_quote"),
    supabase.from("jobs").select("*", { count: "exact", head: true }).or(OPEN_JOBS_FILTER).or(NOT_CANCELLED_JOBS_FILTER),
    supabase.rpc("dashboard_open_quotes", { p_today: today }),
    archivedOpenQuotes(supabase, today),
    supabase.from("organization_settings").select("organization_id, hidden_columns").maybeSingle(),
  ]);
  if (rfqs.error || jobs.error || quotes.error || !archived || settings.error
      || settings.data?.organization_id !== session.organization_id || settings.data.hidden_columns?.dashboard?.length
      || !count(rfqs.data?.outstanding) || !count(jobs.count) || !count(quotes.data?.open_count) || !count(archived.count)) return null;

  // Discard the whole snapshot if this session switched company while the reads were in flight.
  const current = await supabase.rpc("current_user_organization_id");
  if (current.error || current.data !== session.organization_id) return null;
  return { userId: user.id, orgId: session.organization_id, rfqs: rfqs.data.outstanding, jobs: jobs.count,
    quotes: Math.max(0, quotes.data.open_count - archived.count) };
}

export async function readOpeningCounts(scope: string): Promise<OpeningCounts | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read(scope), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 450); })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
