// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, shared list hooks): the real useArchive (lib/archive.ts) and useChasePauses (components/chase/chase-pause.tsx), mounted
 * with a stood-in database, as a person opens a list, leaves it and comes back.
 * Pins: a saved copy shows at once and every open still reads again; only a complete read is saved; an archive click is never undone or saved
 * without the list it belongs to; a failed read is said; one company's copy never shows for another. No network.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Shown = { message: string; id: string; retry: () => void };
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  failing: {} as Record<string, { message: string; code?: string } | undefined>,
  held: {} as Record<string, Promise<void> | undefined>,
  reads: [] as { table: string; ids?: number }[],
  rpcHeld: undefined as Promise<void> | undefined,
  company: "org-a",
  toasts: [] as Shown[],
}));

vi.mock("@/lib/supabase", () => {
  const from = (table: string) => {
    const filters: ((row: Row) => boolean)[] = [];
    let range: [number, number] | null = null;
    let single = false;
    const read: { table: string; ids?: number } = { table };
    const answer = async () => {
      db.reads.push(read);
      // The answer is what the database held when the request arrived; `held` only delays it on the way back.
      const error = db.failing[table];
      const found = (db.tables[table] ?? []).filter((row) => filters.every((matches) => matches(row))).map((row) => ({ ...row }));
      await db.held[table];
      if (error) return { data: null, error };
      const page = range ? found.slice(range[0], range[1] + 1) : found;
      return { data: single ? page[0] ?? null : page, error: null };
    };
    const query = {
      select: () => query,
      order: () => query,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query; },
      in: (column: string, values: unknown[]) => { read.ids = values.length; filters.push((row) => values.includes(row[column])); return query; },
      range: (start: number, end: number) => { range = [start, end]; return query; },
      maybeSingle: () => { single = true; return query; },
      then: (done: (value: unknown) => unknown, failed: (reason: unknown) => unknown) => answer().then(done, failed),
    };
    return query;
  };
  const rpc = async (_name: string, args: { p_table: string; p_id: string; p_state: string }) => {
    const held = db.rpcHeld;
    await held;
    const others = (db.tables.record_archive_state ?? []).filter((row) => row.record_id !== args.p_id);
    db.tables.record_archive_state = args.p_state === "auto" ? others : [...others, { record_table: args.p_table, record_id: args.p_id, state: args.p_state }];
    return { error: null };
  };
  return { supabase: { from, rpc } };
});
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: "admin", profile: { organization_id: db.company } }) }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => undefined }));
vi.mock("@/lib/supabase-business", () => ({ getCurrentOrganizationId: async () => db.company }));
vi.mock("sonner", () => ({
  toast: {
    error: (message: string, options: { id: string; action: { onClick: () => void } }) => { db.toasts = [...db.toasts.filter((t) => t.id !== options.id), { message, id: options.id, retry: options.action.onClick }]; },
    success: () => undefined,
    dismiss: (id: string) => { db.toasts = db.toasts.filter((t) => t.id !== id); },
  },
}));

let archive: typeof import("@/lib/archive");
let pause: typeof import("@/components/chase/chase-pause");
let clock = 0;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(db, { tables: { organization_settings: [{ archive_after_months: 12 }], record_archive_state: [], chase_pauses: [], customers: [{ id: "c1", name: "Acme Ltd" }] }, failing: {}, held: {}, reads: [], rpcHeld: undefined, company: "org-a", toasts: [] });
  // A fresh copy of both modules: the saved copies live in memory for as long as the browser tab does.
  vi.resetModules();
  archive = await import("@/lib/archive");
  pause = await import("@/components/chase/chase-pause");
  clock = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); });

const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve)); });
/** Opens a page that uses the hook: `seen` keeps what it showed at every render, `close` leaves it. */
async function open<T>(hook: () => T) {
  const seen: T[] = [];
  const Page = () => { seen.push(hook()); return null; };
  const root = createRoot(document.createElement("div"));
  const render = async () => { await act(async () => root.render(createElement(Page))); await settle(); };
  await render();
  return { seen, now: () => seen[seen.length - 1], render, close: () => act(async () => root.unmount()) };
}
/** Holds back answers: call the returned function to let them through. */
function hold(set: (gate: Promise<void> | undefined) => void) {
  let release = () => undefined as void;
  set(new Promise<void>((resolve) => { release = () => resolve(); }));
  return async () => { set(undefined); release(); await settle(); };
}
const holdReads = (table: string) => hold((gate) => { db.held[table] = gate; });
const holdClicks = () => hold((gate) => { db.rpcHeld = gate; });

