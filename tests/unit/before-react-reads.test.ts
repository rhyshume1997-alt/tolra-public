// @vitest-environment jsdom
/**
 * BOUNDARY (tests, module 7, Shell, and module 1, Sign-in): the questions that go out before React starts (instrumentation-client.ts), beside the frame
 * that asks them too (components/dashboard-shell.tsx, with lib/use-user.ts, lib/opening-check.ts and lib/confirmed-reads.ts as the app runs them).
 * Every load is a fresh copy of the app's code, as a refresh is.
 * Proves: one page load sends each question once, whichever of the two comes first and however late the other is; a read that waits for its page is not
 * stopped by the late one; nothing is on the screen before the person is confirmed; on the pages without a read of their own (sign-in, second step,
 * choice of view, portal) nothing is fetched or asked; the rows are those of the address with its filter, and none are asked for past the idle limit or
 * when this device doesn't know the view or the company; and a failure in that file stays in it.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  log: [] as string[],
  asked: [] as AbortSignal[],
  filters: [] as string[],
  confirmed: undefined as Promise<void> | undefined,
  user: { id: "ann" } as unknown,
}));
vi.mock("@/lib/supabase", () => {
  const profile = { id: "ann", email: "ann@example.test", full_name: "Ann Example", role: "admin", secondary_role: null, organization_id: "co-a", active: true };
  const c = { select: () => c, eq: () => c, single: async () => { h.log.push("profile"); return { data: profile, error: null }; }, maybeSingle: async () => ({ data: profile, error: null }) };
  return {
    isSupabaseConfigured: true,
    supabase: {
      auth: {
        getUser: async () => { h.log.push("getUser"); await h.confirmed; return { data: { user: h.user }, error: null }; },
        getSession: async () => ({ data: { session: { user: { id: "ann" }, access_token: "t1" } }, error: null }),
        signOut: async () => ({ error: null }),
      },
      from: () => c,
      rpc: async (name: string) => {
        h.log.push(name);
        if (name !== "my_session") return { data: [], error: null };
        return { data: { user_id: "ann", organization_id: "co-a", organization_name: "Example A Ltd", role: "admin", secondary_role: null, hidden_sections: [], platform_admin: false, needs_choice: false, organization_count: 1, support: false, read_only: false }, error: null };
      },
    },
  };
});
vi.mock("@/lib/early-read-pages", () => ({
  EARLY_READ_PAGES: {
    "/jobs": async () => ({
      question: () => "jobs",
      ask: (visit: { params: URLSearchParams }, signal: AbortSignal) => { h.log.push("rows"); h.asked.push(signal); h.filters.push(visit.params.toString()); return { rows: "EXAMPLE-ROW", answer: Promise.resolve("EXAMPLE-ROW") }; },
    }),
  },
}));
const router = vi.hoisted(() => ({ replace: () => undefined, push: () => undefined, refresh: () => undefined, prefetch: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/jobs", useSearchParams: () => new URLSearchParams() }));
const nothing = vi.hoisted(() => (name: string) => () => ({ [name]: () => null }));
vi.mock("@/components/company-setup-guide", nothing("CompanySetupGuide"));
vi.mock("@/components/display-name", nothing("DisplayNamePrompt"));
vi.mock("@/components/issues/raise-issue-button", nothing("RaiseIssueButton"));
vi.mock("@/components/offline-banner", nothing("OfflineBanner"));
vi.mock("@/components/quick-search", nothing("QuickSearch"));
vi.mock("@/components/sidebar", nothing("Sidebar"));
vi.mock("@/components/support-banner", nothing("SupportBanner"));
vi.mock("@/components/theme-colour", nothing("ThemeColour"));
vi.mock("@/components/tooly/tooly-float", nothing("ToolyFloat"));
vi.mock("@/components/tooly/tour/tour-host", nothing("AdminTour"));
vi.mock("@/components/topbar", nothing("Topbar"));
vi.mock("@/components/ui/ui-v2-skin", nothing("UiV2Skin"));
vi.mock("@/lib/branding", async (original) => ({ ...(await original<object>()), rememberBrand: async () => undefined }));
vi.mock("@/lib/inbox-auto-check", () => ({ runsInboxCheck: () => false, useInboxAutoCheck: () => undefined }));

const ONCE_EACH = ["getUser", "my_organizations", "my_session", "profile", "rows"];
const lost = vi.fn();
let root: Root | null = null;
const flush = async () => { for (let i = 0; i < 15; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
const at = (pathname: string, search = "") => Object.defineProperty(window, "location", { configurable: true, value: { assign: vi.fn(), pathname, search, hash: "", href: `https://app.example.test${pathname}${search}` } });
/** The file runs, and whatever it fetches has come in. */
const beforeReact = async () => { await import("@/instrumentation-client"); await vi.dynamicImportSettled(); await flush(); };
/** The frame's code is here, and React draws it round a page that has not taken its rows yet. */
async function drawFrame() {
  const store = await import("@/lib/offline/store");
  store.setOfflineBackend(store.memoryBackend(new Map()));
  const { DashboardShell } = await import("@/components/dashboard-shell");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root!.render(createElement(DashboardShell, null as never, createElement("p", null, "the page"))); await flush(); });
}
const pageTakes = async () => (await import("@/lib/confirmed-reads")).takePageRead("/jobs", "co-a:ann", "jobs");

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h, { log: [], asked: [], filters: [], confirmed: undefined, user: { id: "ann" } });
  vi.resetModules();
  document.body.innerHTML = "";
  window.localStorage.clear();
  window.localStorage.setItem("quoteflow-org-settings:last-org:ann", "co-a");
  window.localStorage.setItem("active-role", "admin");
  at("/jobs");
  lost.mockReset();
  process.on("unhandledRejection", lost);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  process.off("unhandledRejection", lost);
  vi.doUnmock("@/lib/confirmed-reads");
  vi.restoreAllMocks();
});

