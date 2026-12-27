// Only live, verified admin contact fields may be present in the first private Settings document.
import { describe, expect, it, vi } from "vitest";
import { readCompanyContact } from "@/lib/server/company-contact";

const { client, settings } = vi.hoisted(() => ({ client: vi.fn(), settings: vi.fn() }));
vi.mock("@/lib/server/auth", () => ({ createSupabaseServerClient: client }));
vi.mock("@/lib/server/dashboard-opening", () => ({ readOpeningSettings: settings }));

const scope = JSON.stringify(["admin", "org"]);
function fixture() {
  const session = { user_id: "admin", organization_id: "org", role: "admin", secondary_role: null,
    read_only: false, support: false, platform_admin: false, needs_choice: false, hidden_sections: [] };
  const profile = { id: "admin", active: true, must_change_password: false };
  const role = { has_org_role: true, current_user_organization_id: "org", my_session: session };
  const assurance = { currentLevel: "aal2" };
  const query = { select: () => query, eq: () => query, maybeSingle: () => ({ data: profile }) };
  client.mockResolvedValue({
    auth: { getUser: () => ({ data: { user: { id: "admin" } } }), mfa: { getAuthenticatorAssuranceLevel: () => ({ data: assurance }) } },
    from: () => query, rpc: (key: keyof typeof role) => ({ data: role[key] }),
  });
  const row = { organization_id: "org", company_profile: { name: "Company", addressLines: ["A", "B"], vatRegistered: false, bankDetails: "private" } };
  settings.mockResolvedValue({ data: row });
  return { role, assurance, session, profile, row };
}

describe("Settings contact document", () => {
  it("exposes only the form fields, never the raw profile", async () => {
    fixture();
    expect(await readCompanyContact(scope)).toEqual({ userId: "admin", orgId: "org",
      fields: { name: "Company", documentName: "Company", phone: "", fax: "", email: "" } });
  });
  it.each([{ role: "office" }, { secondary_role: "admin" }, { read_only: true }, { support: true }, { support: undefined },
    { platform_admin: true }, { needs_choice: true }, { hidden_sections: ["settings"] }, { user_id: "other" }, { organization_id: "other" }])("rejects a mismatched session %j", async patch => {
    Object.assign(fixture().session, patch);
    expect(await readCompanyContact(scope)).toBeNull();
  });
  it("requires fresh identity, MFA, membership, active account and a matching company at completion", async () => {
    fixture();
    expect(await readCompanyContact('["other","org"]')).toBeNull();
    fixture().assurance.currentLevel = "aal1";
    expect(await readCompanyContact(scope)).toBeNull();
    fixture().role.has_org_role = false;
    expect(await readCompanyContact(scope)).toBeNull();
    fixture().profile.active = false;
    expect(await readCompanyContact(scope)).toBeNull();
    fixture().profile.must_change_password = true;
    expect(await readCompanyContact(scope)).toBeNull();
    fixture().row.organization_id = "wrong";
    expect(await readCompanyContact(scope)).toBeNull();
    fixture().role.current_user_organization_id = "changed";
    expect(await readCompanyContact(scope)).toBeNull();
    settings.mockRejectedValueOnce(new Error("unavailable"));
    expect(await readCompanyContact(scope)).toBeNull();
  });
});
