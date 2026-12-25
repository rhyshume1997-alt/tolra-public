/**
 * BOUNDARY (Module 1, Auth / User session provider; module 7, Shell): the sign-in of this browser changes in another window while this tab stays
 * open, or an answer asked for by the last person arrives after they have left.
 * Inputs: the real UserProvider, lib/company, lib/offline/scope and the kept stores, with a made-up database that answers for whoever is signed in.
 * Outputs: proof that the next person is never given the last one's company details, and that late answers are kept for nobody.
 * Must not change: the same person going from the view choice to the dashboard is not made to load the app again.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Who = { user: string; company: string };
const h = vi.hoisted(() => ({ who: { user: "person-a", company: "company-a" } as Who, offline: false, gate: null as Promise<void> | null }));
vi.mock("@/lib/supabase", () => {
  const down = { data: null, error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 } };
  const rows = (table: string): unknown => {
    const { user, company } = h.who;
    if (table === "user_profiles") return { id: user, email: "person@example.test", full_name: user, role: "admin", secondary_role: null, organization_id: company, organization: company, workshop_email: null, active: true };
    if (table === "machines") return [{ id: `machine-of-${company}`, name: "Lathe", active: true }];
    if (table === "invoices") return { issuer_snapshot: { name: company }, customer_snapshot: null };
    return { organization_id: company, company_profile: { name: company, documentName: company, addressLines: ["1 Street"], vatRegistered: false }, hidden_nav: [], hidden_columns: {} };
  };
  const answer = async (data: unknown) => { if (h.offline) return down; if (h.gate) await h.gate; return { data, error: null, status: 200 }; };
  const from = (table: string) => {
    const data = rows(table); // what the database held for whoever asked, when they asked
    const query = { select: () => query, eq: () => query, order: () => answer(data), single: () => answer(data), maybeSingle: () => answer(data) };
    return query;
  };
  return {
    isSupabaseConfigured: true,
    supabase: {
      auth: { getUser: async () => (h.offline ? { ...down, data: { user: null } } : { data: { user: { id: h.who.user } }, error: null }), getSession: async () => ({ data: { session: { user: { id: h.who.user } } }, error: null }), signOut: async () => ({ error: null }) },
      rpc: (name: string) => answer(name === "my_session"
        ? { user_id: h.who.user, organization_id: h.who.company, organization_name: h.who.company, role: "admin", secondary_role: null, hidden_sections: [], platform_admin: false, needs_choice: false }
        : name === "my_organizations" ? ["company-a", "company-b"].map((id) => ({ organization_id: id })) : h.who.company),
      from,
    },
  };
});

import { getCompanyProfile, loadCompanyProfile } from "@/lib/company";
import { forgetPerson } from "@/lib/forget-person";
import { fetchInvoiceSnapshots } from "@/lib/invoices/invoice-cache";
import { loadActiveMachines } from "@/lib/jobs/board-data";
import { loadOfflineSnapshot, offlineSaver, saveOfflineIdentity, setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend, setSupportSession } from "@/lib/offline/store";
import { sessionEnding } from "@/lib/access-recheck";
import { currentPageCompany } from "@/lib/page-company";
import { SUPERSEDED, clearSalesCache, readNewest } from "@/lib/quotes/sales-cache";
import { supabase } from "@/lib/supabase";

const A: Who = { user: "person-a", company: "company-a" };
const B: Who = { user: "person-b", company: "company-b" };
const held = () => { let open!: () => void; const gate = new Promise<void>((resolve) => { open = resolve; }); return { gate, open }; };
const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const store = new Map<string, string>();
  assign = vi.fn();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    localStorage: storage, sessionStorage: storage, location: { assign, pathname: "/dashboard" },
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms), clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
  }));
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible", cookie: "" }));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(h, { who: A, offline: false, gate: null });
  forgetPerson();
  sessionEnding.value = false;
  setSupportSession(false);
  setOfflineBackend(memoryBackend(new Map()));
});
afterEach(() => { setOfflineScope(null); setOfflineBackend(null); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Opens a signed-in frame (the view choice, the dashboard) in this tab. Closing it here forgets nothing, as on the way to the dashboard. */
async function openFrame() {
  type Reconciler = { createContainer: (root: object) => unknown; updateContainer: (element: unknown, root: unknown, parent: null, done: () => void) => void };
  const { createRenderer } = (await import("@react-pdf/renderer")) as unknown as { createRenderer: (options: object) => Reconciler };
  const { UserProvider, useUser } = await import("@/lib/use-user");
  const seen: { profile: { organization_id?: string | null } | null; loading: boolean }[] = [];
  const Inside = () => { seen.push(useUser() as (typeof seen)[number]); return null; };
  const renderer = createRenderer({});
  const root = renderer.createContainer({ type: "ROOT", document: null });
  renderer.updateContainer(createElement(UserProvider, null, createElement(Inside)), root, null, () => undefined);
  await settle();
  return { seen, last: () => seen.at(-1)!, close: async () => { renderer.updateContainer(null, root, null, () => undefined); await settle(); } };
}
async function viewChoiceOfA() {
  const choice = await openFrame();
  await loadCompanyProfile();
  expect(getCompanyProfile().name).toBe("company-a");
  await choice.close();
}

