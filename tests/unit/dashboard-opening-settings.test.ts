// A verified opening document can preview columns. Only a matching, writable browser session may offer Apply.
import { runInNewContext } from "node:vm";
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

// Run the actual static document script without a browser or any credentials.
function runOpeningScript(answer: unknown, stall = false) {
  const markup = renderToStaticMarkup(createElement(OpeningSettings, { counts, loading: true }));
  const script = markup.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error("Missing opening script");
  const button = { form: {}, dataset: { user: "staff", org: "org" }, isConnected: true, disabled: true };
  const fetch = vi.fn(async (_url: string, options: RequestInit) => {
    if (stall) return new Promise((_resolve, reject) => options.signal?.addEventListener("abort", () => reject(new Error("timeout"))));
    return { ok: Boolean(answer), json: async () => answer };
  });
  runInNewContext(script, { document: { currentScript: { previousElementSibling: button } }, fetch, AbortController,
    performance: { mark: vi.fn() }, clearTimeout, setTimeout });
  return { button, fetch };
}

it("does not retry a refusal or enable Apply on a mismatched scope", async () => {
  for (const answer of [null, {}, { userId: "staff", orgId: "other" }, { userId: "other", orgId: "org" }]) {
    const { button, fetch } = runOpeningScript(answer);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
  }
});

it("recovers once from a stalled preload with a separate verified GET, never a write", async () => {
  vi.useFakeTimers();
  try {
    const { button, fetch } = runOpeningScript(null, true);
    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ userId: "staff", orgId: "org" }) });
    await vi.advanceTimersByTimeAsync(1499);
    expect(button.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method ?? "GET"])).toEqual([
      ["/dashboard/columns", "GET"], ["/dashboard/columns?recheck=1", "GET"],
    ]);
    expect(button.disabled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("stays disabled after a second stall or a detached document", async () => {
  vi.useFakeTimers();
  try {
    for (const connected of [true, false]) {
      const { button, fetch } = runOpeningScript(null, true);
      button.isConnected = connected;
      await vi.advanceTimersByTimeAsync(10000);
      expect(fetch).toHaveBeenCalledTimes(connected ? 2 : 1);
      expect(button.disabled).toBe(true);
    }
  } finally {
    vi.useRealTimers();
  }
});
