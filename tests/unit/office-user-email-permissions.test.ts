// A REAL Office user (not a view switch): the server's own requireProfile runs with an Office session and every e-mail related API route's
// role list, read from the route files themselves. Office can do the permitted e-mail tasks, is refused every admin function, and a session
// that belongs to another company, a deactivated user, or no session at all is refused too.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => undefined }) }));

type Session = { signedIn: boolean; active: boolean; role: string; org: string; sessionOrg: string; mustChange: boolean };
const state = vi.hoisted(() => ({ s: { signedIn: true, active: true, role: "office", org: "org-a", sessionOrg: "org-a", mustChange: false } as Session }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: state.s.signedIn ? { id: "u-office" } : null }, error: null }), mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1" }, error: null }) } },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "u-office", email: "o@jnr.test", full_name: "Office", role: state.s.role, secondary_role: null, organization_id: state.s.org, active: state.s.active, must_change_password: state.s.mustChange }, error: null }) }) }) }),
    rpc: async (name: string, args?: { allowed_roles?: string[] }) => {
      if (name === "current_user_organization_id") return { data: state.s.sessionOrg, error: null };
      if (name === "my_session") return { data: null, error: null };
      if (name === "has_org_role") return { data: (args?.allowed_roles ?? []).includes(state.s.role), error: null };
      return { data: null, error: null };
    },
  }),
}));

import { requireProfile } from "@/lib/server/auth";
import { EMAIL_SEND_ROLES } from "@/lib/email/send-company-email";
import { AUTOMATIC_SEND_ROLES, CONNECT_ROLES, MANUAL_SEND_ROLES, MAPPING_ROLES } from "@/lib/integrations/xero/policy";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
const CONSTANTS: Record<string, readonly string[]> = { EMAIL_SEND_ROLES, CONNECT_ROLES, AUTOMATIC_SEND_ROLES, MANUAL_SEND_ROLES, MAPPING_ROLES };

function routes(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) routes(p, out);
    else if (name === "route.ts") out.push(p);
  }
  return out;
}
const EMAIL_AREA = /app\/api\/(email|chase|mail|integrations)\//;
const roleLists = (file: string): string[][] => {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/requireProfile\(\[([^\]]*)\]\)/g)].map((m) => m[1].split(",").map((x) => x.trim()).filter(Boolean).flatMap((x) => (x.startsWith("...") ? [...(CONSTANTS[x.slice(3)] ?? ["?"])] : [x.replace(/["']/g, "")])));
};
const files = routes(join(process.cwd(), "app/api")).filter((f) => EMAIL_AREA.test(f.replace(/\\/g, "/")));

const OFFICE_MAY = ["app/api/email/send/", "app/api/email/approve/", "app/api/email/statement/", "app/api/email/provider-options/", "app/api/email/provider-status/", "app/api/chase/run/", "app/api/chase/approve/", "app/api/integrations/xero/after-issue/"];
const rel = (f: string) => f.replace(/\\/g, "/").slice(f.replace(/\\/g, "/").indexOf("app/api/"));

beforeEach(() => { state.s = { signedIn: true, active: true, role: "office", org: "org-a", sessionOrg: "org-a", mustChange: false }; });

describe("Office user: e-mail routes", () => {
  it("finds the e-mail routes (the check below cannot pass by finding none)", () => { expect(files.length).toBeGreaterThan(30); });

  for (const file of files) {
    const lists = roleLists(file);
    const name = rel(file);
    if (!lists.length) continue;
    const mayDo = OFFICE_MAY.some((p) => name.startsWith(p));
    it(`${name}: Office ${mayDo ? "is allowed" : "is refused"}`, async () => {
      for (const roles of lists) {
        expect(roles).not.toContain("?");
        const out = await requireProfile(roles);
        const refused = out instanceof Response;
        expect(refused).toBe(!mayDo);
        if (refused) expect((out as Response).status).toBe(403);
      }
    });
  }
});

describe("Office user: other companies, sessions and accounts", () => {
  it("a session whose company is not the profile's company is refused", async () => {
    state.s.sessionOrg = "org-b";
    const out = await requireProfile(["admin", "office"]);
    expect(out instanceof Response && out.status).toBe(403);
  });
  it("no sign-in is refused (401); a deactivated user is refused", async () => {
    state.s.signedIn = false;
    expect((await requireProfile(["admin", "office"]) as Response).status).toBe(401);
    state.s = { ...state.s, signedIn: true, active: false };
    expect(await requireProfile(["admin", "office"])).toBeInstanceOf(Response);
  });
  it("an Office user who must still choose a password can do nothing", async () => {
    state.s.mustChange = true;
    expect(await requireProfile(["admin", "office"])).toBeInstanceOf(Response);
  });
  it("an Office user who is not an Office user in the database is refused even if the profile says so", async () => {
    state.s.role = "viewer";
    expect(await requireProfile(["admin", "office"])).toBeInstanceOf(Response);
  });
  it("admin passes admin routes (control)", async () => {
    state.s.role = "admin";
    expect(await requireProfile(["admin"])).not.toBeInstanceOf(Response);
  });
});
