// @vitest-environment jsdom
// Drive the real provider with synthetic sessions. A changed token or company must discard all boot data.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type DashboardInitial, tokenHash } from "@/lib/dashboard-initial";
import { UserProvider, useUser } from "@/lib/use-user";
import { parseSessionInfo } from "@/lib/session-info";
import { ACCESS_RECHECK_KEY } from "@/lib/offline/access";
import { setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend } from "@/lib/offline/store";
import { getOrgSettingsSnapshot, resetOrgSettings } from "@/lib/org-settings";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), getSession: vi.fn(), rpc: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true, supabase: { auth: { getUser: mocks.getUser, getSession: mocks.getSession }, rpc: mocks.rpc, from: mocks.from },
}));

const stored = (access_token: string) => ({ data: { session: { user: { id: "member" }, access_token } } });
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(performance, "now").mockReturnValue(900);
  window.history.replaceState(null, "", "/dashboard");
  setOfflineBackend(memoryBackend());
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
  mocks.getSession.mockResolvedValue(stored("original"));
  mocks.rpc.mockResolvedValue({ data: "tenant", error: null });
});
afterEach(() => {
  window.localStorage.removeItem(ACCESS_RECHECK_KEY);
  resetOrgSettings();
  setOfflineScope(null);
  setOfflineBackend(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(["verified", "notified", "multiple", "missing", "inactive", "demoted", "changed", "rotated", "expired", "switched"])("handles a %s document without trusting storage", async mode => {
  const initialData: DashboardInitial = {
    path: "/dashboard", tokenHash: await tokenHash("original"),
    user: { id: "member", aud: "authenticated", created_at: "", user_metadata: {}, app_metadata: {} },
    profile: { id: "member", role: "office", secondary_role: null, email: "office@example.test", full_name: "Office", active: true,
      organization_id: "tenant", organization: "Test", workshop_email: null },
    session: parseSessionInfo({ user_id: "member", organization_id: "tenant", role: "office" })!,
    organizations: [{ organization_id: "tenant", is_current: true, name: "Test", role: "office", slug: "test" }],
    settings: { organization_id: "tenant", hidden_nav: ["reports"], hidden_columns: {} },
  };
  if (mode !== "missing") {
    initialData.verifiedCompany = "tenant";
    initialData.session.organization_count = mode === "multiple" ? 2 : 1;
  }
  if (mode === "notified") window.localStorage.setItem(ACCESS_RECHECK_KEY, Date.now() + "-check");
  const accepted = mode === "verified";
  if (mode === "changed") mocks.getSession.mockResolvedValue(stored("new"));
  if (mode === "rotated") mocks.getSession.mockResolvedValueOnce(stored("original")).mockResolvedValue(stored("new"));
  if (mode === "expired") vi.mocked(performance.now).mockReturnValue(12_000);
  if (mode === "switched") initialData.profile.organization_id = "other";
  if (mode === "inactive") initialData.profile.active = false;
  if (mode === "demoted") initialData.organizations[0].role = "viewer";

  let seen: string | undefined;
  function Probe() {
    seen = useUser().profile?.id;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => { root.render(createElement(UserProvider, { initialData, children: createElement(Probe) })); });
    await act(async () => {
      await vi.waitFor(() => {
        if (accepted) expect(getOrgSettingsSnapshot().loaded).toBe(true);
        else expect(mocks.getUser).toHaveBeenCalled();
      });
    });
    if (accepted) {
      expect(seen).toBe("member");
      expect(mocks.getUser).not.toHaveBeenCalled();
      expect(mocks.rpc).not.toHaveBeenCalled();
      expect(mocks.from).not.toHaveBeenCalled();
      expect(getOrgSettingsSnapshot().hiddenNav).toEqual(["reports"]);
    } else {
      expect(seen).toBeUndefined();
      expect(mocks.getUser).toHaveBeenCalledOnce();
      expect(getOrgSettingsSnapshot().loaded).toBe(false);
    }
  } finally {
    await act(async () => root.unmount());
  }
});
