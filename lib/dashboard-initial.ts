// One document's verified session. Never pass tokens, bank details or the full company row through React.
import type { User } from "@supabase/supabase-js";
import type { OrganizationOption } from "@/lib/use-user";
import type { SessionInfo } from "@/lib/session-info";
import type { UserProfile } from "@/types";

export type DashboardInitial = {
  user: User;
  profile: UserProfile;
  organizations: OrganizationOption[];
  session: SessionInfo;
  settings: { organization_id: string; hidden_nav: string[]; hidden_columns: Record<string, string[]> };
  /** Final server check for a single ordinary membership on this document only. */
  verifiedCompany?: string;
  tokenHash: string;
  path: string;
};

// Equality only: a changed/rotated token must take the normal fresh browser path.
export async function tokenHash(token: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}
