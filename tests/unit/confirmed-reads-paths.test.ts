// @vitest-environment jsdom
/**
 * BOUNDARY (tests, module 1, Sign-in): what becomes of the answers that arrive before the person is confirmed, on every way a load of the person can
 * end (lib/use-user.ts with lib/opening-check.ts and lib/confirmed-reads.ts, as the app runs them).
 * Proves: the person and the page's rows are asked for together; nothing of either is on the screen, or in the page's hands, until the auth server,
 * the profile row and the session have all answered for the person and company they were asked for; on every other way out the rows are stopped and
 * the page is given nothing.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Asked = { orgId: string; role: string | null; signal: AbortSignal };
const h = vi.hoisted(() => ({
  log: [] as string[],
  asked: [] as Asked[],
  user: null as unknown,
  userError: null as unknown,
  profile: {} as Record<string, unknown>,
  session: {} as Record<string, unknown>,
  stored: { user: { id: "ann" }, access_token: "t1" } as { user: { id: string }; access_token: string } | null,
  gates: {} as Record<string, Promise<void> | undefined>,
}));
const gated = async <T,>(name: string, value: () => T): Promise<T> => { h.log.push(name); await h.gates[name]; return value(); };

vi.mock("@/lib/supabase", () => {
  const table = () => {
    const c = {
      select: () => c, eq: () => c,
      single: () => gated("profile", () => ({ data: h.profile, error: null })),
      maybeSingle: async () => ({ data: h.profile, error: null }),
    };
    return c;
  };
  return {
    isSupabaseConfigured: true,
    supabase: {
      auth: {
        getUser: () => gated("getUser", () => ({ data: { user: h.user }, error: h.userError })),
        getSession: async () => ({ data: { session: h.stored }, error: null }),
        signOut: async () => ({ error: null }),
      },
      from: table,
      rpc: (name: string) => gated(name, () => ({ data: name === "my_session" ? h.session : [], error: null })),
    },
  };
});
vi.mock("@/lib/early-read-pages", () => ({
  EARLY_READ_PAGES: {
    "/dashboard": async () => ({
      question: () => "figures",
      ask: ({ orgId, role }: { orgId: string; role: string | null }, signal: AbortSignal) => { h.log.push("rows"); h.asked.push({ orgId, role, signal }); return { answer: Promise.resolve("rows") }; },
    }),
  },
}));

import { ORGANIZATION_SWITCH_KEY, sessionEnding } from "@/lib/access-recheck";
import { dropConfirmedReads, openPageAhead, settleConfirmedReads, startConfirmedRead, takePageRead } from "@/lib/confirmed-reads";
import { invalidateConfirmedUser } from "@/lib/confirmed-user";
import { forgetPerson } from "@/lib/forget-person";
import { confirmOfflineAccess } from "@/lib/offline/access";
import { setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend, setSupportSession } from "@/lib/offline/store";
import { setPageCompany } from "@/lib/page-company";
import { LAST_ACTIVE_KEY } from "@/lib/session-policy";
import { useIdleSignOut } from "@/lib/use-idle-sign-out";
import { UserProvider, useUser } from "@/lib/use-user";

const assign = vi.fn();
let root: Root | null = null;
/** Every state a consumer of the person has been drawn in. */
let seen: Array<{ loading: boolean; name: string | null; org: string | null }> = [];
/** What a page gets that is drawn once the person is known, exactly as the pages do it. */
let page: { given: unknown } | null = null;
let leave: ReturnType<typeof useUser>["signOut"] | null = null;

