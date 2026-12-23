/**
 * BOUNDARY (Module 1 — Auth / User session provider).
 * Inputs: mocked Supabase client with deferred promises for user_profiles, my_organizations, and my_session.
 * Outputs: proves loadUser starts all three reads concurrently (removing a serial network hop) while still enforcing active === false lockout first.
 * Must not change: disabled profile lockout behaviour and confirmedUser() first step.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  active: true,
  started: [] as string[],
  resolveProfile: null as (() => void) | null,
  resolveOrgs: null as (() => void) | null,
  resolveSession: null as (() => void) | null,
}));

vi.mock("@/lib/supabase", () => {
  const client = {
    auth: {
      getUser: async () => {
        state.started.push("getUser");
        return { data: { user: { id: "u-boot" } }, error: null };
      },
      getSession: async () => ({ data: { session: { user: { id: "u-boot" } } }, error: null }),
      signOut: async () => ({ error: null }),
    },
    from: () => {
      const c = {
        select: () => c,
        eq: () => c,
        single: () => {
          state.started.push("user_profiles");
          return new Promise((resolve) => {
            state.resolveProfile = () => resolve({
              data: {
                id: "u-boot",
                email: "office@example.test",
                full_name: "Office Person",
                role: "office",
                secondary_role: null,
                organization_id: "org-1",
                organization: "Example Ltd",
                workshop_email: null,
                active: state.active,
              },
              error: null,
            });
          });
        },
        maybeSingle: async () => ({ data: { active: state.active }, error: null }),
      };
      return c;
    },
    rpc: (name: string) => {
      state.started.push(name);
      if (name === "my_organizations") {
        return new Promise((resolve) => {
          state.resolveOrgs = () => resolve({ data: [{ organization_id: "org-1", name: "Example Ltd", slug: "example", role: "office", is_current: true }], error: null });
        });
      }
      if (name === "my_session") {
        return new Promise((resolve) => {
          state.resolveSession = () => resolve({
            data: { user_id: "u-boot", organization_id: "org-1", organization_name: "Example Ltd", role: "office", secondary_role: null, hidden_sections: [], platform_admin: false, needs_choice: false, organization_count: 1 },
            error: null,
          });
        });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
  return { supabase: client, isSupabaseConfigured: true };
});

import { sessionEnding } from "@/lib/access-recheck";
import { invalidateConfirmedUser } from "@/lib/confirmed-user";
import { confirmOfflineAccess } from "@/lib/offline/access";
import { setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend, setSupportSession } from "@/lib/offline/store";

const assign = vi.fn();

beforeEach(() => {
  state.active = true;
  state.started.length = 0;
  state.resolveProfile = null;
  state.resolveOrgs = null;
  state.resolveSession = null;
  assign.mockReset();

  const store = new Map<string, string>();
  const win = Object.assign(new EventTarget(), {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } as unknown as Storage,
    location: { assign },
    setInterval,
    clearInterval,
  });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible", cookie: "" }));
  invalidateConfirmedUser();
  confirmOfflineAccess("u-boot");
  setSupportSession(false);
  sessionEnding.value = false;
  setOfflineBackend(memoryBackend(new Map()));
});

afterEach(() => {
  setOfflineScope(null);
  setOfflineBackend(null);
  vi.unstubAllGlobals();
});

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe("UserProvider initial boot parallelization", () => {
  it("dispatches user_profiles, my_organizations, and my_session in parallel after getUser", async () => {
    const { UserProvider, useUser } = await import("@/lib/use-user");
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM("<!doctype html><div id='root'></div>");
    vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    let latest: { loading: boolean; org: string | null } = { loading: true, org: null };
    function Probe() {
      const ctx = useUser();
      latest = { loading: ctx.loading, org: ctx.profile?.organization_id ?? null };
      return null;
    }

    const root = createRoot(dom.window.document.getElementById("root")!);
    await act(async () => {
      root.render(createElement(UserProvider, null, createElement(Probe)));
      await flush();
    });

    // All three database calls are already in flight before user_profiles resolves.
    expect(state.started).toEqual(["getUser", "user_profiles", "my_organizations", "my_session"]);
    expect(latest.loading).toBe(true);

    await act(async () => {
      state.resolveProfile?.();
      state.resolveOrgs?.();
      state.resolveSession?.();
      await flush();
    });

    expect(latest).toEqual({ loading: false, org: "org-1" });
    await act(async () => { root.unmount(); });
  });

  it("still locks out a disabled profile (active: false) even when session resolved in parallel", async () => {
    state.active = false;
    const { UserProvider, useUser } = await import("@/lib/use-user");
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM("<!doctype html><div id='root'></div>");
    vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    let seenProfile: unknown = null;
    function Probe() {
      seenProfile = useUser().profile;
      return null;
    }

    const root = createRoot(dom.window.document.getElementById("root")!);
    await act(async () => {
      root.render(createElement(UserProvider, null, createElement(Probe)));
      await flush();
    });
    await act(async () => {
      state.resolveProfile?.();
      state.resolveOrgs?.();
      state.resolveSession?.();
      await flush();
    });

    expect(seenProfile).toBeNull();
    expect(assign).toHaveBeenCalledWith("/login?disabled=1");
    await act(async () => { root.unmount(); });
  });
});
