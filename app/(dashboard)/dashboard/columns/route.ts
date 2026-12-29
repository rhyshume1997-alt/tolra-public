// Startup Columns only. Check this request's cookies, active office membership and live company on every
// request. The document and the browser's readiness check never authorize a write. RLS remains in force.
import { NextResponse } from "next/server";
import { dashboardTileKeysFor } from "@/lib/dashboard-tiles";
import { createSupabaseServerClient, isErrorResponse, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";

const headers = { "Cache-Control": "private, no-store" };
const reject = (status = 403) => new NextResponse(null, { status, headers });
const keys = dashboardTileKeysFor("office");

function writable(live: unknown, userId: string, orgId: string) {
  const session = live as Record<string, unknown> | null;
  return Boolean(userId && orgId && session?.user_id === userId && session.organization_id === orgId
    && session.role === "office" && session.read_only === false && session.platform_admin === false
    && session.support === false && session.needs_choice === false && session.secondary_role === null
    && Array.isArray(session.hidden_sections) && !session.hidden_sections.length);
}

function allVisible(hidden: unknown): hidden is Record<string, unknown> {
  if (!hidden || typeof hidden !== "object" || Array.isArray(hidden)) return false;
  return !("dashboard" in hidden) || (Array.isArray(hidden.dashboard) && !hidden.dashboard.length);
}

export async function GET(request: Request) {
  const start = performance.now();
  // Middleware handles idle expiry, password, MFA and company choice on this protected page route.
  // As for opening counts, avoid the SDK auth lock with separate cookie clients for identity and RLS.
  const [client, verifier] = await Promise.all([createSupabaseServerClient(), createSupabaseServerClient()]);
  if (!client || !verifier) return reject(503);
  // Overlap the active-profile read with the independent identity check. A hint
  // mismatch can only deny access. The write path never uses the hint.
  const hint = request.headers.get("x-tolra-columns-user");
  const readProfile = (id: string) => client.from("user_profiles").select("id,active,must_change_password").eq("id", id).maybeSingle();
  const [identity, live, allowed, current, settings, earlyProfile] = await Promise.all([
    verifier.auth.getUser(),
    client.rpc("my_session"),
    client.rpc("has_org_role", { allowed_roles: ["office"] }),
    client.rpc("current_user_organization_id"),
    client.from("organization_settings").select("organization_id,hidden_columns").maybeSingle(),
    hint ? readProfile(hint) : null,
  ]);
  const userId = identity.data?.user?.id;
  const orgId = current.data;
  if (identity.error || !userId || current.error || typeof orgId !== "string" || live.error
      || !writable(live.data, userId, orgId) || allowed.error || allowed.data !== true) return reject();
  if (settings.error || settings.data?.organization_id !== orgId || !allVisible(settings.data.hidden_columns)) return reject(409);
  if (hint && hint !== userId) return reject();
  const profile = earlyProfile ?? await readProfile(userId);
  if (profile.error || profile.data?.id !== userId || profile.data.active !== true || profile.data.must_change_password !== false) return reject();
  const ms = Math.round(performance.now() - start);
  if (ms >= 500) console.warn("Dashboard column verification slow", { ms });
  return NextResponse.json({ userId, orgId }, { headers: { ...headers, "Server-Timing": `columns;dur=${ms}` } });
}

export async function POST(request: Request) {
  if (!sameOrigin(request) || !request.headers.get("origin") || request.headers.get("sec-fetch-site") !== "same-origin"
      || request.headers.get("content-type") !== "application/json") return reject();
  const body = await readJson(request, 2048);
  if (!body.ok) return reject(400);
  const data = body.data as { userId?: unknown; orgId?: unknown; dashboard?: unknown } | null;
  const dashboard = data?.dashboard;
  if (!data || !Array.isArray(dashboard) || !dashboard.length || dashboard.length > keys.length
      || new Set(dashboard).size !== dashboard.length || !dashboard.every(key => keys.includes(key))) return reject(400);
  const auth = await requireProfile(["office"]);
  if (isErrorResponse(auth)) return reject(auth.status);
  const { user, supabase, profile, session } = auth;
  const orgId = profile.organization_id;
  if (data.userId !== user.id || data.orgId !== orgId || profile.id !== user.id || !writable(session, user.id, orgId)) return reject();
  // Check the raw flags again. Malformed flags must not become false by default.
  const [settings, current] = await Promise.all([
    supabase.from("organization_settings").select("organization_id,hidden_columns,updated_at")
      .eq("organization_id", orgId).maybeSingle(),
    supabase.rpc("my_session"),
  ]);
  if (current.error || !writable(current.data, user.id, orgId)) return reject();
  const hidden = settings.data?.hidden_columns;
  const updated = settings.data?.updated_at;
  if (settings.error || settings.data?.organization_id !== orgId || typeof updated !== "string" || !updated || !allVisible(hidden)) return reject(409);

  // Never insert a missing row, overwrite concurrent edits, or accept any other screen's settings.
  const saved = await supabase.from("organization_settings")
    .update({ hidden_columns: { ...hidden, dashboard }, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId).eq("updated_at", updated).select("organization_id").maybeSingle();
  if (saved.error || saved.data?.organization_id !== orgId) return reject(409);
  return new NextResponse(null, { status: 204, headers });
}
