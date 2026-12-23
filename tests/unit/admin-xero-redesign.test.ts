/** Confirm the Xero organisation route selection using a fixture identity and confirmed settings. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const feature: string[] = [];
  return {
    company: "alpha",
    loaded: true,
    localOnly: false,
    hiddenColumns: {},
    feature,
    hiddenNav: [...feature],
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/integrations/xero-organisation",
}));
vi.mock("@/lib/use-user", () => {
  const useUser = () => ({
    user: { id: "user" },
    profile: { id: "user", role: "admin", organization_id: state.company },
    activeRole: "admin",
    hiddenSections: [],
    loading: false,
    hasRole: (role: string) => role === "admin",
    hasAnyRole: (roles: string[]) => roles.includes("admin"),
  });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("@/lib/org-settings", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/org-settings")>(),
  useOrgSettings: () => state,
  useConfirmedCompanyNavigation: () => ({ organizationId: "alpha", userId: "user", hiddenNav: state.hiddenNav }),
}));

import Screen from "@/app/(dashboard)/admin/integrations/xero-organisation/page";

const render = () => renderToStaticMarkup(createElement(Screen));
const marker = 'data-testid="admin-xero-v2"';

beforeEach(() => {
  Object.assign(state, { company: "alpha", loaded: true, localOnly: false, hiddenNav: [...state.feature] });
});


it("an old opt-out marker is ignored: the company still gets the new design", () => {
  state.hiddenNav = [...state.feature, "ui-v2:off"];
  const page = render();
  expect(page).toContain(marker);
  state.hiddenNav = [...state.feature, "ui-admin-xero-v2:off"];
  expect(render()).toContain(marker);
});

it("an old opt-out marker is ignored in every company: the new design shows", () => {
  state.hiddenNav = [...state.feature, "ui-v2:off"];
  expect(render()).toContain(marker);
  state.company = "beta";
  expect(render()).toContain(marker);
});

it("renders the new view by default without any marker", () => {
  expect(render()).toContain(marker);
});


it("stays on the new view while settings are pending or failed (no old-look flash)", () => {
  state.loaded = false;
  expect(render()).toContain(marker);
  state.loaded = true;
  state.localOnly = true;
  expect(render()).toContain(marker);
});