describe("the sign-in changed in another window while this tab stood on the view choice", () => {
  it.each([
    ["another person of another company", B],
    ["the same person, now in another company", { ...A, company: "company-b" }],
    ["another person of the same company", { ...B, company: "company-a" }],
  ])("%s: the app is loaded afresh, and nothing kept for the last one is shown or used", async (_name, next) => {
    await viewChoiceOfA();
    h.who = next;
    const dashboard = await openFrame();
    expect(assign.mock.calls).toEqual([["/dashboard"]]);
    expect(() => getCompanyProfile()).toThrow();
    // Still loading: "no one is signed in" would open the sign-in page instead.
    expect(dashboard.seen.every((shown) => shown.loading && shown.profile === null)).toBe(true);
    await dashboard.close();
  });

  it("the company was switched between reading its details and knowing which one this page is for", async () => {
    await loadCompanyProfile(); // as the view choice does at once
    h.who = { ...A, company: "company-b" };
    const choice = await openFrame();
    expect(assign.mock.calls).toEqual([["/dashboard"]]);
    expect(() => getCompanyProfile()).toThrow();
    await choice.close();
  });

  it("the view that was just picked is kept for the fresh start", async () => {
    await viewChoiceOfA();
    window.localStorage.setItem("active-role", "workshop");
    h.who = B;
    const dashboard = await openFrame();
    expect(assign).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem("active-role")).toBe("workshop");
    await dashboard.close();
  });

  it("the person stayed on the page when the browser asked, was locked after 12 hours, and comes online: the app is loaded afresh again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    try {
      const page = await openFrame();
      h.who = { ...A, company: "company-b" };
      window.dispatchEvent(new Event("focus")); // the recheck follows the switch; the person answers "Stay"
      await settle();
      expect(assign.mock.calls).toEqual([["/dashboard"]]);
      await vi.advanceTimersByTimeAsync(12 * 3_600_000 + 5_000);
      await settle();
      window.dispatchEvent(new Event("online"));
      await settle();
      expect(assign.mock.calls).toEqual([["/dashboard"], ["/dashboard"]]);
      await page.close();
    } finally { vi.useRealTimers(); }
  });

  it("without a connection too", async () => {
    await viewChoiceOfA();
    await saveOfflineIdentity(B.user, { profile: { id: B.user, role: "office", organization_id: B.company }, organizations: [], hiddenSections: [] });
    Object.assign(h, { who: B, offline: true });
    const dashboard = await openFrame();
    expect(assign.mock.calls).toEqual([["/dashboard"]]);
    expect(() => getCompanyProfile()).toThrow();
    await dashboard.close();
  });

  it("the same person carrying on keeps what was read, and nothing is loaded again", async () => {
    await viewChoiceOfA();
    const dashboard = await openFrame();
    expect(assign).not.toHaveBeenCalled();
    expect(dashboard.last()).toMatchObject({ loading: false, profile: { organization_id: "company-a" } });
    expect(getCompanyProfile().name).toBe("company-a");
    expect(currentPageCompany()).toBe("company-a");
    await dashboard.close();
  });
});

describe("an answer that arrives after the person who asked has left", () => {
  /** `ask` runs as person A; its answer comes once person B is in. */
  async function late<T>(ask: () => Promise<T>) {
    setOfflineScope({ userId: A.user, orgId: A.company });
    const slow = held();
    h.gate = slow.gate;
    const answer = ask();
    await settle();
    forgetPerson();
    Object.assign(h, { who: B, gate: null });
    setOfflineScope({ userId: B.user, orgId: B.company });
    slow.open();
    const got = await answer;
    await settle();
    return got;
  }

  it("is not saved as the next person's offline copy", async () => {
    await late(() => loadActiveMachines());
    expect(await loadOfflineSnapshot("machines")).toBeNull();
    // Their own is.
    await loadActiveMachines();
    await settle();
    expect((await loadOfflineSnapshot<{ id: string }[]>("machines"))?.data.map((m) => m.id)).toEqual(["machine-of-company-b"]);
  });

  it("is saved as before when the person only left the page", async () => {
    setOfflineScope({ userId: A.user, orgId: A.company });
    const save = offlineSaver();
    await settle();
    await save("schedule", ["row"]);
    expect((await loadOfflineSnapshot("schedule"))?.data).toEqual(["row"]);
  });

  it("is not kept as the details recorded on an invoice", async () => {
    const client = supabase as unknown as Parameters<typeof fetchInvoiceSnapshots>[0];
    expect((await late(() => fetchInvoiceSnapshots(client, "invoice-1"))).issuerSnapshot).toEqual({ name: "company-a" });
    expect((await fetchInvoiceSnapshots(client, "invoice-1")).issuerSnapshot).toEqual({ name: "company-b" });
  });

  it("does not make a sales list read once more, as the next person", async () => {
    const read = vi.fn(async () => { forgetPerson(); return ["row"]; });
    expect(await readNewest("quotes", read, { current: true })).toBe(SUPERSEDED);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("a list left while it loads is still read again when something was saved, for the next visit", async () => {
    const page = { current: true };
    const read = vi.fn(async () => { if (page.current) clearSalesCache(); page.current = false; return ["row"]; });
    expect(await readNewest("quotes", read, page)).toEqual(["row"]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
