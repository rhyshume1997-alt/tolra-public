/**
 * BOUNDARY (module 7, Shell): what is read for a page while the person's company is being switched in another tab (lib/kept-lists.ts sincePersonHere,
 * lib/early-read.ts), on made-up rows with a stand-in database.
 * Outputs: proof that every list read ahead, and this device's offline copy, is kept only when no tab is leaving this page's company, at the start of
 * the read or at its end; that a tap starts nothing then and hands nothing over; and that a tab leaving another company changes nothing.
 * Must not change: every page in lib/early-read-pages.ts that is read ahead is covered by itself, a new one included.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asked: 0, gate: null as Promise<void> | null, saved: [] as string[] }));
vi.mock("@/lib/supabase", () => {
  const query: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => (async () => { h.asked += 1; await h.gate; return { data: [{ id: "row-1", status: "draft" }], error: null, count: 1 }; })().then(ok, bad),
  };
  for (const step of ["select", "order", "range", "eq", "in", "or", "not", "is", "gte", "lte", "lt", "limit", "abortSignal"]) query[step] = () => query;
  return { isSupabaseConfigured: true, supabase: { from: () => query, rpc: () => query } };
});
vi.mock("@/lib/offline/store", async (original) => ({ ...(await original<typeof import("@/lib/offline/store")>()), saveSnapshot: async (_scope: unknown, name: string) => { h.saved.push(name); } }));

import { ORGANIZATION_SWITCH_HOLD_MS, ORGANIZATION_SWITCH_KEY, noteCompanyConfirmed, organizationSwitchAffects } from "@/lib/access-recheck";
import { cancelEarlyRead, earlyReadsFor, startEarlyRead, takeEarlyRead, type PageRead } from "@/lib/early-read";
import { EARLY_READ_PAGES } from "@/lib/early-read-pages";
import { forgetKeptLists } from "@/lib/kept-lists";
import { offlineSaver } from "@/lib/offline/scope";
import { setPageCompany } from "@/lib/page-company";
import { clearSalesCache, readNewest } from "@/lib/quotes/sales-cache";

const ann = { owner: "org-a:ann", orgId: "org-a", userId: "ann", role: "admin" };
const visit = (path: string) => ({ ...ann, path, params: new URLSearchParams() });
const store = new Map<string, string>();
/** Another open tab says that it is switching away from that company (lib/access-recheck beginOrganizationSwitch). */
const otherTabLeaves = (company: string, ago = 0) => { store.set(ORGANIZATION_SWITCH_KEY, JSON.stringify({ at: Date.now() - ago, leaving: company })); };
const settle = () => new Promise((done) => setTimeout(done, 5));
const pages: Array<[string, NonNullable<PageRead["ahead"]>]> = [];
for (const [path, load] of Object.entries(EARLY_READ_PAGES)) {
  const { ahead } = await load();
  if (ahead) pages.push([path, ahead]);
}

beforeEach(() => {
  store.clear();
  vi.stubGlobal("window", { location: { pathname: "/dashboard" }, localStorage: { getItem: (key: string) => store.get(key) ?? null } });
  forgetKeptLists();
  Object.assign(h, { asked: 0, gate: null, saved: [] });
  setPageCompany("org-a");
});
afterEach(() => { cancelEarlyRead(); setPageCompany(null); vi.unstubAllGlobals(); });

describe("a list read ahead", () => {
  /** Reads the page ahead; `before` and `meanwhile` happen before it starts and while it is on its way. True when the rows were kept. */
  async function kept(path: string, ahead: NonNullable<PageRead["ahead"]>, before: () => void, meanwhile: () => void): Promise<boolean> {
    let open!: () => void;
    h.gate = new Promise((done) => { open = done; });
    before();
    const reading = ahead.read(visit(path), new AbortController().signal);
    await settle();
    meanwhile();
    open();
    await reading;
    return !ahead.needed(visit(path));
  }
  const nothing = () => {};

  it("covers the everyday lists", () => {
    expect(pages.map(([path]) => path)).toEqual(expect.arrayContaining(["/jobs", "/invoices", "/quotes", "/purchase-orders", "/delivery-notes"]));
  });

  it.each(pages)("%s: is kept, but never while another tab leaves this company, whenever that began", async (path, ahead) => {
    expect(await kept(path, ahead, nothing, nothing)).toBe(true);
    forgetKeptLists();
    expect(await kept(path, ahead, nothing, () => otherTabLeaves("org-a"))).toBe(false);
    store.clear();
    expect(await kept(path, ahead, () => otherTabLeaves("org-a"), () => store.clear())).toBe(false);
    expect(await kept(path, ahead, () => otherTabLeaves("org-b"), nothing)).toBe(true);
  });
});

