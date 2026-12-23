// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, shared archive hook): archiving many records at once (lib/archive.ts setArchiveMany and useArchive's setMany), with a
 * stood-in database. Pins: a few calls at a time; one failure never stops the rest; exactly the confirmed records are kept, shown and audited;
 * answers that come late, and reads begun earlier, never undo each other; one company's copy is never touched by another's. No network.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArchiveClient } from "@/lib/archive";

type Call = { p_table: string; p_id: string; p_state: string };
const db = vi.hoisted(() => ({
  company: "org-a" as string,
  states: [] as { record_id: string; state: string }[],
  readHeld: undefined as Promise<void> | undefined,
  readFails: false,
  rpc: (async () => ({ error: null })) as (name: string, args: { p_table: string; p_id: string; p_state: string }) => Promise<{ error: unknown }>,
  audit: [] as unknown[],
}));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (name: string, args: Call) => db.rpc(name, args),
    from: (table: string) => {
      const query = {
        select: () => query, eq: () => query, order: () => query,
        maybeSingle: async () => ({ data: { archive_after_months: 12 }, error: null }),
        range: async (from: number, to: number) => {
          const found = table === "record_archive_state" ? db.states.slice(from, to + 1) : [];
          const fails = db.readFails;
          await db.readHeld;
          if (fails) return { data: null, error: { message: "no answer" } };
          return { data: found, error: null };
        },
      };
      return query;
    },
  },
}));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: "office", profile: { organization_id: db.company } }) }));
vi.mock("@/lib/audit", () => ({ auditEvent: async (event: unknown) => { db.audit.push(event); } }));
vi.mock("sonner", () => ({ toast: { error: () => undefined, success: () => undefined, dismiss: () => undefined } }));

const { ageArchives, ARCHIVE_BATCH_SIZE, clearArchiveCache, phaseOf, readArchiveCache, restoreChoice, setArchiveMany, useArchive, writeArchiveCache } = await import("@/lib/archive");

const archiveAll = (ids: string[]) => ids.map((id) => ({ id, state: "archived" as const }));
const names = (n: number) => Array.from({ length: n }, (_, i) => `id-${i + 1}`);
const kept = (company = "org-a") => Object.fromEntries(readArchiveCache(company, "invoices")?.manual ?? []);
const gate = () => { let release = () => undefined as void; const held = new Promise<void>((resolve) => { release = () => resolve(); }); return { held, release }; };
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve)); });

/** Fails the ids in `failing`: "refused" as the database answers, "thrown" as a lost connection does. */
function fakeClient(failing: Record<string, "refused" | "thrown"> = {}) {
  const calls: Call[] = [];
  let running = 0;
  const seen = { calls, most: 0 };
  const client: ArchiveClient = {
    rpc: async (name, args) => {
      expect(name).toBe("set_archive_state");
      calls.push(args);
      running += 1;
      seen.most = Math.max(seen.most, running);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
      if (failing[args.p_id] === "thrown") throw new Error(`lost ${args.p_id}`);
      return { error: failing[args.p_id] ? { message: `refused ${args.p_id}` } : null };
    },
  };
  return { client, seen };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  clearArchiveCache();
  Object.assign(db, { company: "org-a", states: [], readHeld: undefined, readFails: false, rpc: async () => ({ error: null }), audit: [] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); });

