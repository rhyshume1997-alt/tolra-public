/** Approval Queue view selection for an active company and role, rendering the live route. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  company: "alpha",
  role: "admin",
  localOnly: false,
  loaded: true,
  hiddenNav: [] as string[],
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/use-user", () => ({
  useUser: () => ({ profile: { organization_id: state.company }, user: { id: "user" }, activeRole: state.role, loading: false, hasAnyRole: (roles: string[]) => roles.includes(state.role), hasRole: (role: string) => role === state.role }),
}));
vi.mock("@/lib/org-settings", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/org-settings")>(),
  useOrgSettings: () => state,
  useConfirmedCompanyNavigation: () => ({ organizationId: "alpha", userId: "user", hiddenNav: state.hiddenNav }),
}));

import Screen from "@/app/(dashboard)/approval/page";

const render = () => renderToStaticMarkup(createElement(Screen));

beforeEach(() => {
  Object.assign(state, { company: "alpha", role: "admin", localOnly: false, loaded: true, hiddenNav: [] });
});

it("renders the legacy page when the company opts out", () => {
  state.hiddenNav = ["ui-v2:off"];
  expect(render()).toContain('<h1 class="page-title">Ready to Send / Needs Approval</h1>');
  state.hiddenNav = ["ui-approval-v2:off"];
  expect(render()).toContain('<h1 class="page-title">Ready to Send / Needs Approval</h1>');
});

it("renders the new view by default without any marker", () => {
  expect(render()).toContain('data-testid="approval-v2"');
});

it("isolates opt-out markers between companies", () => {
  state.hiddenNav = ["ui-v2:off"];
  expect(render()).toContain('<h1 class="page-title">Ready to Send / Needs Approval</h1>');
  state.company = "beta";
  expect(render()).toContain('data-testid="approval-v2"');
});

it("stays on the new view while settings are pending or failed (no old-look flash)", () => {
  state.loaded = false;
  expect(render()).toContain('data-testid="approval-v2"');
  state.loaded = true;
  state.localOnly = true;
  expect(render()).toContain('data-testid="approval-v2"');
});

it("retains the role gate when enabled", () => {
  state.role = "workshop";
  expect(render()).toContain("Access Denied");
  expect(render()).not.toContain('data-testid="approval-v2"');
});