const byHand = (id: string, state = "archived") => ({ record_table: "invoices", record_id: id, state });
const openInvoices = () => open(() => archive.useArchive("invoices"));
type Invoices = Awaited<ReturnType<typeof openInvoices>>;
const archived = (list: { manual: Map<string, string> }) => [...list.manual.keys()].sort();
const click = (page: Invoices, id: string, state: "archived" | "active" | "auto" = "archived") => act(async () => { await page.now().setState(id, state); });
const savedIds = (company = "org-a") => { const saved = archive.readArchiveCache(company, "invoices", clock); return saved && [...saved.manual.keys()].sort(); };

describe("useArchive: the saved copy", () => {
  it("shows at once when the list is opened again, and the fresh read replaces it", async () => {
    db.tables.record_archive_state = [byHand("mine")];
    await (await openInvoices()).close();
    // A colleague archives one and takes another out; the admin changes "Archive after" in Settings.
    db.tables.record_archive_state = [byHand("theirs")];
    db.tables.organization_settings = [{ archive_after_months: 3 }];
    clock += 5_000;
    const release = holdReads("record_archive_state");
    const page = await openInvoices();
    for (const shown of page.seen) expect([archived(shown), shown.months]).toEqual([["mine"], 12]);
    await release();
    expect([archived(page.now()), page.now().months]).toEqual([["theirs"], 3]);
    expect(savedIds()).toEqual(["theirs"]);
  });

  it("is never made from a click when the list failed to load; the next open reads everything and clears the error", async () => {
    db.tables.record_archive_state = [byHand("old-1"), byHand("old-2")];
    db.failing.record_archive_state = { message: "network" };
    const first = await openInvoices();
    expect(first.now().loadError).toBeTruthy();
    expect(db.toasts.map((t) => t.id)).toEqual(["archive-invoices"]);
    db.failing = {};
    await click(first, "new");
    expect(archived(first.now())).toEqual(["new"]);
    expect(savedIds()).toBeNull();
    await first.close();
    const second = await openInvoices();
    expect(archived(second.seen[0])).toEqual([]);
    expect([archived(second.now()), second.now().loadError, db.toasts]).toEqual([["new", "old-1", "old-2"], null, []]);
  });

  it("is never made from a click while the list is still loading", async () => {
    db.tables.record_archive_state = [byHand("old")];
    const release = holdReads("record_archive_state");
    const page = await openInvoices();
    await click(page, "new");
    expect(savedIds()).toBeNull();
    await page.close();
    await release();
    expect(savedIds()).toBeNull();
  });

  it("is not saved when only the setting could not be read", async () => {
    db.failing.organization_settings = { message: "network" };
    db.tables.record_archive_state = [byHand("old")];
    const page = await openInvoices();
    expect(page.now().loadError).toBeTruthy();
    expect(savedIds()).toBeNull();
  });

  it("keeps its age when a click corrects it", async () => {
    const page = await openInvoices();
    clock += archive.ARCHIVE_CACHE_TTL_MS - 10_000;
    await click(page, "Y");
    expect(savedIds()).toEqual(["Y"]);
    clock += 11_000;
    expect(savedIds()).toBeNull();
  });

  it("is corrected by a click whose answer comes after the page closed", async () => {
    db.tables.record_archive_state = [byHand("X")];
    const page = await openInvoices();
    const answer = holdClicks();
    const { setState } = page.now();
    const clicks = Promise.all([setState("Y", "archived"), setState("X", "auto")]);
    await page.close();
    expect(savedIds()).toEqual(["X"]);
    await answer();
    await clicks;
    expect(savedIds()).toEqual(["Y"]);
  });
});