describe("a page opened by its address", () => {
  it("everything is asked for before the frame's code is here, once each, and the page gets those rows", async () => {
    await beforeReact();
    expect([...h.log].sort()).toEqual(ONCE_EACH);
    await drawFrame();
    expect([...h.log].sort()).toEqual(ONCE_EACH);
    expect(document.querySelector("main")?.textContent).toBe("the page");
    expect(await pageTakes()).toMatchObject({ rows: "EXAMPLE-ROW" });
    expect(h.asked[0].aborted).toBe(false);
  });

  it("nothing is on the screen, or given to the page, until the person is confirmed", async () => {
    let confirm!: () => void;
    h.confirmed = new Promise((resolve) => { confirm = resolve; });
    await beforeReact();
    // The questions are out, the auth server has not answered.
    expect(h.log).toContain("getUser");
    expect(document.body.textContent).toBe("");
    await drawFrame();
    expect(document.querySelector("main")).toBeNull();
    expect(document.querySelector('[data-testid="shell-loading"]')).not.toBeNull();
    await act(async () => { confirm(); await flush(); });
    expect(document.querySelector("main")?.textContent).toBe("the page");
    expect([...h.log].sort()).toEqual(ONCE_EACH);
  });

  it("another person than the device expected: the rows are stopped and the page is given nothing", async () => {
    h.user = { id: "bob" };
    await beforeReact();
    expect(h.asked).toHaveLength(1);
    await drawFrame();
    expect(h.asked[0].aborted).toBe(true);
    expect(await pageTakes()).toBeNull();
    expect(document.querySelector("main")).toBeNull();
  });
});

describe("what is asked before React starts", () => {
  it("the rows are the ones of the address as it stands, its filter included", async () => {
    at("/jobs", "?status=late");
    await beforeReact();
    expect(h.filters).toEqual(["status=late"]);
  });

  it.each([
    ["this device was left past its idle limit", () => window.localStorage.setItem("tolra-last-active", String(Date.now() - 13 * 60 * 60 * 1000))],
    ["this device doesn't know the view last worked in", () => window.localStorage.removeItem("active-role")],
    ["this device doesn't know the company last worked in", () => window.localStorage.removeItem("quoteflow-org-settings:last-org:ann")],
  ])("%s: only who the person is, no rows", async (_what, make) => {
    make();
    await beforeReact();
    expect([...h.log].sort()).toEqual(ONCE_EACH.filter((question) => question !== "rows"));
  });
});

describe("the file that runs before React comes last, its code not being on the device yet", () => {
  it("after the load of the person has taken the questions: nothing is asked again", async () => {
    let confirm!: () => void;
    h.confirmed = new Promise((resolve) => { confirm = resolve; });
    await drawFrame();
    await beforeReact();
    await act(async () => { confirm(); await flush(); });
    expect([...h.log].sort()).toEqual(ONCE_EACH);
    expect(await pageTakes()).toMatchObject({ rows: "EXAMPLE-ROW" });
  });

  it("after the rows were let go, with the page still to take them: they are neither stopped nor asked for again", async () => {
    await drawFrame();
    expect(document.querySelector("main")).not.toBeNull();
    await beforeReact();
    expect([...h.log].sort()).toEqual(ONCE_EACH);
    expect(h.asked[0].aborted).toBe(false);
    expect(await pageTakes()).toMatchObject({ rows: "EXAMPLE-ROW" });
  });
});

describe("a page without a read of its own", () => {
  it.each(["/", "/login", "/mfa", "/select-role", "/choose-company", "/portal", "/portal/jobs", "/privacy", "/platform", "/settings", "/jobs/example"])("%s: nothing is fetched and nothing is asked", async (address) => {
    at(address);
    const fetched = vi.fn();
    vi.doMock("@/lib/confirmed-reads", () => { fetched(); return { openDocumentAhead: fetched }; });
    await beforeReact();
    expect(fetched).not.toHaveBeenCalled();
    expect(h.log).toEqual([]);
  });

  it("the same file does fetch that code on a page that has one", async () => {
    const fetched = vi.fn();
    vi.doMock("@/lib/confirmed-reads", () => { fetched(); return { openDocumentAhead: fetched }; });
    await beforeReact();
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});

describe("a failure in the file that runs before React", () => {
  it.each([
    ["its code can't be fetched", () => vi.doMock("@/lib/confirmed-reads", () => { throw new Error("Loading chunk 1 failed"); })],
    ["asking fails", () => vi.doMock("@/lib/confirmed-reads", () => ({ openDocumentAhead: () => { throw new Error("no"); } }))],
    ["the address can't be read", () => Object.defineProperty(window, "location", { configurable: true, get: () => { throw new Error("no"); } })],
  ])("%s: the app starts all the same, and nobody is told of an error", async (_what, make) => {
    make();
    await expect(beforeReact()).resolves.toBeUndefined();
    expect(lost).not.toHaveBeenCalled();
  });

  it("the frame then asks by itself", async () => {
    vi.doMock("@/lib/confirmed-reads", () => { throw new Error("Loading chunk 1 failed"); });
    await beforeReact();
    expect(h.log).toEqual([]);
    vi.doUnmock("@/lib/confirmed-reads");
    await drawFrame();
    expect([...h.log].sort()).toEqual(ONCE_EACH);
    expect(document.querySelector("main")?.textContent).toBe("the page");
  });
});
