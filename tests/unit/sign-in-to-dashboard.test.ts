// @vitest-environment jsdom
/**
 * BOUNDARY (module 1, Sign-in): the way from the password to the dashboard.
 * Proves: the person's own row is read once after signing in, and a row that could not be read, is missing or is switched off still ends the
 * sign-in; the choice of view opens the dashboard without loading the app again, keeps the view that was chosen, and gets the page ready only
 * for a person who has a choice. When the server has read the row itself, the browser doesn't read it again, the person's full check goes out beside
 * the first screen, and that screen is asked for once, unless this tab may have kept something of whoever used it before.
 */
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; active: boolean; role: string; secondary_role: string | null };
const h = vi.hoisted(() => ({
  went: [] as string[],
  reads: [] as string[],
  signedOut: 0,
  chosen: [] as string[],
  refreshed: 0,
  checks: 0,
  ahead: [] as string[],
  answer: { data: null, error: null, status: 200 } as { data: unknown; error: unknown; status: number },
  person: { profile: null as unknown, loading: false },
}));
const router = vi.hoisted(() => ({
  push: (href: string) => { h.went.push(`push ${href}`); },
  replace: (href: string) => { h.went.push(`replace ${href}`); },
  prefetch: (href: string) => { h.went.push(`prefetch ${href}`); },
  refresh: () => { h.refreshed += 1; },
}));
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "person" } }, error: null }), signOut: async () => { h.signedOut += 1; return { error: null }; } },
    from: (table: string) => ({ select: (columns: string) => ({ eq: () => ({ maybeSingle: async () => { h.reads.push(`${table}: ${columns}`); return h.answer; } }) }) }),
  },
}));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ ...h.person, setActiveRole: (role: string) => { h.chosen.push(role); }, signOut: async () => undefined }) }));
vi.mock("@/lib/opening-check", () => ({ beginOpeningCheck: async () => { h.checks += 1; return null; } }));
vi.mock("@/lib/confirmed-reads", () => ({ startConfirmedRead: (href: string, who: { owner: string; role: string }) => { h.ahead.push(`${href} ${who.owner} ${who.role}`); } }));
vi.mock("@/lib/company", async (original) => ({ ...(await original<typeof import("@/lib/company")>()), useCompanyProfile: () => ({ profile: null }) }));

import { LoginForm } from "@/app/login/login-form";
import SelectRolePage from "@/app/select-role/page";

const row = (extra: Partial<Row> = {}): Row => ({ id: "person", active: true, role: "admin", secondary_role: null, ...extra });
let root: Root | null = null;
let host: HTMLElement;
const settle = async () => { await act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); }); };
async function open(screen: ComponentType<never>, props: object = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(screen as ComponentType<object>, props)); });
  await settle();
}
async function signIn() {
  await open(LoginForm as ComponentType<never>, { initialBranding: null });
  await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await settle();
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h, { went: [], reads: [], signedOut: 0, chosen: [], refreshed: 0, checks: 0, ahead: [], answer: { data: row(), error: null, status: 200 }, person: { profile: null, loading: false } });
  window.localStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("after the password", () => {
  it.each([
    ["an admin", row(), "/select-role"],
    ["a person with two views", row({ role: "office", secondary_role: "workshop" }), "/select-role"],
    ["a person with one view", row({ role: "workshop" }), "/dashboard"],
  ])("%s goes on after one read of their row", async (_who, data, to) => {
    h.answer = { data, error: null, status: 200 };
    await signIn();
    expect(h.went).toEqual([`replace ${to}`]);
    expect(h.reads).toHaveLength(1);
    expect(h.signedOut).toBe(0);
  });

  it.each([
    ["switched off", { data: row({ active: false }), error: null, status: 200 }, "Your account has been disabled"],
    ["missing", { data: null, error: null, status: 200 }, "Contact your administrator"],
    ["unread, the server failed", { data: null, error: { message: "Service unavailable" }, status: 503 }, "Can't reach"],
    ["unread, no connection", { data: null, error: { message: "TypeError: Failed to fetch" }, status: 0 }, "Can't reach"],
  ])("a row that is %s goes nowhere and ends the sign-in", async (_what, answer, says) => {
    h.answer = answer;
    await signIn();
    expect(h.went).toEqual([]);
    expect(h.signedOut).toBe(1);
    expect(host.textContent!.replace(/\u2019/g, "'")).toContain(says);
  });
});

