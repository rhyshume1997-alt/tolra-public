// First office dashboard document only. Read counts as the signed-in person under RLS, never persist or return rows to the browser.
import { cache } from "react";
import { canOpenDestination } from "@/lib/destinations";
import { archivedOpenQuotes, quoteTilesFromAggregates, type QuoteTiles } from "@/lib/dashboard-tile-figures";
import { dueWindow, toDateInput } from "@/lib/dates";
import { OPEN_JOBS_FILTER } from "@/lib/job-flow";
import { NOT_CANCELLED_JOBS_FILTER } from "@/lib/job-status";
import { createSupabaseServerClient } from "@/lib/server/auth";
import type { SessionInfo } from "@/lib/session-info";

export type OpeningCounts = { userId: string; orgId: string; rfqs: number; jobs: number; quotes: number;
  canPick?: true; links?: string[]; quotes90?: QuoteTiles["quotes90"];
};

// React shares these only within this server render. The shell and tiles use the same cookie-bound client and settings row.
const requestClient = cache(createSupabaseServerClient);
export const readOpeningSettings = cache(async () => {
  const client = await requestClient();
  return client?.from("organization_settings").select("organization_id, company_profile, hidden_columns, hidden_nav").maybeSingle();
});

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function read(scope: string, onVerified: () => void, onFinalCheck: () => void): Promise<OpeningCounts | null> {
  // getUser holds the Supabase client lock across its network round trip. Verify the same
  // request cookies on an independent read-only client so the session checks can start now.
  const [supabase, verifier] = await Promise.all([requestClient(), createSupabaseServerClient()]);
  if (!supabase || !verifier) return null;
  // The middleware has already enforced profile, idle, password and MFA checks. Independently confirm
  // the person, live session and membership in parallel. The request hint alone grants nothing.
  const [auth, live, allowed] = await Promise.all([
    verifier.auth.getUser(),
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

  onVerified();
  const { today } = dueWindow();
  const since = toDateInput(new Date(Date.now() - 90 * 86_400_000));
  const [rfqs, jobs, quotes, archived, settings, outcomes] = await Promise.all([
    supabase.rpc("dashboard_rfqs_to_quote"),
    supabase.from("jobs").select("*", { count: "exact", head: true }).or(OPEN_JOBS_FILTER).or(NOT_CANCELLED_JOBS_FILTER),
    supabase.rpc("dashboard_open_quotes", { p_today: today }),
    archivedOpenQuotes(supabase, today),
    readOpeningSettings(),
    supabase.rpc("dashboard_quote_outcomes", { p_since: since, p_today: today }),
  ]);
  if (rfqs.error || jobs.error || quotes.error || !archived || !settings || settings.error
      || settings.data?.organization_id !== session.organization_id || settings.data.hidden_columns?.dashboard?.length
      || !count(rfqs.data?.outstanding) || !count(jobs.count) || !count(quotes.data?.open_count) || !count(archived.count)) return null;

  // Discard the whole snapshot if this session switched company while the reads were in flight.
  onFinalCheck();
  const current = await supabase.rpc("current_user_organization_id");
  if (current.error || current.data !== session.organization_id) return null;
  const hiddenNav = settings.data.hidden_nav;
  const links = Array.isArray(hiddenNav) && hiddenNav.every((item) => typeof item === "string")
    ? ["/rfq", "/jobs", "/quotes"].filter((path) => canOpenDestination(path, { activeRole: "office", hiddenSections: [], hiddenNav }))
    : undefined;
  const o = outcomes.data;
  const quotes90 = !outcomes.error && o && [o.accepted, o.sent, o.expired, o.rejected, o.expired_sent].every(count)
    ? quoteTilesFromAggregates({ open: null, sent: null, won: null, rfqs: null, outcomes: o }).quotes90
    : undefined;
  const columns = settings.data.hidden_columns;
  const canPick = session.read_only === false && columns && typeof columns === "object" && !Array.isArray(columns)
    && (columns.dashboard === undefined || (Array.isArray(columns.dashboard) && !columns.dashboard.length));
  return { ...(canPick ? { canPick: true } : {}), links, quotes90, userId: user.id, orgId: session.organization_id, rfqs: rfqs.data.outstanding, jobs: jobs.count,
    quotes: Math.max(0, quotes.data.open_count - archived.count) };
}

export async function readOpeningCounts(scope: string, streamed = false): Promise<OpeningCounts | null> {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Only the streaming layout can keep verifying after the neutral shell is sent. Wait a
  // little longer for aggregates without blocking the document. The final live
  // tenant check has its own bounded window even if the event loop was busy.
  let finish!: (value: null) => void;
  const deadline = new Promise<null>(resolve => { finish = resolve; });
  function setDeadline(until: number) {
    clearTimeout(timer);
    timer = setTimeout(() => finish(null), Math.max(0, Math.ceil(until - performance.now())));
  }
  try {
    setDeadline(started + (streamed ? 750 : 450));
    const counts = read(scope, () => {
      // Start the streamed aggregate budget after verification. Slow verification
      // must not use up the budget for the reads that could not start before it.
      if (timer) setDeadline(streamed ? Math.min(started + 1200, performance.now() + 825) : started + 600);
    }, () => {
      if (timer) setDeadline(Math.max(started + 600, Math.min(started + (streamed ? 1350 : 950), performance.now() + 180)));
    });
    return await Promise.race([counts, deadline]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    timer = undefined;
    // Report slow reads and timeouts in the deployment logs without any user or company identifiers.
    const ms = Math.round(performance.now() - started);
    if (ms >= 350) console.warn("Dashboard opening read slow", { ms });
  }
}
