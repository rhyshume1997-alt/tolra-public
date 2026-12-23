/**
 * GET /api/mail/replied with the real auth guard (a fake Supabase client): who gets an answer, who is refused before the mailbox or the e-mails
 * are read, what the answer holds, and that a failed read is an error, never "nobody replied". Nothing reaches the network.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
const state = vi.hoisted(() => ({ user: true, role: "office", support: false, nav: ["inbox-flow:on"] as string[] }));
const mocks = vi.hoisted(() => ({ loadReplied: vi.fn(), token: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase", () => ({ supabase: null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));
vi.mock("@/lib/integrations/microsoft/replied", () => ({ loadReplied: mocks.loadReplied }));
vi.mock("@/lib/integrations/microsoft/token-source", () => ({ getDelegatedAccessToken: mocks.token }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => (state.user ? { data: { user: { id: "user-1" } }, error: null } : { data: { user: null }, error: null }) },
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq"]) q[m] = () => q;
      q.maybeSingle = async () => ({
        data: table === "user_profiles"
          ? { id: "user-1", email: "o@example.test", full_name: "O", role: state.role, secondary_role: null, organization_id: ORG, active: true, must_change_password: false }
          : { hidden_nav: state.nav },
        error: null,
      });
      return q;
    },
    rpc: async (name: string, args?: { allowed_roles?: string[] }) => (name === "current_user_organization_id" ? { data: ORG, error: null }
      : name === "has_org_role" ? { data: args?.allowed_roles?.includes(state.role) === true, error: null }
      : name === "my_session" ? { data: { user_id: "user-1", organization_id: ORG, role: state.role, support: state.support }, error: null } : { data: null, error: null }),
  }),
}));

import { GET } from "@/app/api/mail/replied/route";

const call = (headers: Record<string, string> = {}) => GET(new Request("https://app.test/api/mail/replied", { headers }));
const answer = { replied: { "mail-1": { at: "2026-12-23T10:00:00Z", via: "tolra" } }, checkedFrom: "2026-12-01T00:00:00Z" };

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  Object.assign(state, { user: true, role: "office", support: false, nav: ["inbox-flow:on"] });
  mocks.loadReplied.mockReset().mockResolvedValue(answer);
  mocks.token.mockReset().mockResolvedValue("t");
});

describe("GET /api/mail/replied", () => {
  it.each(["admin", "office"])("%s gets the answered e-mails of the session's own company, never cached", async (role) => {
    state.role = role;
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(answer);
    const deps = mocks.loadReplied.mock.calls[0][0];
    expect(deps.org).toBe(ORG);
    await deps.accessToken();
    expect(mocks.token).toHaveBeenCalledWith(ORG);
  });
  it("refuses workshop, viewer, support, signed out, the switch off and another site, before anything is read", async () => {
    const refused = async (patch: Partial<typeof state>, status: number, headers?: Record<string, string>) => {
      Object.assign(state, { user: true, role: "office", support: false, nav: ["inbox-flow:on"] }, patch);
      expect((await call(headers)).status, JSON.stringify(patch)).toBe(status);
    };
    await refused({ role: "workshop" }, 403);
    await refused({ role: "viewer" }, 403);
    await refused({ support: true }, 403);
    await refused({ user: false }, 401);
    await refused({ nav: [] }, 404);
    await refused({}, 403, { origin: "https://elsewhere.example", "sec-fetch-site": "cross-site" });
    expect(mocks.loadReplied).not.toHaveBeenCalled();
  });
  it("a read that fails is an error with fixed words, never an empty answer", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.loadReplied.mockRejectedValue(new Error("replied read failed (42P01)"));
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Couldn't check replies just now." });
    quiet.mockRestore();
  });
});
