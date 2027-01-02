// Synthetic cookie-bound document reads. A hint cannot authorize another person, company or role.
import { describe, expect, it, vi } from "vitest";
import { readDashboardInitial } from "@/lib/server/dashboard-opening";

const client = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/auth", () => ({ createSupabaseServerClient: client }));

const hint = JSON.stringify(["/settings", "staff", "org", "admin"]);
function setup(current = "org") {
  const profile = { id: "staff", active: true, must_change_password: false, email: "office@example.test" };
  const session = { user_id: "staff", organization_count: 1, organization_id: "org", role: "admin", secondary_role: null, support: false,
    read_only: false, platform_admin: false, needs_choice: false, hidden_sections: [] };
  const settings = { organization_id: "org", company_profile: { bankDetails: "private-bank" }, hidden_columns: {}, hidden_nav: ["reports"] };
  const orgs = [{ organization_id: "org", is_current: true, role: "admin", name: "Company", slug: "company" }];
  const getUser = vi.fn(async () => ({ data: { user: { id: "staff", user_metadata: { other: "private-metadata" } } } }));
  client.mockResolvedValue({
    auth: { getUser, getSession: async () => ({ data: { session: { access_token: "fixture-token", user: { id: "staff" } } } }) },
    rpc: (name: string) => ({ data: name === "my_session" ? session : name === "current_user_organization_id" ? current : orgs }),
    from: () => {
      const query = { select: () => query, eq: () => query, single: () => ({ data: profile }), maybeSingle: () => ({ data: settings }) };
      return query;
    },
  });
  return { session, settings, profile, orgs, getUser };
}

describe("server dashboard document", () => {
  it("projects only approved user and display fields", async () => {
    const { getUser } = setup();
    const initial = await readDashboardInitial(hint);
    expect(initial?.verifiedCompany).toBe("org");
    expect(initial?.profile.id).toBe("staff");
    expect(initial?.settings.hidden_nav).toEqual(["reports"]);
    expect(getUser).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(initial)).not.toMatch(/private-bank|fixture-token|private-metadata/);
  });

  it.each([{ organization_count: 2 }, { support: true }, { read_only: true }, { platform_admin: true }, { needs_choice: true },
    { hidden_sections: ["quotes"] }, { role: "viewer" }, { user_id: "other" }, { organization_id: "elsewhere" }])
  ("rejects inconsistent or restricted sessions %o", async change => {
    Object.assign(setup().session, change);
    expect(await readDashboardInitial(hint)).toBeNull();
  });

  it("rejects stale settings, changed membership and disabled accounts", async () => {
    setup("elsewhere");
    expect(await readDashboardInitial(hint)).toBeNull();
    setup().settings.organization_id = "other";
    expect(await readDashboardInitial(hint)).toBeNull();
    const { orgs } = setup();
    orgs.push({ ...orgs[0], organization_id: "another", is_current: false });
    expect(await readDashboardInitial(hint)).toBeNull();
    setup().orgs[0].is_current = false;
    expect(await readDashboardInitial(hint)).toBeNull();
    setup().profile.active = false;
    expect(await readDashboardInitial(hint)).toBeNull();
    setup().profile.must_change_password = true;
    expect(await readDashboardInitial(hint)).toBeNull();
  });
});