describe("after the password, when the server has read the person's row", () => {
  const says = (body: object) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
  const openedAt = (address: string) => vi.spyOn(window.performance, "getEntriesByType").mockReturnValue([{ name: `https://app.test${address}` }] as unknown as PerformanceEntryList);

  it.each(["/select-role", "/dashboard"])("%s opens without another read of the row, with the person's full check beside it", async (opens) => {
    says({ ok: true, opens });
    await signIn();
    expect(h.went).toEqual([`replace ${opens}`]);
    expect(h.reads).toEqual([]);
    expect(h.checks).toBe(1);
  });

  it("an address the form doesn't know is not opened: the browser reads the row itself", async () => {
    says({ ok: true, opens: "https://evil.test/" });
    h.answer = { data: row({ role: "workshop" }), error: null, status: 200 };
    await signIn();
    expect(h.went).toEqual(["replace /dashboard"]);
    expect(h.reads).toHaveLength(1);
  });

  it("the screen is asked for once only in a tab that has shown nothing but the sign-in page", async () => {
    vi.resetModules();
    const { LoginForm: Form } = await import("@/app/login/login-form");
    const signInAgain = async () => {
      await open(Form as ComponentType<never>, { initialBranding: null });
      await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      await settle();
    };
    says({ ok: true, opens: "/select-role" });
    openedAt("/login?locked=1");
    await signInAgain();
    expect(h.refreshed).toBe(0);
    // The form went and came back without the page being loaded again: somebody was signed in meanwhile.
    await act(async () => { root!.unmount(); });
    host.remove();
    await signInAgain();
    expect(h.refreshed).toBe(1);
  });

  it.each([["the tab was opened somewhere else", () => openedAt("/dashboard")], ["it can't be told", () => vi.spyOn(window.performance, "getEntriesByType").mockReturnValue([])]])("it is asked for afresh when %s", async (_what, make) => {
    vi.resetModules();
    const { LoginForm: Form } = await import("@/app/login/login-form");
    says({ ok: true, opens: "/select-role" });
    make();
    await open(Form as ComponentType<never>, { initialBranding: null });
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect(h.went).toEqual(["replace /select-role"]);
    expect(h.refreshed).toBe(1);
  });
});

describe("choosing a view", () => {
  it("opens the dashboard in the app that is already running, with the chosen view kept first", async () => {
    h.person = { profile: row(), loading: false };
    await open(SelectRolePage as ComponentType<never>);
    expect(h.went).toEqual(["prefetch /dashboard"]);
    const card = [...host.querySelectorAll<HTMLElement>(".cursor-pointer")].find((node) => node.textContent?.includes("Workshop"))!;
    await act(async () => { card.click(); });
    expect(h.chosen[0]).toBe("workshop");
    expect(h.went.slice(0, 2)).toEqual(["prefetch /dashboard", "push /dashboard"]);
  });

  it("starts the dashboard's own read for the usual view, then for the one chosen, with a new check of the person at the tap", async () => {
    h.person = { profile: { ...row(), organization_id: "co-a" }, loading: false };
    await open(SelectRolePage as ComponentType<never>);
    expect(h.ahead).toEqual(["/dashboard co-a:person admin"]);
    expect(h.checks).toBe(0);
    const card = [...host.querySelectorAll<HTMLElement>(".cursor-pointer")].find((node) => node.textContent?.includes("Workshop"))!;
    await act(async () => { card.click(); });
    expect(h.ahead[1]).toBe("/dashboard co-a:person workshop");
    expect(h.checks).toBe(1);
  });

  it("reads nothing ahead in a support session", async () => {
    h.person = { profile: { ...row(), organization_id: "co-a" }, loading: false, session: { support: true } } as unknown as typeof h.person;
    await open(SelectRolePage as ComponentType<never>);
    expect(h.ahead).toEqual([]);
  });

  it("asks for nothing before the person is known, and sends a person with one view straight on", async () => {
    h.person = { profile: null, loading: true };
    await open(SelectRolePage as ComponentType<never>);
    expect(h.went).toEqual([]);
    h.person = { profile: row({ role: "viewer" }), loading: false };
    await act(async () => { root!.render(createElement(SelectRolePage, { key: "known" })); });
    expect(h.went).toEqual(["replace /dashboard"]);
  });
});
