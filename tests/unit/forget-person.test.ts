// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shell): nothing of a person or their company stays in the tab's memory once the signed-in screens have closed (lib/forget-person.ts).
 * Inputs: a made-up database that answers for whoever is signed in; the view choice's real frame, and the shared hook as the dashboard's frame uses it.
 * Outputs: proof that the next person, of another company, gets their own company's details and settings; that an answer still on its way when the
 * screens close changes nothing; and which addresses the clean-up runs for.
 * Must not change: every way out but the view choice's own way to the dashboard empties the memory.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Who = { user: string; company: string };
const h = vi.hoisted(() => ({
  who: { user: "person-a", company: "company-a" } as Who | null,
  gate: null as Promise<void> | null,
  userGate: null as Promise<void> | null,
  writes: [] as string[],
  refreshed: 0,
}));
const router = vi.hoisted(() => ({ refresh: () => { h.refreshed += 1; } }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/use-user", () => ({ UserProvider: ({ children }: { children: unknown }) => children }));
vi.mock("@/lib/supabase", () => {
  // Each answer is settled as the request is sent, for whoever is signed in then; `gate` only holds it back.
  const row = async () => {
    const { who, gate } = h;
    if (gate) await gate;
    if (!who) return { data: null, error: null, status: 200 };
    return {
      data: { organization_id: who.company, company_profile: { name: who.company, documentName: who.company, addressLines: ["1 Street"], vatRegistered: false }, hidden_nav: [`only-${who.company}`], hidden_columns: {} },
      error: null, status: 200,
    };
  };
  const person = async () => {
    const { who, userGate } = h;
    if (userGate) await userGate;
    return who ? { data: { user: { id: who.user } }, error: null } : { data: { user: null }, error: { name: "AuthSessionMissingError", message: "none" } };
  };
  return {
    isSupabaseConfigured: true,
    supabase: {
      auth: { getUser: person, getSession: async () => ({ data: { session: h.who ? { user: { id: h.who.user } } : null } }) },
      rpc: async () => ({ data: h.who?.company ?? null, error: null }),
      from: () => ({ select: () => ({ maybeSingle: row, eq: () => ({ maybeSingle: row }) }), upsert: async (payload: { organization_id: string }) => { h.writes.push(payload.organization_id); return { error: null, status: 201 }; } }),
    },
  };
});

import SelectRoleLayout from "@/app/select-role/layout";
import { getCompanyProfile, loadCompanyProfile, requireCompanyProfile, saveCompanyProfile } from "@/lib/company";
import { confirmedUser } from "@/lib/confirmed-user";
import { emailProviderAnswer } from "@/lib/email/provider-connected";
import { forgetPerson, useForgetPersonOnClosing } from "@/lib/forget-person";
import { readKeptView, writeKeptView } from "@/lib/kept-view";
import { getOrgSettingsSnapshot, loadOrgSettings, setNavHidden } from "@/lib/org-settings";
import { currentPageCompany, setPageCompany } from "@/lib/page-company";

const A: Who = { user: "person-a", company: "company-a" };
const B: Who = { user: "person-b", company: "company-b" };
const held = () => { let open!: () => void; const gate = new Promise<void>((resolve) => { open = resolve; }); return { gate, open }; };
const provider = (name: string) => (async () => new Response(JSON.stringify({ connected: true, provider: name }), { status: 200 })) as unknown as typeof fetch;

/** Opens a frame, lets `inside` do what the person does in it, and closes it with the tab at `address`. */
async function openAndClose(Frame: (props: { children?: React.ReactNode }) => React.ReactNode, inside: () => Promise<unknown> | void, address: string) {
  const root = createRoot(document.createElement("div"));
  await act(async () => { root.render(createElement(Frame, null)); });
  await inside();
  window.history.replaceState(null, "", address);
  await act(async () => { root.unmount(); });
}
const DashboardFrame = () => { useForgetPersonOnClosing(); return null; };
const ViewChoice = SelectRoleLayout as (props: { children?: React.ReactNode }) => React.ReactNode;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h, { who: A, gate: null, userGate: null, writes: [] });
  window.localStorage.clear();
  forgetPerson();
  h.refreshed = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

const everythingOfA = async () => {
  setPageCompany(A.company);
  await Promise.all([loadCompanyProfile(), loadOrgSettings(), emailProviderAnswer(provider("microsoft"))]);
  writeKeptView("company-a:person-a", "invoices", "search", "Part 12");
  expect(getCompanyProfile().name).toBe("company-a");
  expect(getOrgSettingsSnapshot().hiddenNav).toEqual(["only-company-a"]);
};

describe("the signed-in screens close and another person signs in in the same tab", () => {
  it.each([
    ["the view choice", ViewChoice, "/login"],
    ["the view choice, signed out for idleness", ViewChoice, "/login?expired=1"],
    ["the view choice, access ended", ViewChoice, "/login?disabled=1"],
    ["the view choice, two-step sign-in to set up", ViewChoice, "/mfa?enrol=1"],
    ["the dashboard", DashboardFrame, "/login"],
    ["the dashboard, signed out for idleness", DashboardFrame, "/login?expired=1"],
    ["the dashboard, access ended", DashboardFrame, "/login?disabled=1"],
    ["the dashboard, a password to choose first", DashboardFrame, "/auth/set-password?required=1"],
  ])("%s: only their own company is there", async (_name, frame, address) => {
    await openAndClose(frame, everythingOfA, address);

    expect(() => getCompanyProfile()).toThrow();
    expect(getOrgSettingsSnapshot()).toMatchObject({ loaded: false, hiddenNav: [] });
    expect(readKeptView("company-a:person-a", "invoices", "search")).toBeUndefined();
    expect(currentPageCompany()).toBeNull();
    expect(h.refreshed).toBe(1);

    // Before their own company has been recorded for this page, as the view choice asks for it.
    h.who = B;
    expect((await loadCompanyProfile())?.name).toBe("company-b");
    await loadOrgSettings();
    expect(getOrgSettingsSnapshot().hiddenNav).toEqual(["only-company-b"]);
    expect((await emailProviderAnswer(provider("resend"))).provider).toBe("resend");
  });

  it("the view choice opening the dashboard is the same person carrying on: what it read is used, and nothing is asked for again", async () => {
    await openAndClose(ViewChoice, everythingOfA, "/dashboard");
    expect(getCompanyProfile().name).toBe("company-a");
    expect(currentPageCompany()).toBe("company-a");
    expect(h.refreshed).toBe(0);
  });

  it("closing for the second time, after Back, empties what was asked for in between", async () => {
    await openAndClose(ViewChoice, everythingOfA, "/login?expired=1");
    h.who = null; // Back: the view choice is drawn again with nobody signed in, and asks for the company
    await openAndClose(ViewChoice, () => loadCompanyProfile().then(() => undefined), "/login");
    h.who = B;
    expect((await loadCompanyProfile())?.name).toBe("company-b");
  });
});

describe("answers still on their way when the screens close", () => {
  it("company details asked for before never replace the next person's, nor go on the document that waited for them", async () => {
    const slow = held();
    h.gate = slow.gate;
    const early = loadCompanyProfile();
    const document = requireCompanyProfile();
    const refused = expect(document).rejects.toThrow("Couldn't load company details");
    forgetPerson();
    Object.assign(h, { who: B, gate: null });
    await loadCompanyProfile();
    slow.open();
    expect(await early).toBeNull();
    await refused;
    expect(getCompanyProfile().name).toBe("company-b");
  });

  it("details still being saved don't load, and keep, an empty answer once nobody is signed in", async () => {
    await loadCompanyProfile();
    const mine = getCompanyProfile();
    const slow = held();
    h.gate = slow.gate;
    const saving = saveCompanyProfile("company-a", mine);
    forgetPerson();
    Object.assign(h, { who: null, gate: null });
    slow.open();
    await saving;
    expect(h.writes).toEqual(["company-a"]);
    h.who = B;
    expect((await loadCompanyProfile())?.name).toBe("company-b");
  });

  it("the settings are filed under the next person, although a save of the last one was still asking who that was", async () => {
    const slow = held();
    h.userGate = slow.gate;
    const saving = setNavHidden("rfq", true);
    await Promise.resolve();
    forgetPerson();
    slow.open();
    expect(await saving).toMatchObject({ dropped: true });
    Object.assign(h, { who: B, userGate: null });
    await loadOrgSettings();
    expect(h.writes).toEqual([]);
    expect(Object.keys(window.localStorage).filter((key) => key.includes("person-a"))).toEqual([]);
    expect(window.localStorage.getItem("quoteflow-org-settings:person-b:company-b")).toContain("only-company-b");
  });

  it("a save that waited behind another one does not say who is signed in, once they have left", async () => {
    const slow = held();
    h.userGate = slow.gate;
    const first = setNavHidden("rfq", true);
    const second = setNavHidden("email", true);
    await Promise.resolve();
    forgetPerson();
    h.userGate = null; // the last person's session is still on the device when the second save gets its turn
    slow.open();
    expect(await Promise.all([first, second])).toMatchObject([{ dropped: true }, { dropped: true }]);
    h.who = B;
    await loadOrgSettings();
    expect(Object.keys(window.localStorage).filter((key) => key.includes("person-a"))).toEqual([]);
    expect(window.localStorage.getItem("quoteflow-org-settings:person-b:company-b")).toContain("only-company-b");
  });

  it("the auth server's answer about the last person is not joined by a question about the next", async () => {
    const slow = held();
    h.userGate = slow.gate;
    const early = confirmedUser();
    await Promise.resolve(); // it has been sent
    forgetPerson();
    Object.assign(h, { who: { user: "person-d", company: "company-d" }, userGate: null });
    const next = confirmedUser({ maxAgeMs: 10_000 });
    slow.open();
    await early;
    expect((await next).data.user?.id).toBe("person-d");
  });
});