describe("useArchive: clicks and reads that overlap", () => {
  it("a read that began before the click never undoes it, on screen or in the copy", async () => {
    db.tables.record_archive_state = [byHand("X"), byHand("Z")];
    const release = holdReads("record_archive_state");
    const page = await openInvoices();
    await click(page, "Y");
    await click(page, "X", "auto");
    await click(page, "Z", "active");
    await release();
    expect([...page.now().manual]).toEqual([["Z", "active"], ["Y", "archived"]]);
    expect([...archive.readArchiveCache("org-a", "invoices", clock)!.manual]).toEqual([["Z", "active"], ["Y", "archived"]]);
  });

  it("an answer that comes after the list was opened again shows on the open page", async () => {
    const first = await openInvoices();
    const answer = holdClicks();
    const clicked = first.now().setState("Y", "archived");
    await first.close();
    const second = await openInvoices();
    expect(archived(second.now())).toEqual([]);
    await answer();
    await clicked;
    expect(archived(second.now())).toEqual(["Y"]);
  });
});

describe("useArchive: a failed fresh read over a saved copy", () => {
  it("is said with Retry, and Retry reads again", async () => {
    db.tables.record_archive_state = [byHand("X")];
    await (await openInvoices()).close();
    db.failing.record_archive_state = { message: "network" };
    const page = await openInvoices();
    expect(archived(page.now())).toEqual(["X"]);
    expect(page.now().loadError).toBeTruthy();
    expect(db.toasts.map((t) => t.message)).toEqual([page.now().loadError]);
    db.failing = {};
    db.tables.record_archive_state = [byHand("X"), byHand("Y")];
    await act(async () => db.toasts[0].retry());
    await settle();
    expect([archived(page.now()), page.now().loadError, db.toasts]).toEqual([["X", "Y"], null, []]);
  });
});

describe("useArchive: one company at a time", () => {
  it("the other company's choices never show, before or after its own read; a late answer stays with its own company", async () => {
    db.tables.record_archive_state = [byHand("A-1")];
    db.tables.organization_settings = [{ archive_after_months: 3 }];
    const page = await openInvoices();
    const answer = holdClicks();
    const clicked = page.now().setState("A-2", "archived");
    db.company = "org-b";
    db.tables.record_archive_state = [byHand("B-1")];
    db.tables.organization_settings = [{ archive_after_months: 24 }];
    const release = holdReads("record_archive_state");
    await page.render();
    expect([archived(page.now()), page.now().months]).toEqual([[], 12]);
    await release();
    expect([archived(page.now()), page.now().months]).toEqual([["B-1"], 24]);
    await answer();
    await clicked;
    expect(archived(page.now())).toEqual(["B-1"]);
    expect([savedIds("org-a"), savedIds("org-b")]).toEqual([["A-1", "A-2"], ["B-1"]]);
  });
});

const openPauses = () => open(() => pause.useChasePauses());
const paused = (page: Awaited<ReturnType<typeof openPauses>>) => ({ invoices: [...page.now().invoices].sort(), customers: [...page.now().customers].sort() });
const customerPause = (id: string) => ({ invoice_id: null, customer_id: id, paused_until: null });
const invoicePause = (id: string) => ({ invoice_id: id, customer_id: null, paused_until: null });

