// @vitest-environment jsdom
/**
 * BOUNDARY (tests, module 1, Sign-in): the choice of company tells the other open tabs which company is being left (app/choose-company/page.tsx).
 * Inputs: a stand-in database with two made-up companies. Output: pass / fail only.
 * Proves: the announcement is there before the server is asked to switch, the other tabs are asked to look again once it has, a refusal takes it back,
 * and nothing is announced when no company is left.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ current: "co-a" as string | null, refuse: false, atSwitch: null as string | null, signals: 0 }));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: { signOut: async () => ({ error: null }) },
    rpc: async (name: string) => {
      if (name === "my_organizations") return { data: ["co-a", "co-b"].map((id) => ({ organization_id: id, name: `Example ${id}`, slug: id, role: "admin", is_current: id === h.current })), error: null };
      h.atSwitch = window.localStorage.getItem((await import("@/lib/access-recheck")).ORGANIZATION_SWITCH_KEY);
      return { data: null, error: h.refuse ? { message: "refused" } : null };
    },
  },
}));
vi.mock("@/lib/offline/access", async (original) => ({ ...(await original<object>()), signalAccessRecheck: () => { h.signals += 1; } }));

import { ORGANIZATION_SWITCH_KEY, endOrganizationSwitch } from "@/lib/access-recheck";
import ChooseCompanyPage from "@/app/choose-company/page";

let root: Root;
const assign = vi.fn();
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((done) => setTimeout(done, 0)); };
async function choose(id: string) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root.render(createElement(ChooseCompanyPage)); await flush(); });
  await act(async () => { document.querySelector<HTMLButtonElement>(`button[aria-label="Open Example ${id}"]`)!.click(); await flush(); });
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h, { current: "co-a", refuse: false, atSwitch: null, signals: 0 });
  assign.mockReset();
  Object.defineProperty(window, "location", { configurable: true, value: { assign, pathname: "/choose-company", href: "https://app.example.test/choose-company" } });
  window.localStorage.clear();
  vi.stubGlobal("fetch", async () => ({ ok: false, json: async () => null }));
});
afterEach(async () => { await act(async () => { root.unmount(); }); endOrganizationSwitch(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("choosing a company", () => {
  it("another one than the sign-in is in: the other tabs know before the server is asked, and look again after", async () => {
    await choose("co-b");
    expect(JSON.parse(h.atSwitch!)).toMatchObject({ leaving: "co-a" });
    expect(h.signals).toBe(1);
    expect(assign.mock.calls).toEqual([["/select-role"]]);
  });

  it("refused: nothing was left, and the announcement is taken back", async () => {
    h.refuse = true;
    await choose("co-b");
    expect(h.atSwitch).not.toBeNull();
    expect(window.localStorage.getItem(ORGANIZATION_SWITCH_KEY)).toBeNull();
    expect([h.signals, assign.mock.calls.length]).toEqual([0, 0]);
  });

  it.each([["the same one", "co-a"], ["the first one after signing in", null]])("%s: there is nothing to announce", async (_what, current) => {
    h.current = current;
    await choose("co-a");
    expect(h.atSwitch).toBeNull();
    expect(h.signals).toBe(0);
    expect(assign.mock.calls).toEqual([["/select-role"]]);
  });
});
