/**
 * BOUNDARY (module 7, Shell): a tab that slept through company switches made in another tab (lib/access-recheck.ts companyMayHaveChanged).
 * Outputs: proof that the tab still knows its own company was left after a second switch or a refused one, so what it reads is not kept
 * or filed for that company; that the server's own confirmation ends this; and that the notes are withdrawn, put back and bounded as they should be.
 * Must not change: the announcement (`{ at, leaving }`) and the sync's hold stay as they were, whatever the notes say.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ saved: [] as string[] }));
vi.mock("@/lib/supabase", () => ({ isSupabaseConfigured: true, supabase: {} }));
vi.mock("@/lib/offline/store", async (original) => ({ ...(await original<typeof import("@/lib/offline/store")>()), saveSnapshot: async (_scope: unknown, name: string) => { h.saved.push(name); } }));

import { COMPANIES_LEFT_KEY, COMPANIES_LEFT_MAX, ORGANIZATION_SWITCH_HOLD_MS, ORGANIZATION_SWITCH_KEY, beginOrganizationSwitch, companyMayHaveChanged, endOrganizationSwitch, noteCompanyConfirmed, organizationSwitchAffects } from "@/lib/access-recheck";
import { offlineSaver } from "@/lib/offline/scope";
import { setPageCompany } from "@/lib/page-company";

type Tab = typeof import("@/lib/access-recheck");
const store = new Map<string, string>();
const notes = () => JSON.parse(store.get(COMPANIES_LEFT_KEY) ?? "{}") as Record<string, number>;
/** Another tab on the same device: its own memory, the same storage. A switch that succeeds loads the app afresh, which is a new tab here. */
async function otherTab(): Promise<Tab> {
  vi.resetModules();
  return import("@/lib/access-recheck");
}
const openedAt = Date.now() - 60 * 60_000;
const leftAt = openedAt + 60_000;

beforeEach(() => {
  store.clear();
  h.saved = [];
  vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } });
  noteCompanyConfirmed(openedAt);
  setPageCompany("company-a");
});
afterEach(() => { endOrganizationSwitch(); noteCompanyConfirmed(Date.now()); setPageCompany(null); vi.unstubAllGlobals(); });

describe("a tab still in company A", () => {
  it.each([
    ["the other tab then moved on from B to C", async () => { (await otherTab()).beginOrganizationSwitch(leftAt + 60_000, "company-b"); }],
    ["the other tab's switch back was then refused", async () => {
      const tab = await otherTab();
      tab.beginOrganizationSwitch(leftAt + 60_000, "company-b");
      tab.endOrganizationSwitch();
    }],
  ])("keeps nothing it reads when %s, until the server confirms its company again", async (_what, then) => {
    (await otherTab()).beginOrganizationSwitch(leftAt, "company-a");
    await then();
    expect(companyMayHaveChanged("company-a")).toBe(true);
    await offlineSaver()("schedule", []);
    expect(h.saved).toEqual([]);
    // The sync's own hold is not made longer by the notes.
    expect(organizationSwitchAffects("company-a")).toBe(false);

    noteCompanyConfirmed(leftAt + 120_000);
    expect(companyMayHaveChanged("company-a")).toBe(false);
    await offlineSaver()("schedule", []);
    expect(h.saved).toEqual(["schedule"]);
  });

  it("is not held for another company's switch, nor by a note from a clock that has since moved back", async () => {
    (await otherTab()).beginOrganizationSwitch(leftAt, "company-b");
    expect(companyMayHaveChanged("company-a")).toBe(false);
    expect(companyMayHaveChanged("company-b")).toBe(true);
    (await otherTab()).beginOrganizationSwitch(Date.now() + 60 * 60_000, "company-a");
    expect(companyMayHaveChanged("company-a")).toBe(false);
  });

  it("still goes by the announcement alone, from a tab whose version keeps no notes", () => {
    store.set(ORGANIZATION_SWITCH_KEY, JSON.stringify({ at: leftAt, leaving: "company-a" }));
    expect(companyMayHaveChanged("company-a")).toBe(true);
  });

  it("reads unreadable notes as none, and the next switch starts them again", async () => {
    store.set(COMPANIES_LEFT_KEY, "not json");
    expect(companyMayHaveChanged("company-a")).toBe(false);
    (await otherTab()).beginOrganizationSwitch(leftAt, "company-a");
    expect(notes()).toEqual({ "company-a": leftAt });
  });
});

describe("a refused switch", () => {
  it("withdraws its own note, or puts back the one it replaced, and leaves the others", () => {
    store.set(COMPANIES_LEFT_KEY, JSON.stringify({ "company-a": 1_000, "company-c": 2_000 }));
    beginOrganizationSwitch(3_000, "company-a");
    expect(notes()).toEqual({ "company-a": 3_000, "company-c": 2_000 });
    endOrganizationSwitch();
    expect(notes()).toEqual({ "company-a": 1_000, "company-c": 2_000 });
    beginOrganizationSwitch(4_000, "company-b");
    endOrganizationSwitch();
    expect(notes()).toEqual({ "company-a": 1_000, "company-c": 2_000 });
  });

  it("leaves a newer note of the same company from another tab", async () => {
    beginOrganizationSwitch(3_000, "company-a");
    (await otherTab()).beginOrganizationSwitch(4_000, "company-a");
    endOrganizationSwitch();
    expect(notes()).toEqual({ "company-a": 4_000 });
  });

  it("whose company was not known has no note to withdraw, not even its last one", () => {
    beginOrganizationSwitch(3_000, "company-a");
    beginOrganizationSwitch(4_000);
    endOrganizationSwitch();
    expect(notes()).toEqual({ "company-a": 3_000 });
  });
});

it("only the companies left most recently are remembered, always with the one just left", () => {
  const later = Date.now() + ORGANIZATION_SWITCH_HOLD_MS;
  store.set(COMPANIES_LEFT_KEY, JSON.stringify(Object.fromEntries(Array.from({ length: COMPANIES_LEFT_MAX }, (_, i) => [`old-${i}`, later + i]))));
  beginOrganizationSwitch(leftAt, "company-a");
  expect(Object.keys(notes())).toHaveLength(COMPANIES_LEFT_MAX);
  expect(notes()).toMatchObject({ "company-a": leftAt, "old-1": later + 1 });
  expect(notes()).not.toHaveProperty("old-0");
});
