/**
 * BOUNDARY (module 1, Auth): requireProfile (lib/server/auth.ts) asks its independent questions together. This holds every combination of
 * answers to what asking them one at a time gives: the same status, body, log line and context, whichever checks fail and however many.
 * Inputs: made-up answers for the auth server and the four database questions. Output: pass/fail; nothing reaches a network.
 * Must not change: `oneAtATime` below is the reference order (user, profile, own password, company, session, mismatch, second step, role).
 * It is written out here on purpose, so a change of order in the guard shows up as a different answer.
 */
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));
const made = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => made.client }));

import { adminMfaRequired, holdsAdmin } from "@/lib/mfa-policy";
import { type AuthContext, type Profile, isErrorResponse, jsonError, mfaRequired, passwordChangeRequired, requireProfile } from "@/lib/server/auth";
import { parseSessionInfo } from "@/lib/session-info";

type Answer = { data: unknown; error: { code?: string; message: string } | null } | "throws";
type Asked = { user: Answer; profile: Answer; org: Answer; session: Answer; aal: Answer; role: Answer };
type Question = keyof Asked;

const failed = (code: string): Answer => ({ data: null, error: { code, message: "not to be shown" } });
const ok = (data: unknown): Answer => ({ data, error: null });

/** A client that gives these answers; `calls` is the order they were asked in, `open` lets a test hold them. */
function clientFor(answers: Asked, calls: string[] = [], open: (question: Question) => Promise<void> | void = () => undefined): SupabaseClient {
  const give = async (question: Question) => {
    calls.push(question);
    await open(question);
    const answer = answers[question];
    if (answer === "throws") throw new Error(`${question} threw`);
    return structuredClone(answer);
  };
  const rpc: Record<string, Question> = { current_user_organization_id: "org", my_session: "session", has_org_role: "role" };
  const chain = { select: () => chain, eq: () => chain, maybeSingle: () => give("profile") };
  return {
    auth: { getUser: () => give("user"), mfa: { getAuthenticatorAssuranceLevel: () => give("aal") } },
    from: () => chain,
    rpc: (name: string) => give(rpc[name]),
  } as unknown as SupabaseClient;
}

/** The guard asked one question at a time: each answer is judged before the next is asked for. */
async function oneAtATime(supabase: SupabaseClient, roles?: string[]): Promise<AuthContext | Response> {
  const refuse = (reason: string, code?: string) => { console.error("[auth] request refused:", reason, code ?? ""); return jsonError("Forbidden", 403); };
  const { data: userData, error: userError } = await supabase.auth.getUser();
  const user = userData?.user as User | undefined;
  if (userError || !user) return jsonError("Unauthorized", 401);
  const { data: profile, error: profileError } = await supabase.from("user_profiles").select("*").eq("id", user.id).maybeSingle<Profile>();
  if (profileError || !profile || profile.active !== true) return refuse("profile", profileError?.code);
  if (profile.must_change_password !== false) return passwordChangeRequired();
  const { data: currentOrg, error: orgError } = await supabase.rpc("current_user_organization_id");
  if (orgError || !currentOrg) return refuse(orgError ? "organisation-check" : "organisation-choice", orgError?.code);
  const { data: sessionData, error: sessionError } = await supabase.rpc("my_session");
  if (sessionError) return refuse("session", sessionError.code);
  const session = parseSessionInfo(sessionData);
  if (session) {
    if (!session.organization_id || session.organization_id !== currentOrg || !session.role) return refuse("organisation-mismatch");
    profile.organization_id = session.organization_id;
    profile.role = session.role;
    profile.secondary_role = session.secondary_role;
  } else if (currentOrg !== profile.organization_id) return refuse("organisation-mismatch");
  if ((adminMfaRequired() && holdsAdmin(profile)) || session?.platform_admin === true) {
    const { data: assurance, error: assuranceError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (assuranceError || assurance?.currentLevel !== "aal2") return mfaRequired();
  }
  if (roles && roles.length) {
    const held = [profile.role, profile.secondary_role].filter(Boolean) as string[];
    if (!held.some((role) => roles.includes(role))) return refuse("profile-role");
    const { data: allowed, error: roleError } = await supabase.rpc("has_org_role", { allowed_roles: roles });
    if (roleError || allowed !== true) return refuse("role", roleError?.code);
  }
  return { supabase, user, profile, session };
}

let logged: unknown[][] = [];
/** Everything a caller (and the server log) can see of one run. */
async function seen(run: () => Promise<AuthContext | Response>): Promise<string> {
  logged = [];
  try {
    const answer = await run();
    return isErrorResponse(answer) || answer instanceof Response
      ? JSON.stringify({ status: answer.status, body: await answer.json(), logged })
      : JSON.stringify({ let_in: { user: answer.user.id, profile: answer.profile, session: answer.session }, logged });
  } catch (err) {
    return JSON.stringify({ threw: (err as Error).message, logged });
  }
}

const profileRow = (over: Partial<Profile> = {}): Profile => ({ id: "u-1", email: "a@example.test", full_name: "A", role: "office", secondary_role: null, organization_id: "org-1", active: true, must_change_password: false, ...over });
const sessionRow = (over: Record<string, unknown> = {}) => ({ user_id: "u-1", organization_id: "org-1", role: "office", secondary_role: null, hidden_sections: [], support: false, read_only: false, platform_admin: false, organization_count: 1, needs_choice: false, ...over });

const USER = ok({ user: { id: "u-1" } });
const PROFILES: Record<string, Answer> = {
  "in order": ok(profileRow()), "an admin's row": ok(profileRow({ role: "admin" })), failed: failed("57014"), missing: ok(null), inactive: ok(profileRow({ active: false })),
  "must choose a password": ok(profileRow({ must_change_password: true })), throws: "throws",
};
const ORGS: Record<string, Answer> = { "this company": ok("org-1"), "another company": ok("org-2"), "none chosen": ok(null), failed: failed("28000"), throws: "throws" };
const SESSIONS: Record<string, Answer> = {
  office: ok(sessionRow()), admin: ok(sessionRow({ role: "admin" })), "admin by second role": ok(sessionRow({ secondary_role: "admin" })), workshop: ok(sessionRow({ role: "workshop" })),
  "platform owner": ok(sessionRow({ platform_admin: true })), "no role": ok(sessionRow({ role: null })), "no company": ok(sessionRow({ organization_id: null })),
  "another company": ok(sessionRow({ organization_id: "org-2" })), "not there": ok(null), failed: failed("28000"), throws: "throws",
};
const LEVELS: Record<string, Answer> = { aal1: ok({ currentLevel: "aal1" }), aal2: ok({ currentLevel: "aal2" }), failed: failed("x") };
const ROLE_ANSWERS: Record<string, Answer> = { yes: ok(true), no: ok(false), "no answer": ok(null), failed: failed("08006"), throws: "throws" };
const WANTED: Array<string[] | undefined> = [undefined, [], ["admin"], ["admin", "office"]];

const ENV = ["REQUIRE_ADMIN_MFA", "VERCEL_ENV", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const key of ENV) { saved[key] = process.env[key]; delete process.env[key]; }
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  vi.spyOn(console, "error").mockImplementation((...line: unknown[]) => { logged.push(line); });
});
afterEach(() => {
  for (const key of ENV) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  vi.restoreAllMocks();
});

