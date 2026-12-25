// @vitest-environment jsdom
/**
 * BOUNDARY (tests, module 1, Sign-in, and module 7, Shell): the app opened again on a device whose last use is past the idle limit
 * (components/dashboard-shell.tsx with lib/use-user.ts, lib/use-idle-sign-out.ts and lib/confirmed-reads.ts, in the order the app mounts them: the
 * page inside the frame). Every load is a fresh copy of the app's code, as a refresh or a reopened tab is.
 * Proves: no page is mounted, no row is asked for or in the document at any moment, and the last-used time is not moved, until the sign-in page is
 * asked for, also from the choice of view and when the sign-out is never answered; inside the limit for the view worked in, the page opens with its rows and the time is left as it was.
 */
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const MIN = 60_000;
const h = vi.hoisted(() => ({
  asked: [] as Array<{ role: string | null; signal: AbortSignal }>,
  user: { id: "ann" } as unknown,
  userError: null as unknown,
  role: "workshop",
  support: false,
  signOut: undefined as Promise<void> | undefined,
  session: undefined as Promise<void> | undefined,
  signedOut: 0,
}));
vi.mock("@/lib/supabase", () => {
  const profile = () => ({ id: "ann", email: "ann@example.test", full_name: "Ann Example", role: h.role, secondary_role: null, organization_id: "co-a", active: true });
  const c = { select: () => c, eq: () => c, single: async () => ({ data: profile(), error: null }), maybeSingle: async () => ({ data: profile(), error: null }) };
  return {
    isSupabaseConfigured: true,
    supabase: {
      auth: {
        getUser: async () => ({ data: { user: h.user }, error: h.userError }),
        getSession: async () => ({ data: { session: { user: { id: "ann" }, access_token: "t1" } }, error: null }),
        signOut: async () => { h.signedOut += 1; await h.signOut; return { error: null }; },
      },
      from: () => c,
      rpc: async (name: string) => {
        if (name !== "my_session") return { data: [], error: null };
        await h.session;
        return { data: { user_id: "ann", organization_id: "co-a", organization_name: "Example A Ltd", role: h.role, secondary_role: null, hidden_sections: [], platform_admin: false, needs_choice: false, organization_count: 1, support: h.support, read_only: h.support }, error: null };
      },
    },
  };
});
const stand = vi.hoisted(() => ({
  question: () => "jobs",
  ask: ({ role }: { role: string | null }, signal: AbortSignal) => { h.asked.push({ role, signal }); return { rows: "EXAMPLE-ROW", answer: Promise.resolve("EXAMPLE-ROW") }; },
}));
vi.mock("@/lib/early-read-pages", () => ({
  EARLY_READ_PAGES: {
    "/jobs": async () => stand,
    "/dashboard": async () => stand,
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

const LAST = "tolra-last-active";
const assign = vi.fn();
let root: Root | null = null;
/** How often the page was drawn, and what it was given. */
let drawn: Array<string | null> = [];
/** Everything the document has held, change by change. */
let held: string[] = [];
let watch: MutationObserver;
let backend: unknown;
const lastUsed = () => window.localStorage.getItem(LAST);
const usedAgo = (minutes: number) => { const at = String(Date.now() - minutes * MIN); window.localStorage.setItem(LAST, at); return at; };
const flush = async () => { for (let i = 0; i < 15; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
const loading = () => document.querySelector('[data-testid="shell-loading"]') !== null;

/** The address is opened: new code, new memory; what the device keeps stays. */
async function open(role: string | null) {
  await act(async () => { root?.unmount(); });
  document.body.innerHTML = "";
  vi.resetModules();
  drawn = [];
  held = [];
  h.asked = [];
  if (role) window.localStorage.setItem("active-role", role); else window.localStorage.removeItem("active-role");
  const store = await import("@/lib/offline/store");
  backend ??= store.memoryBackend(new Map());
  store.setOfflineBackend(backend as Parameters<typeof store.setOfflineBackend>[0]);
  const { DashboardShell } = await import("@/components/dashboard-shell");
  const { takePageRead } = await import("@/lib/confirmed-reads");
  let given: string | null | undefined;
  /** As the pages do it: the read is taken in the first draw, and its rows are on the screen at once. */
  function Page() {
    if (given === undefined) given = (takePageRead("/jobs", "co-a:ann", "jobs") as { rows?: string } | null)?.rows ?? null;
    drawn.push(given);
    return createElement("p", null, given ?? "asks by itself");
  }
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root!.render(createElement(DashboardShell, null as never, createElement(Page))); await flush(); });
}
const sawNothing = () => {
  expect(drawn).toEqual([]);
  expect(document.querySelector("main")).toBeNull();
  expect(held.join(" ")).not.toMatch(/EXAMPLE-ROW|asks by itself/);
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h, { user: { id: "ann" }, userError: null, role: "workshop", support: false, signOut: undefined, session: undefined, signedOut: 0 });
  backend = undefined;
  watch = new MutationObserver(() => held.push(document.body.textContent ?? ""));
  assign.mockReset();
  Object.defineProperty(window, "location", { configurable: true, value: { assign, pathname: "/jobs", search: "", hash: "", href: "https://app.example.test/jobs" } });
  window.localStorage.clear();
  window.localStorage.setItem("quoteflow-org-settings:last-org:ann", "co-a");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  watch.disconnect();
  vi.restoreAllMocks();
});

describe("opened again past the idle limit", () => {
  it.each([
    ["workshop", 31, "/login?locked=1"],
    ["viewer", 60, "/login?locked=1"],
    ["office", 12 * 60 + 1, "/login?expired=1"],
    ["admin", 13 * 60, "/login?expired=1"],
  ])("%s, %i minutes after the last use: the sign-in page, and nothing before it", async (role, minutes, page) => {
    h.role = role;
    const at = usedAgo(minutes);
    let left!: () => void;
    h.signOut = new Promise((resolve) => { left = resolve; });
    await open(role);
    // The server has not answered the sign-out yet: the loading screen is still there, and the time is as it was.
    expect(h.signedOut).toBe(1);
    expect(loading()).toBe(true);
    expect(lastUsed()).toBe(at);
    expect(assign).not.toHaveBeenCalled();
    await act(async () => { left(); await flush(); });
    expect(assign.mock.calls).toEqual([[page]]);
    expect(h.signedOut).toBe(1);
    // Until the browser has left.
    expect(loading()).toBe(true);
    expect(h.asked).toHaveLength(0);
    sawNothing();
  });

  it("the view kept on this device is not the one the person works in: the limit is the one of their own view", async () => {
    usedAgo(60);
    await open("admin");
    expect(assign.mock.calls).toEqual([["/login?locked=1"]]);
    expect(h.asked.every((read) => read.signal.aborted)).toBe(true);
    sawNothing();
  });

  it("the limit passes while the person is being confirmed: what was on its way is stopped", async () => {
    usedAgo(1);
    let confirmed!: () => void;
    h.session = new Promise((resolve) => { confirmed = resolve; });
    await open("workshop");
    expect(h.asked).toHaveLength(1);
    usedAgo(31);
    await act(async () => { confirmed(); await flush(); });
    expect(h.asked[0].signal.aborted).toBe(true);
    expect(assign.mock.calls).toEqual([["/login?locked=1"]]);
    sawNothing();
  });

  it("in a support session, and without a connection", async () => {
    h.support = true;
    usedAgo(60);
    await open("workshop");
    expect(assign.mock.calls).toEqual([["/login?locked=1"]]);
    sawNothing();

    h.support = false;
    assign.mockReset();
    usedAgo(5);
    await open("workshop");
    expect(drawn.length).toBeGreaterThan(0);
    Object.assign(h, { user: null, userError: { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" } });
    usedAgo(60);
    await open("workshop");
    expect(assign.mock.calls).toEqual([["/login?locked=1"]]);
    sawNothing();
  });
});

describe("opened again inside the idle limit", () => {
  it.each([["workshop", 29], ["office", 60], ["admin", 11 * 60]])("%s, %i minutes after the last use: the page opens with its rows, and only real use moves the time", async (role, minutes) => {
    h.role = role;
    const at = usedAgo(minutes);
    await open(role);
    expect(assign).not.toHaveBeenCalled();
    expect(h.asked).toHaveLength(1);
    expect(document.querySelector("main")?.textContent).toBe("EXAMPLE-ROW");
    expect(lastUsed()).toBe(at);
    await act(async () => { window.dispatchEvent(new Event("pointerdown")); });
    expect(Number(lastUsed())).toBeGreaterThan(Number(at));
  });

  it("a first visit, with no time kept, opens and starts the clock", async () => {
    await open("workshop");
    expect(document.querySelector("main")?.textContent).toBe("EXAMPLE-ROW");
    expect(Date.now() - Number(lastUsed())).toBeLessThan(MIN);
  });

  it("opens from this device's copy of the person when there is no connection", async () => {
    usedAgo(5);
    await open("workshop");
    Object.assign(h, { user: null, userError: { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" } });
    const at = usedAgo(5);
    await open("workshop");
    expect(document.querySelector("main")?.textContent).toBe("asks by itself");
    expect(assign).not.toHaveBeenCalled();
    expect(lastUsed()).toBe(at);
  });

  it("left open past the limit, the next tap locks it, and does not count as use", async () => {
    usedAgo(5);
    await open("workshop");
    const at = usedAgo(31);
    let left!: () => void;
    h.signOut = new Promise((resolve) => { left = resolve; });
    await act(async () => { window.dispatchEvent(new Event("pointerdown")); window.dispatchEvent(new Event("pointerdown")); await flush(); });
    expect(lastUsed()).toBe(at);
    await act(async () => { left(); await flush(); });
    expect(assign.mock.calls).toEqual([["/login?locked=1"]]);
    expect(h.signedOut).toBe(1);
  });
});

describe("a sign-out the server never answers", () => {
  it("does not hold the device on the loading screen: the sign-in page opens after LOCK_WAIT_MS", async () => {
    usedAgo(60);
    h.signOut = new Promise(() => undefined);
    document.cookie = "sb-test-auth-token=t1; path=/";
    const later: Array<() => void> = [];
    const wait = window.setTimeout;
    // Only the lock's own wait is held here, to be let go by hand.
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, after?: number) => { if (after === 5_000) { later.push(run); return 0; } return wait(run, after); }) as typeof setTimeout);
    await open("workshop");
    expect([loading(), assign.mock.calls.length, later.length]).toEqual([true, 0, 1]);
    await act(async () => { later[0](); await flush(); });
    expect(assign.mock.calls).toEqual([["/login?locked=1"]]);
    expect(document.cookie).not.toContain("sb-test-auth-token");
    expect(lastUsed()).toBeNull();
    sawNothing();
  });
});

describe("a page that is open already", () => {
  it("stays on the screen while the person is signed out because their view, changed meanwhile, has a shorter limit", async () => {
    h.role = "office";
    usedAgo(1);
    await open("office");
    const page = document.querySelector("main p");
    expect(page).not.toBeNull();
    usedAgo(40);
    h.role = "workshop";
    h.signOut = new Promise(() => undefined);
    await act(async () => { window.dispatchEvent(new Event("focus")); await flush(); });
    expect(h.signedOut).toBe(1);
    expect(document.querySelector("main p")).toBe(page);
    expect(loading()).toBe(false);
  });
});

describe("the choice of view", () => {
  async function openChoice(role: string) {
    vi.resetModules();
    window.localStorage.setItem("active-role", role);
    const { UserProvider } = await import("@/lib/use-user");
    const { default: SelectRolePage } = await import("@/app/select-role/page");
    root = createRoot(document.body.appendChild(document.createElement("div")));
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    await act(async () => { root!.render(createElement(UserProvider, null, createElement(SelectRolePage))); await flush(); });
  }
  beforeEach(() => { h.role = "admin"; h.asked = []; held = []; document.body.innerHTML = ""; });

  it("past the limit of the view last worked in, the device locks: no choice is drawn and no figure is asked for", async () => {
    usedAgo(60);
    await openChoice("workshop");
    expect(assign.mock.calls).toEqual([["/login?locked=1"]]);
    expect(h.asked).toHaveLength(0);
    expect(held.join(" ")).not.toContain("Choose Your View");
  });

  it("inside that limit the choices are there, and the dashboard's figures are on their way", async () => {
    usedAgo(60);
    await openChoice("admin");
    expect(assign).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Choose Your View");
    expect(h.asked).toHaveLength(1);
  });
});

describe("the answer the frame draws by", () => {
  /** The rule by itself, inside a frame that is drawn again with whatever it is given. */
  async function frame() {
    vi.resetModules();
    const { useIdleSignOut } = await import("@/lib/use-idle-sign-out");
    const answers: boolean[] = [];
    function Frame({ role, enabled }: { role: string; enabled: boolean }) {
      const locked = useIdleSignOut(role, enabled);
      useEffect(() => { answers.push(locked); });
      return null;
    }
    root = createRoot(document.body.appendChild(document.createElement("div")));
    return { answers, draw: (role: string, enabled = true) => act(async () => { root!.render(createElement(Frame, { role, enabled })); await flush(); }) };
  }

  it("once locked it stays locked, also after the time has been forgotten and whatever becomes of the person or the view", async () => {
    const { answers, draw } = await frame();
    usedAgo(60);
    await draw("workshop", false);
    expect(answers).toEqual([false]);
    await draw("workshop");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(lastUsed()).toBeNull();
    await draw("office");
    await draw("viewer", false);
    await draw("workshop");
    expect(answers.slice(1).every(Boolean)).toBe(true);
    expect(answers.length).toBeGreaterThanOrEqual(5);
    expect([h.signedOut, assign.mock.calls.length]).toEqual([1, 1]);
  });

  it("the limit passes just after the draw: locked from then on, with one sign-out", async () => {
    const { answers, draw } = await frame();
    const start = Date.now();
    usedAgo(30);
    let looks = 0;
    // The first look is the one made while drawing.
    vi.spyOn(Date, "now").mockImplementation(() => (looks++ === 0 ? start : start + MIN));
    await draw("workshop");
    expect(answers[0]).toBe(false);
    expect(answers.at(-1)).toBe(true);
    expect([h.signedOut, assign.mock.calls.length]).toEqual([1, 1]);
  });
});