describe("setArchiveMany", () => {
  it("saves each record with its own state, a few at a time, and says how far it is", async () => {
    writeArchiveCache("org-a", "invoices", 12, new Map([["id-2", "archived"]]));
    const { client, seen } = fakeClient();
    const progress: unknown[] = [];
    const changes = names(12).map((id) => ({ id, state: id === "id-2" ? "auto" as const : id === "id-3" ? "active" as const : "archived" as const }));
    const result = await setArchiveMany({ client, orgId: "org-a", table: "invoices", changes, onProgress: (p) => progress.push(p) });
    expect(result).toEqual({ confirmed: names(12), failed: [], firstError: null });
    expect(seen.calls).toEqual(changes.map(({ id, state }) => ({ p_table: "invoices", p_id: id, p_state: state })));
    expect(seen.most).toBe(ARCHIVE_BATCH_SIZE);
    expect(progress).toEqual([{ done: 5, total: 12 }, { done: 10, total: 12 }, { done: 12, total: 12 }]);
    expect(kept()).toMatchObject({ "id-1": "archived", "id-3": "active" });
    expect(kept()).not.toHaveProperty("id-2");
    expect(db.audit).toEqual(changes.map(({ id, state }) => ({ action: "UPDATE", entityTable: "invoices", entityId: id, metadata: { archive: state } })));
  });

  it("carries on past failures, and keeps and audits only what the database confirmed", async () => {
    writeArchiveCache("org-a", "invoices", 12, new Map());
    const { client, seen } = fakeClient({ "id-2": "refused", "id-7": "thrown" });
    const result = await setArchiveMany({ client, orgId: "org-a", table: "invoices", changes: archiveAll(names(8)) });
    const saved = names(8).filter((id) => id !== "id-2" && id !== "id-7");
    expect(result).toEqual({ confirmed: saved, failed: ["id-2", "id-7"], firstError: { message: "refused id-2" } });
    expect(seen.calls).toHaveLength(8);
    expect(Object.keys(kept())).toEqual(saved);
    expect(db.audit.map((event) => (event as { entityId: string }).entityId)).toEqual(saved);
  });

  it("counts a repeated id once, ignores blanks, and refuses when nothing valid is left", async () => {
    const { client, seen } = fakeClient();
    const changes = [{ id: "x", state: "archived" as const }, { id: "", state: "archived" as const }, { id: "x", state: "auto" as const }, { id: undefined as unknown as string, state: "auto" as const }];
    expect((await setArchiveMany({ client, orgId: "org-a", table: "invoices", changes })).confirmed).toEqual(["x"]);
    expect(seen.calls).toEqual([{ p_table: "invoices", p_id: "x", p_state: "archived" }]);
    await expect(setArchiveMany({ client, orgId: "org-a", table: "invoices", changes: [] })).rejects.toThrow("nothing to archive");
    await expect(setArchiveMany({ client, orgId: "org-a", table: "invoices", changes: archiveAll([" "]) })).rejects.toThrow("nothing to archive");
    expect(seen.calls).toHaveLength(1);
  });

  it("changes only this company's copy of this list, and never makes a copy from the choices alone", async () => {
    writeArchiveCache("org-b", "invoices", 12, new Map([["b-1", "archived"]]));
    writeArchiveCache("org-a", "quotes", 12, new Map());
    const { client } = fakeClient();
    await setArchiveMany({ client, orgId: "org-a", table: "invoices", changes: archiveAll(["a-1"]) });
    await setArchiveMany({ client, orgId: null, table: "invoices", changes: archiveAll(["a-2"]) });
    expect(readArchiveCache("org-a", "invoices")).toBeNull();
    expect(kept("org-b")).toEqual({ "b-1": "archived" });
    expect(readArchiveCache("org-a", "quotes")!.manual.size).toBe(0);
  });
});