function Page() {
  if (!page) page = { given: takePageRead("/dashboard", "co-a:ann", "figures") };
  return null;
}
function Frame() {
  const { loading, profile, signOut } = useUser();
  leave = signOut;
  seen.push({ loading, name: profile?.full_name ?? null, org: profile?.organization_id ?? null });
  return !loading && profile ? createElement(Page) : null;
}
const flush = async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
/** The page is loaded at the dashboard on a device where Ann last worked in company A as an admin. */
async function load() {
  openPageAhead("/dashboard", "admin");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root!.render(createElement(UserProvider, null, createElement(Frame))); await flush(); });
}
const session = (extra: Record<string, unknown> = {}) => ({ user_id: "ann", organization_id: "co-a", organization_name: "Example A Ltd", role: "admin", secondary_role: null, hidden_sections: [], platform_admin: false, needs_choice: false, organization_count: 1, ...extra });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h, { log: [], asked: [], user: { id: "ann" }, userError: null, session: session(), stored: { user: { id: "ann" }, access_token: "t1" }, gates: {},
    profile: { id: "ann", email: "ann@example.test", full_name: "Ann Example", role: "admin", secondary_role: null, organization_id: "co-a", active: true } });
  seen = [];
  page = null;
  assign.mockReset();
  vi.stubGlobal("location", { assign, pathname: "/dashboard" });
  Object.defineProperty(window, "location", { configurable: true, value: { assign, pathname: "/dashboard", search: "" } });
  window.localStorage.clear();
  // Forgotten first: it also clears what the test before left on the device, this person's last company included.
  forgetPerson();
  window.localStorage.setItem("quoteflow-org-settings:last-org:ann", "co-a");
  window.localStorage.setItem("active-role", "admin");
  setPageCompany(null);
  confirmOfflineAccess("ann");
  setSupportSession(false);
  sessionEnding.value = false;
  setOfflineBackend(memoryBackend(new Map()));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  document.body.innerHTML = "";
  dropConfirmedReads();
  invalidateConfirmedUser();
  setOfflineScope(null);
  setOfflineBackend(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a page opened by its address", () => {
  it("asks for the person and for its own rows together, once each, and gives the page its rows", async () => {
    await load();
    expect(h.log.slice(0, 5).sort()).toEqual(["getUser", "my_organizations", "my_session", "profile", "rows"]);
    expect(h.log.filter((line) => line === "getUser")).toHaveLength(1);
    expect(h.asked).toMatchObject([{ orgId: "co-a", role: "admin" }]);
    expect(seen.at(-1)).toEqual({ loading: false, name: "Ann Example", org: "co-a" });
    expect(page?.given).not.toBeNull();
    expect(h.asked[0].signal.aborted).toBe(false);
  });

  it.each(["getUser", "profile", "my_organizations", "my_session"])("shows and gives nothing while %s has not answered, however quick the rest was", async (slow) => {
    let answers!: () => void;
    h.gates[slow] = new Promise((resolve) => { answers = resolve; });
    await load();
    expect(h.asked).toHaveLength(1);
    expect(seen.every((state) => state.loading && state.name === null && state.org === null)).toBe(true);
    expect(takePageRead("/dashboard", "co-a:ann", "figures")).toBeNull();
    page = null;
    await act(async () => { answers(); await flush(); });
    expect(seen.at(-1)).toMatchObject({ loading: false, name: "Ann Example" });
  });
});

