// A verified opening document can preview columns. Only a matching, writable browser session may offer Apply.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { OpeningSettings } from "@/components/dashboard/opening-settings";

const counts = { userId: "staff", orgId: "org", canPick: true as const, rfqs: 1, jobs: 2, quotes: 3 };
const session = { user_id: "staff", organization_id: "org", role: "office", hidden_sections: [], support: false, read_only: false };
const confirmed = { userId: "staff", organizationId: "org" };
const settings = { loaded: true, localOnly: false, hiddenColumns: { dashboard: [] as string[] } };
vi.mock("@/lib/use-user", () => ({
  useUser: () => ({ user: { id: "staff" }, profile: { active: true, organization_id: "org" }, session, activeRole: "office" }),
}));
vi.mock("@/lib/org-settings", () => ({
  useConfirmedCompanyNavigation: () => confirmed, useOrgSettings: () => settings, saveOrgSettings: vi.fn(),
}));

it("keeps Apply out of the initial HTML and rechecks the active company, session and columns at handoff", () => {
  const markup = (loading = false) => renderToStaticMarkup(createElement(OpeningSettings, { counts, loading }));
  expect(markup(true)).toContain('name="open-quotes"');
  expect(markup(true)).not.toContain(">Apply<");
  expect(markup()).toContain(">Apply<");
  for (const [source, patch] of [
    [session, { organization_id: "other" }], [session, { user_id: "other" }],
    [session, { support: true }], [session, { read_only: true }],
    [confirmed, { organizationId: "other" }], [confirmed, { userId: "other" }],
    [settings, { loaded: false }], [settings, { localOnly: true }],
    [settings, { hiddenColumns: { dashboard: ["open-jobs"] } }],
  ] as const) {
    const original = { ...source };
    Object.assign(source, patch);
    expect(markup()).not.toContain(">Apply<");
    Object.assign(source, original);
  }
});
