// Document-only session and office figures. Read under user RLS and serialize only explicit fields.
import { cache } from "react";
import { type DashboardInitial, tokenHash } from "@/lib/dashboard-initial";
import { canOpenDestination } from "@/lib/destinations";
import { archivedOpenQuotes, quoteTilesFromAggregates, type QuoteTiles } from "@/lib/dashboard-tile-figures";
import { dueWindow, toDateInput } from "@/lib/dates";
import { OPEN_JOBS_FILTER } from "@/lib/job-flow";
import { NOT_CANCELLED_JOBS_FILTER } from "@/lib/job-status";
import { createSupabaseServerClient } from "@/lib/server/auth";
import { parseSessionInfo } from "@/lib/session-info";

export type OpeningCounts = { userId: string; orgId: string; rfqs: number; jobs: number; quotes: number;
  canPick?: true; links?: string[]; quotes90?: QuoteTiles["quotes90"];
};

// React shares these only within this server render. The shell and tiles use the same cookie-bound client and settings row.
const requestClient = cache(createSupabaseServerClient);
const verifierClient = cache(() => createSupabaseServerClient());
type Client = NonNullable<Awaited<ReturnType<typeof createSupabaseServerClient>>>;
const requestIdentity = cache(async (client: Client, verifier: Client) => {
  try {
    const [auth, live] = await Promise.all([verifier.auth.getUser(), client.rpc("my_session")]);
    if (auth.error || !auth.data.user || live.error) return null;
    return { user: auth.data.user, session: live.data };
  } catch {
    return null;
  }
});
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
  const [supabase, verifier] = await Promise.all([requestClient(), verifierClient()]);
  if (!supabase || !verifier) return null;
  // The middleware has already enforced profile, idle, password and MFA checks. Independently confirm
  // the person, live session and membership in parallel. The request hint alone grants nothing.
  const [identity, allowed] = await Promise.all([
    requestIdentity(supabase, verifier),
    supabase.rpc("has_org_role", { allowed_roles: ["office"] }),
  ]);
  if (!identity) return null;
  const { user, session } = identity;
  if (allowed.error || allowed.data !== true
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
      || !settings.data || settings.data.organization_id !== session.organization_id || settings.data.hidden_columns?.dashboard?.length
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

// Request hints never authorize a read. Independently bind the cookie, active profile,
// current membership and settings before handing the minimal snapshot to the browser.
export const readDashboardInitial = cache(async (hint: string): Promise<DashboardInitial | null> => {
  const [client, verifier] = await Promise.all([requestClient(), verifierClient()]);
  if (!client || !verifier) return null;
  const [path, id, org, role] = JSON.parse(hint);
  if (!id || !org || !((path === "/dashboard" && role === "office")
      || (path === "/settings" && role === "admin"))) return null;
  const [identity, profile, orgs, settings] = await Promise.all([
    requestIdentity(client, verifier),
    client.from("user_profiles").select("id,email,full_name,workshop_email,active,must_change_password").eq("id", id).single(),
    client.rpc("my_organizations"),
    readOpeningSettings(),
  ]);
  const raw = identity?.session;
  const session = parseSessionInfo(raw);
  const row = settings?.data;
  const member = profile.data;
  if (!identity || identity.user.id !== id || !session || session.user_id !== id || session.organization_id !== org
      || session.role !== role || raw.secondary_role !== null || raw.support !== false || raw.read_only !== false
      || raw.platform_admin !== false || raw.needs_choice !== false || !Array.isArray(raw.hidden_sections) || raw.hidden_sections.length
      || profile.error || !member || member.id !== id || member.active !== true || member.must_change_password !== false
      || raw.organization_count !== 1 || orgs.error || !Array.isArray(orgs.data) || orgs.data.length !== 1
      || !orgs.data.some(o => o.is_current === true && o.organization_id === org && o.role === role)
      || !settings || settings.error || !row || row.organization_id !== org || !Array.isArray(row.hidden_nav)
      || !row.hidden_nav.every((v: unknown) => typeof v === "string") || !row.hidden_columns
      || typeof row.hidden_columns !== "object" || Array.isArray(row.hidden_columns)
      || !Object.values(row.hidden_columns).every(cols => Array.isArray(cols) && cols.every(v => typeof v === "string"))) return null;
  const stored = await verifier.auth.getSession();
  if (stored.error || !stored.data.session?.access_token || stored.data.session.user?.id !== id) return null;
  // Office dashboard counts already end with this check. The layout binds their result.
  let verifiedCompany: string | undefined;
  if (role === "admin") {
    const current = await client.rpc("current_user_organization_id");
    if (current.error || current.data !== org) return null;
    verifiedCompany = org;
  }
  const { user } = identity;
  return {
    verifiedCompany,
    path, session, tokenHash: await tokenHash(stored.data.session.access_token),
    user: { id, email: user.email, aud: user.aud, created_at: user.created_at, app_metadata: {},
      user_metadata: { tooly_admin_tour_v1_done: user.user_metadata?.tooly_admin_tour_v1_done === true } },
    profile: { id, email: member.email, full_name: member.full_name, workshop_email: member.workshop_email,
      active: true, organization_id: org, organization: session.organization_name, role, secondary_role: null },
    organizations: orgs.data.map(({ organization_id, name, slug, role, is_current }) => ({ organization_id, name, slug, role, is_current })),
    settings: { organization_id: org, hidden_columns: row.hidden_columns, hidden_nav: row.hidden_nav },
  };
});