describe("useArchive's setMany", () => {
  async function openPage() {
    const shown: ReturnType<typeof useArchive>[] = [];
    const Page = () => { shown.push(useArchive("invoices")); return null; };
    const root = createRoot(document.createElement("div"));
    const render = async () => { await act(async () => root.render(createElement(Page))); await settle(); };
    await render();
    return { now: () => shown[shown.length - 1], render, close: () => act(async () => root.unmount()) };
  }

  it("shows the confirmed ones on the page, and a read begun earlier never undoes them", async () => {
    db.states = [{ record_id: "old", state: "archived" }];
    const read = gate();
    db.readHeld = read.held;
    db.rpc = async (_name, { p_id }) => ({ error: p_id === "bad" ? { message: "no" } : null });
    const page = await openPage();
    await act(async () => { await page.now().setMany([...archiveAll(["n-1", "bad"]), { id: "old", state: "auto" }]); });
    expect(Object.fromEntries(page.now().manual)).toEqual({ "n-1": "archived" });
    expect(readArchiveCache("org-a", "invoices")).toBeNull();
    read.release();
    await settle();
    expect(Object.fromEntries(page.now().manual)).toEqual({ "n-1": "archived" });
    expect(kept()).toEqual({ "n-1": "archived" });
    await page.close();
  });

  it("goes on after the page closed: the copy, and the page opened again, get every answer", async () => {
    const first = await openPage();
    const answers = gate();
    db.rpc = async () => { await answers.held; return { error: null }; };
    const running = first.now().setMany(archiveAll(names(7)));
    await first.close();
    const again = await openPage();
    expect(again.now().manual.size).toBe(0);
    answers.release();
    await act(async () => { expect((await running).confirmed).toEqual(names(7)); });
    expect([...again.now().manual.keys()]).toEqual(names(7));
    expect(Object.keys(kept())).toEqual(names(7));
    await again.close();
  });

  it("answers that come after a change of company stay with the company that asked", async () => {
    const page = await openPage();
    const answers = gate();
    db.rpc = async () => { await answers.held; return { error: null }; };
    const running = page.now().setMany(archiveAll(["a-1"]));
    db.company = "org-b";
    db.states = [{ record_id: "b-1", state: "archived" }];
    await page.render();
    answers.release();
    await act(async () => { await running; });
    expect([...page.now().manual.keys()]).toEqual(["b-1"]);
    expect([kept("org-a"), kept("org-b")]).toEqual([{ "a-1": "archived" }, { "b-1": "archived" }]);
    await page.close();
  });
});

describe("useArchive's fresh", () => {
  async function openPage() {
    const shown: ReturnType<typeof useArchive>[] = [];
    const Page = () => { shown.push(useArchive("invoices")); return null; };
    const root = createRoot(document.createElement("div"));
    const render = async () => { await act(async () => root.render(createElement(Page))); await settle(); };
    await render();
    return { now: () => shown[shown.length - 1], render, close: () => act(async () => root.unmount()) };
  }

  it("is false while last visit's copy is shown, and true once this visit's own read is in", async () => {
    writeArchiveCache("org-a", "invoices", 3, new Map([["old", "archived"]]));
    const read = gate();
    db.readHeld = read.held;
    const page = await openPage();
    expect([page.now().months, page.now().manual.size, page.now().fresh]).toEqual([3, 1, false]);
    read.release();
    await settle();
    expect([page.now().months, page.now().fresh]).toEqual([12, true]);
    await page.close();
  });

  it("is false after a failed read, until Retry succeeds", async () => {
    db.readFails = true;
    const page = await openPage();
    expect(page.now().loadError).not.toBeNull();
    expect(page.now().fresh).toBe(false);
    db.readFails = false;
    await act(async () => page.now().retry());
    await settle();
    expect([page.now().loadError, page.now().fresh]).toEqual([null, true]);
    await page.close();
  });

  it("starts again when the company changes, also on the way back", async () => {
    const page = await openPage();
    expect(page.now().fresh).toBe(true);
    const read = gate();
    db.readHeld = read.held;
    for (const company of ["org-b", "org-a"]) {
      db.company = company;
      await page.render();
      expect(page.now().fresh, company).toBe(false);
    }
    read.release();
    await settle();
    expect(page.now().fresh).toBe(true);
    await page.close();
  });
});

describe("restoring really takes a record out of the archive", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  it.each([
    ["by hand, recent: back to the age rule", { final: true, finalDate: "2026-05-01" }, "archived", "auto"],
    ["by hand, old: the rule would archive it again", { final: true, finalDate: "2024-05-01" }, "archived", "active"],
    ["by the age rule alone", { final: true, finalDate: "2024-05-01" }, undefined, "active"],
    ["by hand, not finished", { final: false, finalDate: "2024-05-01" }, "archived", "auto"],
  ] as const)("archived %s", (_name, record, manual, expected) => {
    const choice = restoreChoice({ manual, ageArchived: ageArchives(record, 12, now) });
    expect(choice).toBe(expected);
    expect(phaseOf(record, manual, 12, now)).toBe("archived");
    expect(phaseOf(record, choice === "auto" ? undefined : choice, 12, now)).not.toBe("archived");
  });
});
