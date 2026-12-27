// Only an authenticated admin's first Settings document can receive its own editable contact fields.
// Never serialize the rest of company_profile (including bank details), cache a result or authorize a save here.
import { shellBrandFrom } from "@/lib/brand-pending";
import { createSupabaseServerClient } from "@/lib/server/auth";
import { readOpeningSettings } from "@/lib/server/dashboard-opening";

export type CompanyContact = {
  userId: string;
  orgId: string;
  fields: { name: string; documentName: string; phone: string; fax: string; email: string };
};

async function read(scope: string): Promise<CompanyContact | null> {
  const [client, verifier] = await Promise.all([createSupabaseServerClient(), createSupabaseServerClient()]);
  if (!client || !verifier) return null;
  // The middleware hint only limits when to attempt this. Independently verify the signed-in user,
  // second factor, live role and RLS row. Incomplete profiles use the ordinary Settings load.
  const [identity, assurance, live, role, row] = await Promise.all([
    verifier.auth.getUser(), client.auth.mfa.getAuthenticatorAssuranceLevel(), client.rpc("my_session"),
    client.rpc("has_org_role", { allowed_roles: ["admin"] }), readOpeningSettings(),
  ]);
  const userId = identity.data?.user?.id;
  const session = live.data;
  const orgId = session?.organization_id;
  if (identity.error || !userId || assurance.error || assurance.data?.currentLevel !== "aal2"
      || live.error || session?.user_id !== userId || typeof orgId !== "string" || !orgId
      || scope !== JSON.stringify([userId, orgId]) || role.error || role.data !== true
      || session.role !== "admin" || session.secondary_role !== null || session.support !== false
      || session.platform_admin !== false || session.read_only !== false || session.needs_choice !== false
      || !Array.isArray(session.hidden_sections) || session.hidden_sections.length
      || !row || row.error || row.data?.organization_id !== orgId) return null;
  const [profile, current] = await Promise.all([
    client.from("user_profiles").select("id,active,must_change_password").eq("id", userId).maybeSingle(),
    client.rpc("current_user_organization_id"),
  ]);
  if (current.error || current.data !== orgId || profile.error || profile.data?.id !== userId
      || profile.data.active !== true || profile.data.must_change_password !== false) return null;

  const data = row.data.company_profile;
  const brand = shellBrandFrom(orgId, data);
  if (!brand || !Array.isArray(data.addressLines) || !data.addressLines.every((v: unknown) => typeof v === "string")) return null;
  const text = (value: unknown) => typeof value === "string" ? value : "";
  return { userId, orgId, fields: { name: brand.name, documentName: text(data.documentName) || brand.name,
    phone: text(data.phone), fax: text(data.fax), email: text(data.email) } };
}

export async function readCompanyContact(scope: string): Promise<CompanyContact | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read(scope), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 450); })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