describe("the rows are stopped and given to nobody when", () => {
  /** `meanwhile`: what happens after the questions have gone out and before the session has answered. */
  const cases: Array<[string, () => void, { sent?: string; shown?: string; meanwhile?: () => void }]> = [
    ["the account is switched off", () => { h.profile = { ...h.profile, active: false }; }, { sent: "/login?disabled=1" }],
    ["the person was removed from the company", () => { h.session = session({ organization_id: null, role: null }); }, { sent: "/login?disabled=1" }],
    ["a company is still to be chosen", () => { h.session = session({ organization_id: null, role: null, needs_choice: true, organization_count: 2 }); }, { sent: "/choose-company" }],
    ["the platform owner has not picked a company", () => { h.session = session({ organization_id: null, role: null, platform_admin: true }); }, { sent: "/platform" }],
    ["the session has ended", () => { h.user = null; h.userError = { name: "AuthSessionMissingError", status: 400 }; }, {}],
    ["the auth server refuses the session", () => { h.user = null; h.userError = { name: "AuthApiError", status: 403 }; }, {}],
    ["the auth server can't be reached and the device keeps no copy", () => { h.user = null; h.userError = { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" }; }, {}],
    ["the auth server names another person", () => { h.user = { id: "bob" }; }, {}],
    ["the session is another person's", () => { h.session = session({ user_id: "bob" }); }, {}],
    ["the session is in another company", () => { h.session = session({ organization_id: "co-b", organization_name: "Example B Ltd" }); }, { shown: "co-b" }],
    ["it is a support session", () => { h.session = session({ support: true, read_only: true }); }, { shown: "co-a" }],
    ["the person no longer has that view", () => { h.profile = { ...h.profile, role: "office" }; h.session = session({ role: "office" }); }, { shown: "co-a" }],
    ["another tab has just switched away from the company", () => undefined, { shown: "co-a", meanwhile: () => window.localStorage.setItem(ORGANIZATION_SWITCH_KEY, JSON.stringify({ at: Date.now(), leaving: "co-a" })) }],
  ];
  it.each(cases)("%s", async (_what, make, { sent, shown, meanwhile }) => {
    make();
    let answers: () => void = () => undefined;
    if (meanwhile) h.gates.my_session = new Promise((resolve) => { answers = resolve; });
    await load();
    meanwhile?.();
    await act(async () => { answers(); await flush(); });
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0].signal.aborted).toBe(true);
    expect(page?.given ?? null).toBeNull();
    expect(takePageRead("/dashboard", "co-a:ann", "figures")).toBeNull();
    if (sent) expect(assign).toHaveBeenCalledWith(sent);
    if (shown) expect(seen.at(-1)?.org).toBe(shown);
    else expect(seen.every((state) => state.name === null && state.org === null)).toBe(true);
  });

  it("the app opens without a connection from this device's copy of the person", async () => {
    await load();
    await act(async () => { root?.unmount(); });
    seen = [];
    page = null;
    Object.assign(h, { user: null, userError: { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" } });
    await load();
    expect(seen.at(-1)).toEqual({ loading: false, name: "Ann Example", org: "co-a" });
    expect(h.asked).toHaveLength(2);
    expect(h.asked[1].signal.aborted).toBe(true);
    expect((page as { given: unknown } | null)?.given).toBeNull();
  });

  it("the idle lock ends the sign-in before the page has taken them", async () => {
    page = { given: null };
    await load();
    expect(h.asked[0].signal.aborted).toBe(false);
    window.localStorage.setItem(LAST_ACTIVE_KEY, String(Date.now() - 24 * 60 * 60_000));
    const Lock = () => { useIdleSignOut("admin", true); return null; };
    const lock = createRoot(document.createElement("div"));
    await act(async () => { lock.render(createElement(Lock)); await flush(); });
    expect(assign).toHaveBeenCalledWith(expect.stringMatching(/^\/login\?/));
    expect(takePageRead("/dashboard", "co-a:ann", "figures")).toBeNull();
    expect(h.asked[0].signal.aborted).toBe(true);
    await act(async () => { lock.unmount(); });
  });

  it("the person signs out before the page has taken them", async () => {
    page = { given: null };
    await load();
    await act(async () => { await leave!(); await flush(); });
    expect(assign).toHaveBeenCalledWith("/login");
    expect(h.asked[0].signal.aborted).toBe(true);
    expect(takePageRead("/dashboard", "co-a:ann", "figures")).toBeNull();
  });

  it("the person signs out, or the frame closes for a second step or a new password", async () => {
    openPageAhead("/dashboard", "admin");
    await flush();
    expect(h.asked).toHaveLength(1);
    forgetPerson();
    expect(h.asked[0].signal.aborted).toBe(true);
    expect(takePageRead("/dashboard", "co-a:ann", "figures")).toBeNull();
  });
});

describe("while the session is ending", () => {
  const ann = { owner: "co-a:ann", orgId: "co-a", userId: "ann", role: "admin" };
  it("nothing is begun for the choice of view either, and what is on its way is not let go", async () => {
    startConfirmedRead("/dashboard", ann);
    await flush();
    sessionEnding.value = true;
    settleConfirmedReads({ owner: ann.owner, role: ann.role });
    expect(h.asked[0].signal.aborted).toBe(true);
    startConfirmedRead("/dashboard", ann);
    await flush();
    expect(h.asked).toHaveLength(1);
  });
});

describe("nothing is read ahead when", () => {
  it.each([
    ["this device does not know the person's company", () => window.localStorage.removeItem("quoteflow-org-settings:last-org:ann")],
    ["nobody is signed in", () => { h.stored = null; h.user = null; }],
    ["there is no connection", () => vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)],
    ["the session is ending", () => { sessionEnding.value = true; }],
  ])("%s", async (_what, make) => {
    make();
    openPageAhead("/dashboard", "admin");
    await flush();
    expect(h.asked).toHaveLength(0);
  });
});