describe("requireProfile gives the answer of asking one question at a time", () => {
  it.each(["true", "false"])("whatever the profile, company, session, second step and role answers are (REQUIRE_ADMIN_MFA=%s)", async (mfa) => {
    process.env.REQUIRE_ADMIN_MFA = mfa;
    const different: string[] = [];
    const answers = new Set<string>();
    for (const [p, profile] of Object.entries(PROFILES)) for (const [o, org] of Object.entries(ORGS)) for (const [s, session] of Object.entries(SESSIONS))
      for (const [l, aal] of Object.entries(LEVELS)) for (const [r, role] of Object.entries(ROLE_ANSWERS)) for (const wanted of WANTED) {
        const asked: Asked = { user: USER, profile, org, session, aal, role };
        const expected = await seen(() => oneAtATime(clientFor(asked), wanted));
        made.client = clientFor(asked);
        const actual = await seen(() => requireProfile(wanted));
        answers.add(expected);
        if (actual !== expected) different.push(`profile ${p}, company ${o}, session ${s}, ${l}, role ${r}, wanted ${wanted}: ${actual} instead of ${expected}`);
      }
    expect(different).toEqual([]);
    // The matrix really reaches the refusals and the way in, not one answer over and over.
    const all = [...answers].join("\n");
    for (const reason of ["profile", "organisation-check", "organisation-choice", "session", "organisation-mismatch", "profile-role", "role"]) expect(all).toContain(`"[auth] request refused:","${reason}"`);
    for (const code of ["password_change_required", "mfa_required", "let_in"]) expect(all).toContain(code);
  }, 60_000);
});

describe("what is asked, and when", () => {
  const good: Asked = { user: USER, profile: PROFILES["in order"], org: ORGS["this company"], session: SESSIONS.office, aal: LEVELS.aal2, role: ROLE_ANSWERS.yes };

  it.each<[string, Answer]>([["nobody signed in", ok({ user: null })], ["a session the auth server refuses", failed("bad_jwt")]])("%s: 401, and the database is asked nothing", async (_name, user) => {
    const calls: string[] = [];
    made.client = clientFor({ ...good, user }, calls);
    const answer = await requireProfile(["office"]);
    expect((answer as Response).status).toBe(401);
    expect(calls).toEqual(["user"]);
  });

  it("the auth server is asked first and alone; the four others then go together", async () => {
    const calls: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    made.client = clientFor(good, calls, (question) => (question === "user" ? undefined : held));
    const answer = requireProfile(["office"]);
    await vi.waitFor(() => expect(calls).toHaveLength(5)); // none of them has been answered yet
    expect(calls[0]).toBe("user");
    expect(calls.slice(1).sort()).toEqual(["org", "profile", "role", "session"]);
    release();
    expect(isErrorResponse(await answer)).toBe(false);
  });

  it("a route open to every role never asks about roles", async () => {
    const calls: string[] = [];
    made.client = clientFor(good, calls);
    await requireProfile();
    expect(calls).not.toContain("role");
  });
});
