/**
 * BOUNDARY (module 7, Shell): a page's list read that starts at the tap (lib/early-read.ts), with pretend pages.
 * Outputs: proof that it is handed over once, only to the page, person and question it was started for and only while it is fresh, that it is
 * dropped and stopped otherwise, and that nothing starts without a person, offline, on the way out or while any tab switches company.
 * Must not change: a read that is handed over too widely would show one person's or one filter's rows as another's.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));

import { createEarlyReads, EARLY_READ_MS, earlyReadPerson, earlyReadsFor, type EarlyVisit, mayReadNow, type PageRead } from "@/lib/early-read";
import { ORGANIZATION_SWITCH_KEY, sessionEnding } from "@/lib/access-recheck";
import { forgetKeptLists } from "@/lib/kept-lists";

const SAM = { owner: "org-a:sam", orgId: "org-a", userId: "sam", role: "admin" };
const JO = { owner: "org-b:jo", orgId: "org-b", userId: "jo", role: "admin" };

describe("lib/early-read", () => {
  let started: { visit: EarlyVisit; signal: AbortSignal }[] = [];
  let answer: () => Promise<unknown> = async () => ["row"];
  let clock = 0;
  let allowed = true;
  /** The companies that were asked about. */
  let askedFor: string[] = [];
  const page: PageRead = {
    question: ({ params }) => (params.get("tab") === "none" ? null : `tab ${params.get("tab") ?? "all"}`),
    ask: (visit, signal) => { started.push({ visit, signal }); return { answer: answer() }; },
  };
  const make = () => createEarlyReads({ "/list": async () => page, "/other": async () => page }, (orgId) => { askedFor.push(orgId); return allowed; }, () => clock);
  const ready = async () => { const reads = make(); reads.forPerson(SAM); await reads.load("/list"); await reads.load("/other"); return reads; };

  beforeEach(() => { vi.useFakeTimers(); started = []; answer = async () => ["row"]; clock = 0; allowed = true; askedFor = []; });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("a press and its click start one read, and the page takes that same read over, once", async () => {
    const reads = await ready();
    reads.start("/list");
    reads.start("/list");
    expect(started).toHaveLength(1);
    expect(started[0].visit).toMatchObject({ path: "/list", orgId: "org-a", userId: "sam", role: "admin" });
    expect(await reads.take("/list", SAM.owner, "tab all")!.answer).toEqual(["row"]);
    expect(started[0].signal.aborted).toBe(false);
    expect(reads.take("/list", SAM.owner, "tab all")).toBeNull();
  });

  it.each([
    ["another question", "/list", SAM.owner, "tab open"],
    ["another person or company", "/list", JO.owner, "tab all"],
    ["nobody known yet", "/list", null, "tab all"],
  ])("is not handed over for %s, and is stopped", async (_name, at, owner, question) => {
    const reads = await ready();
    reads.start("/list");
    expect(reads.take(at, owner, question)).toBeNull();
    expect(started[0].signal.aborted).toBe(true);
    expect(reads.take("/list", SAM.owner, "tab all")).toBeNull();
  });

  it("what the link asks for is part of the question", async () => {
    const reads = await ready();
    reads.start("/list?tab=open#row");
    expect(reads.take("/list", SAM.owner, "tab open")).not.toBeNull();
    reads.start("/list?tab=none");
    expect(started).toHaveLength(1);
  });

  it("is too old after EARLY_READ_MS, and is stopped then even when no page ever comes", async () => {
    const reads = await ready();
    reads.start("/list");
    clock = EARLY_READ_MS;
    expect(reads.take("/list", SAM.owner, "tab all")).toBeNull();
    reads.start("/list");
    vi.advanceTimersByTime(EARLY_READ_MS);
    expect(started[1].signal.aborted).toBe(true);
  });

  it("another page tapped, a finger that only scrolled, another person and a session on its way out all stop it", async () => {
    for (const leave of [(r: Awaited<ReturnType<typeof ready>>) => r.start("/other"), (r: Awaited<ReturnType<typeof ready>>) => r.start("/no-read"), (r: Awaited<ReturnType<typeof ready>>) => r.drop(), (r: Awaited<ReturnType<typeof ready>>) => r.forPerson(JO), (r: Awaited<ReturnType<typeof ready>>) => r.forget()]) {
      started = [];
      const reads = await ready();
      reads.start("/list");
      leave(reads);
      expect(started[0].signal.aborted).toBe(true);
      expect(reads.take("/list", SAM.owner, "tab all")).toBeNull();
    }
    const reads = await ready();
    reads.start("/list");
    allowed = false;
    expect(reads.take("/list", SAM.owner, "tab all")).toBeNull();
  });

  it("nothing is started for nobody, while it isn't allowed, or for a page without a read", async () => {
    const reads = await ready();
    reads.start("/no-read");
    allowed = false;
    reads.start("/list");
    allowed = true;
    reads.forget();
    reads.start("/list");
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveLength(0);
  });

  it("a read whose code is still coming starts when it is there, unless its page has asked by itself or somebody else is signed in", async () => {
    const opened = async (between: (reads: ReturnType<typeof make>) => void) => {
      started = [];
      const reads = make();
      reads.forPerson(SAM);
      reads.start("/list");
      expect(reads.waitsFor("/list")).toBe(true);
      between(reads);
      await vi.advanceTimersByTimeAsync(0);
      return started.length;
    };
    expect(await opened(() => {})).toBe(1);
    expect(await opened((reads) => { expect(reads.take("/list", SAM.owner, "tab all")).toBeNull(); })).toBe(0);
    expect(await opened((reads) => reads.forPerson(JO))).toBe(0);
    expect(await opened((reads) => reads.start("/no-read"))).toBe(0);
    expect(await opened(() => { allowed = false; })).toBe(0);
  });

  it("a read that fails is told to the page that takes it, and is nobody's error when none does", async () => {
    answer = async () => { throw new Error("no answer"); };
    const reads = await ready();
    reads.start("/list");
    await expect(reads.take("/list", SAM.owner, "tab all")!.answer).rejects.toThrow("no answer");
    reads.start("/list");
    await vi.advanceTimersByTimeAsync(0);
    reads.drop();
  });

  it("whether it may is asked for the person's own company: at the tap, once the code is in, and for the page that takes it", async () => {
    const reads = make();
    reads.forPerson(SAM);
    reads.start("/list");
    expect(askedFor).toEqual(["org-a"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(askedFor).toEqual(["org-a", "org-a"]);
    expect(reads.take("/list", SAM.owner, "tab all")).not.toBeNull();
    expect(askedFor).toEqual(["org-a", "org-a", "org-a"]);
  });

  it("another tab that is leaving this company holds the reads back, one that is leaving another company does not", () => {
    vi.stubGlobal("navigator", { onLine: true });
    const store = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => store.get(key) ?? null } });
    expect(mayReadNow("org-a")).toBe(true);
    store.set(ORGANIZATION_SWITCH_KEY, JSON.stringify({ at: Date.now(), leaving: "org-a" }));
    expect(mayReadNow("org-a")).toBe(false);
    expect(mayReadNow("org-b")).toBe(true);
  });

  it("the shared one forgets the person with the kept lists, and starts nothing offline or while the session is ending", () => {
    earlyReadsFor(SAM);
    expect(earlyReadPerson()).toEqual(SAM);
    forgetKeptLists();
    expect(earlyReadPerson()).toBeNull();
    vi.stubGlobal("navigator", { onLine: true });
    expect(mayReadNow("org-a")).toBe(true);
    sessionEnding.value = true;
    expect(mayReadNow("org-a")).toBe(false);
    sessionEnding.value = false;
    vi.stubGlobal("navigator", { onLine: false });
    expect(mayReadNow("org-a")).toBe(false);
  });

  it("the frame of every page holds only how to fetch a page's read, never the read itself", () => {
    const listed = readFileSync(path.resolve(__dirname, "../../lib/early-read-pages.ts"), "utf8");
    expect(listed.match(/^import (?!type )/gm)).toBeNull();
  });
});
