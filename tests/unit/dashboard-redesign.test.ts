/** Dashboard view selection for an active company and role, rendering the live route. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  company: "alpha",
  role: "admin",
  localOnly: false,
  loaded: true,
  hiddenNav: ["ui-dashboard-v2:on"],
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/use-user", () => ({
  useUser: () => ({ profile: { organization_id: state.company }, user: { id: "user" }, activeRole: state.role, loading: false, hiddenSections: [], hasAnyRole: (roles: string[]) => roles.includes(state.role), hasRole: (role: string) => role === state.role }),
}));
vi.mock("@/lib/org-settings", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/org-settings")>(),
  useOrgSettings: () => state,
  useConfirmedCompanyNavigation: () => ({ organizationId: "alpha", userId: "user", hiddenNav: state.hiddenNav }),
}));

import Screen from "@/app/(dashboard)/dashboard/page";

const render = () => renderToStaticMarkup(createElement(Screen));

beforeEach(() => {
  Object.assign(state, { company: "alpha", role: "admin", localOnly: false, loaded: true, hiddenNav: [] });
});

it("renders the legacy page when the company opts out", () => {
  state.hiddenNav = ["ui-v2:off"];
  expect(render()).toContain('<h1 class="page-title">Dashboard</h1>');
  state.hiddenNav = ["ui-dashboard-v2:off"];
  expect(render()).toContain('<h1 class="page-title">Dashboard</h1>');
});

it("renders the new view by default without any marker", () => {
  expect(render()).toContain('data-testid="dashboard-v2"');
});

it("isolates opt-out markers between companies", () => {
  state.hiddenNav = ["ui-v2:off"];
  expect(render()).toContain('<h1 class="page-title">Dashboard</h1>');
  state.company = "beta";
  expect(render()).toContain('data-testid="dashboard-v2"');
});

it("stays on the new view while settings are pending or failed (no old-look flash)", () => {
  state.loaded = false;
  expect(render()).toContain('data-testid="dashboard-v2"');
  state.loaded = true;
  state.localOnly = true;
  expect(render()).toContain('data-testid="dashboard-v2"');
});

it("uses the workshop sections without the owner overview", () => {
  state.role = "workshop";
  const page = render();
  expect(page).toContain('data-testid="dashboard-v2"');
  expect(page).toContain("Priority Jobs");
  expect(page).not.toContain('data-testid="overview-money"');
});
