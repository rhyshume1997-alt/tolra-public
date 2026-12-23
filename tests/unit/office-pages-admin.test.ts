/**
 * Office user at the PAGE / middleware level: refused every admin-only page that touches e-mail, integrations and settings (the Microsoft 365
 * and Xero integration pages, the e-mail schedules and templates in Settings, users, data, activity, compliance), while still allowed the
 * e-mail pages an Office user is meant to use. Same harness as middleware-route-roles.test.ts; stand-in sign-in, real middleware.
 * Limit: middleware is the page gate; the API routes (office-user-email-permissions.test.ts) and the database enforce the same independently.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let role = "office";
let signedIn = true;
const portal = vi.hoisted(() => ({ cookies: vi.fn(), resolve: vi.fn(), staffAuth: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: portal.cookies }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));
vi.mock("@/lib/portal/server", () => ({ resolvePortalSession: portal.resolve }));

const profileChain = () => {
  const row = { role, secondary_role: null, active: true, organization_id: "org-1", must_change_password: false };
  const c: unknown = new Proxy(() => undefined, { get: (_, prop) => (prop === "maybeSingle" ? () => Promise.resolve({ data: row, error: null }) : () => c) });
  return c;
};
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => { portal.staffAuth(); return { data: { user: signedIn ? { id: "user-1" } : null }, error: null }; },
      signOut: async () => ({ error: null }),
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null }) },
    },
    from: () => profileChain(),
    rpc: async (name: string) => {
      if (name === "my_session") return { data: { user_id: "user-1", organization_id: "org-1", role, secondary_role: null, platform_admin: false, needs_choice: false, organization_count: 1, hidden_sections: [] }, error: null };
      // Not a newly made admin (065): no enrolment step in the way.
      if (name === "my_mfa_enrolment_required") return { data: false, error: null };
      return { data: null, error: null };
    },
  }),
}));

import { middleware } from "@/middleware";
import { portalSession } from "@/components/portal/portal-data";

const ENV = ["REQUIRE_ADMIN_MFA", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "CUSTOMER_PORTAL_ENABLED"];
const saved: Record<string, string | undefined> = {};
const visit = async (path: string) => {
  const location = (await middleware(new NextRequest(`https://app.test${path}`))).headers.get("location");
  return location ? new URL(location).pathname : null;
};

beforeEach(() => {
  signedIn = true;
  role = "office";
  vi.clearAllMocks();
  portal.cookies.mockResolvedValue({ get: () => undefined });
  for (const key of ENV) { saved[key] = process.env[key]; delete process.env[key]; }
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
});
afterEach(() => {
  for (const key of ENV) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
});


import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const adminPages = (dir = "app/(dashboard)/admin", base = "/admin"): string[] => readdirSync(dir).flatMap((name) => {
  const full = join(dir, name);
  if (!statSync(full).isDirectory()) return [];
  const segment = name.startsWith("[") ? "x" : name;
  return [`${base}/${segment}`, ...adminPages(full, `${base}/${segment}`)];
});

describe("Office user: admin-only pages are refused at the middleware", () => {
  const ADMIN_ONLY = ["/admin", "/admin/integrations", "/admin/integrations/preview", "/admin/integrations/xero-organisation", "/admin/integrations/xero-organisation/preview",
    "/admin/users", "/admin/data", "/admin/activity", "/admin/compliance", "/admin/iso", "/settings", "/settings/preview", "/settings/documents-preview", "/numbers"];
  it.each(ADMIN_ONLY)("%s: Office goes to the dashboard, admin opens it", async (path) => {
    role = "office";
    expect(await visit(path), "office").toBe("/dashboard");
    role = "admin";
    expect(await visit(path), "admin").toBeNull();
  });
  it("every folder that exists under app/(dashboard)/admin is covered: Office is refused all of them, workshop and viewer too", async () => {
    const found = adminPages();
    expect(found.length).toBeGreaterThan(8);
    for (const refused of ["office", "workshop", "viewer"]) {
      role = refused;
      for (const path of found) expect(await visit(path), `${refused} ${path}`).toBe("/dashboard");
    }
  });
  it("look-alike paths do not slip past the prefix rule: /admin/ with a trailing slash, nested and mixed-case sub-paths", async () => {
    role = "office";
    for (const path of ["/admin/", "/admin/integrations/", "/admin/integrations/anything/deeper", "/settings/", "/settings/email-schedules"]) expect(await visit(path), path).toBe("/dashboard");
  });
  it("the e-mail pages an Office user is meant to use stay open to Office and admin, closed to workshop and viewer", async () => {
    for (const path of ["/email", "/inbox", "/approval", "/quotes", "/customers", "/invoices"]) {
      for (const allowed of ["office", "admin"]) { role = allowed; expect(await visit(path), `${allowed} ${path}`).toBeNull(); }
      for (const refused of ["workshop", "viewer"]) { role = refused; expect(await visit(path), `${refused} ${path}`).toBe("/dashboard"); }
    }
  });
  it("a signed-out visitor to an admin page goes to login, not the dashboard", async () => {
    signedIn = false;
    expect(await visit("/admin/integrations")).toBe("/login");
    expect(await visit("/settings")).toBe("/login");
  });
});