describe("useChasePauses: the saved copy", () => {
  it("shows at once, and the fresh read replaces it (a customer paused from Approvals)", async () => {
    db.tables.chase_pauses = [invoicePause("i1")];
    await (await openPauses()).close();
    db.tables.chase_pauses = [customerPause("c1")];
    const release = holdReads("chase_pauses");
    const page = await openPauses();
    expect(paused(page)).toEqual({ invoices: ["i1"], customers: [] });
    await release();
    expect(paused(page)).toEqual({ invoices: [], customers: ["acme ltd"] });
    expect(page.now().pausedFor("any", " ACME Ltd ")).toBe(true);
  });

  it("is not saved when the paused customers could not be read; the paused invoices still show, and the next open reads again", async () => {
    db.tables.chase_pauses = [invoicePause("i1"), customerPause("c1")];
    db.failing.customers = { message: "network" };
    const page = await openPauses();
    expect(paused(page)).toEqual({ invoices: ["i1"], customers: [] });
    await page.close();
    const release = holdReads("chase_pauses");
    db.failing = {};
    const again = await openPauses();
    expect(paused(again)).toEqual({ invoices: [], customers: [] });
    await release();
    expect(paused(again)).toEqual({ invoices: ["i1"], customers: ["acme ltd"] });
  });

  it.each(["customers", "chase_pauses"])("a failed read of %s keeps the badges already shown and says so; Retry reads again", async (table) => {
    db.tables.chase_pauses = [customerPause("c1")];
    await (await openPauses()).close();
    db.failing[table] = { message: "network" };
    const page = await openPauses();
    expect(paused(page).customers).toEqual(["acme ltd"]);
    expect(db.toasts.map((t) => t.message)).toEqual(["Couldn't check which chasing is paused, so the Chasing paused marks may be out of date."]);
    db.failing = {};
    db.tables.chase_pauses = [invoicePause("i1")];
    await act(async () => db.toasts[0].retry());
    await settle();
    expect([paused(page), db.toasts]).toEqual([{ invoices: ["i1"], customers: [] }, []]);
  });

  it("a re-read that fails straight after pausing here is said, and the next open has the pause", async () => {
    const page = await openPauses();
    db.tables.chase_pauses = [invoicePause("i1")];
    db.failing.chase_pauses = { message: "network" };
    await act(async () => { await page.now().reload(); });
    expect(db.toasts).toHaveLength(1);
    await page.close();
    db.failing = {};
    expect(paused(await openPauses())).toEqual({ invoices: ["i1"], customers: [] });
    expect(db.toasts).toEqual([]);
  });

  it("an older read that answers late never replaces a newer one, on screen or in the copy", async () => {
    const releaseOld = holdReads("chase_pauses");
    const page = await openPauses();
    db.held = {};
    db.tables.chase_pauses = [invoicePause("i1")];
    await act(async () => { await page.now().reload(); });
    await releaseOld();
    expect(paused(page).invoices).toEqual(["i1"]);
    await page.close();
    holdReads("chase_pauses");
    expect(paused(await openPauses()).invoices).toEqual(["i1"]);
  });

  it("nothing is said before migration 138, when nothing was shown yet, or once the page has closed", async () => {
    db.failing.chase_pauses = { message: "no table", code: "PGRST205" };
    await (await openPauses()).close();
    expect(db.toasts).toEqual([]);
    db.failing.chase_pauses = { message: "network" };
    await (await openPauses()).close();
    expect(db.toasts).toEqual([]);
    db.failing = {};
    await (await openPauses()).close();
    db.failing.chase_pauses = { message: "network" };
    const release = holdReads("chase_pauses");
    await (await openPauses()).close();
    await release();
    expect(db.toasts).toEqual([]);
  });

  it("one company's pauses never show for another, before or after its own read", async () => {
    db.tables.chase_pauses = [invoicePause("a-1"), customerPause("c1")];
    const page = await openPauses();
    db.company = "org-b";
    db.tables.chase_pauses = [invoicePause("b-1")];
    const release = holdReads("chase_pauses");
    await page.render();
    expect(paused(page)).toEqual({ invoices: [], customers: [] });
    await release();
    expect(paused(page)).toEqual({ invoices: ["b-1"], customers: [] });
  });

  it("an answer that comes once the person has left is not kept", async () => {
    db.tables.chase_pauses = [invoicePause("i1")];
    const release = holdReads("chase_pauses");
    await (await openPauses()).close();
    (await import("@/lib/kept-lists")).forgetKeptLists();
    await release();
    holdReads("chase_pauses");
    expect(paused(await openPauses())).toEqual({ invoices: [], customers: [] });
  });

  it("goes with the other kept lists when the person signs out or changes", async () => {
    db.tables.chase_pauses = [invoicePause("i1")];
    await (await openPauses()).close();
    (await import("@/lib/kept-lists")).forgetKeptLists();
    holdReads("chase_pauses");
    expect(paused(await openPauses())).toEqual({ invoices: [], customers: [] });
  });
});

describe("useChasePauses: reads only the paused customers", () => {
  it("none when no customer is paused; a hundred ids at a time when many are", async () => {
    db.tables.chase_pauses = [invoicePause("i1")];
    await (await openPauses()).close();
    expect(db.reads.map((read) => read.table)).toEqual(["chase_pauses"]);
    db.reads = [];
    db.tables.customers = Array.from({ length: 400 }, (_, i) => ({ id: `c${i}`, name: `Customer ${i}` }));
    db.tables.chase_pauses = Array.from({ length: 250 }, (_, i) => customerPause(`c${i}`));
    const page = await openPauses();
    expect(page.now().customers.size).toBe(250);
    expect(db.reads.map((read) => [read.table, read.ids])).toEqual([
      ["chase_pauses", undefined], ["chase_pauses", undefined], // read in pages: exactly 250 could be a server's cap, so the next page is asked for
      ["customers", 100], ["customers", 100], ["customers", 50],
    ]);
  });
});