describe("another tab left this company longer ago than the sync holds", () => {
  const ago = ORGANIZATION_SWITCH_HOLD_MS + 1_000;
  const readAll = async () => {
    const kept: string[] = [];
    for (const [path, ahead] of pages) { await ahead.read(visit(path), new AbortController().signal); if (!ahead.needed(visit(path))) kept.push(path); }
    await offlineSaver()("jobs", []);
    return kept;
  };
  afterEach(() => noteCompanyConfirmed(Date.now()));

  it("nothing is started, handed over, kept or saved until the server has confirmed this page's company again", async () => {
    noteCompanyConfirmed(Date.now() - ago - 5_000);
    otherTabLeaves("org-a", ago);
    expect(organizationSwitchAffects("org-a")).toBe(false);
    earlyReadsFor(ann);
    startEarlyRead("/jobs");
    await settle();
    expect(h.asked).toBe(0);
    expect(await readAll()).toEqual([]);
    expect(h.saved).toEqual([]);

    noteCompanyConfirmed(Date.now());
    expect(await readAll()).toEqual(pages.map(([path]) => path));
    expect(h.saved).toEqual(["jobs"]);
  });

  it("another company's switch, or one from before the page was confirmed, holds nothing", async () => {
    noteCompanyConfirmed(Date.now() - ago - 5_000);
    otherTabLeaves("org-b", ago);
    expect(await readAll()).toEqual(pages.map(([path]) => path));
    forgetKeptLists();
    noteCompanyConfirmed(Date.now() - ago + 500);
    otherTabLeaves("org-a", ago);
    expect(await readAll()).toEqual(pages.map(([path]) => path));
  });
});

describe("the offline copy of a read", () => {
  it("is saved, but not when another tab began to leave this company meanwhile", async () => {
    await offlineSaver()("jobs", []);
    expect(h.saved).toEqual(["jobs"]);
    const save = offlineSaver();
    otherTabLeaves("org-a");
    await save("jobs", []);
    expect(h.saved).toEqual(["jobs"]);
  });

  it.each(["/jobs", "/schedule"])("%s: the read begun at the tap saves none then either", async (path) => {
    earlyReadsFor(ann);
    const page = (await EARLY_READ_PAGES[path]()) as PageRead<{ answer: Promise<unknown>; saveCopy: (name: string, rows: unknown) => Promise<void> }>;
    const asked = page.ask(visit(path), new AbortController().signal);
    await asked.answer.catch(() => {});
    otherTabLeaves("org-a");
    await asked.saveCopy("rows", []);
    expect(h.saved).toEqual([]);
    store.clear();
    await asked.saveCopy("rows", []);
    expect(h.saved).toEqual(["rows"]);
  });
});

describe("a tap", () => {
  it("starts nothing while another tab leaves this company, and what it started before is not handed over", async () => {
    earlyReadsFor(ann);
    startEarlyRead("/purchase-orders");
    await vi.waitFor(() => expect(h.asked).toBeGreaterThan(0));
    otherTabLeaves("org-a");
    expect(takeEarlyRead("/purchase-orders", ann.owner, "every purchase order")).toBeNull();
    h.asked = 0;
    startEarlyRead("/purchase-orders");
    await settle();
    expect(h.asked).toBe(0);
    store.clear();
    startEarlyRead("/purchase-orders");
    expect(takeEarlyRead("/purchase-orders", ann.owner, "every purchase order")).not.toBeNull();
  });
});

it("a list on the screen that must be read again after a save still is, whatever another tab does: only a person who left ends it", async () => {
  otherTabLeaves("org-a");
  let reads = 0;
  expect(await readNewest("quotes", async () => { reads += 1; if (reads === 1) clearSalesCache("org-a"); return reads; })).toBe(2);
});
