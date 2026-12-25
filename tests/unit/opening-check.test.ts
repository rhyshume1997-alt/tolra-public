/**
 * BOUNDARY (tests, module 1, Sign-in): the questions a signed-in page opens with (lib/opening-check.ts).
 * Proves: they go out together, the auth server's first; a check is used by one load, only for the very sign-in it was asked for, and only while it is
 * young; rows that name somebody else are never handed over.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserResponse } from "@supabase/supabase-js";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));

import { OPENING_CHECK_MS, createOpeningCheck, type OpeningRows, type OpeningSource } from "@/lib/opening-check";

const rowsOf = (id: string, session = id): OpeningRows => ({
  profile: { data: { id, active: true }, error: null }, organizations: { data: [], error: null }, session: { data: { user_id: session }, error: null },
});
let log: string[];
let clock: number;
let era: number;
let may: boolean;
let stored: Awaited<ReturnType<OpeningSource["stored"]>>;
let rows: (userId: string) => Promise<OpeningRows>;
let userAnswers: Promise<void>;
let opening: ReturnType<typeof createOpeningCheck>;
const settle = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };

beforeEach(() => {
  log = []; clock = 0; era = 0; may = true;
  stored = { userId: "ann", accessToken: "t1" };
  rows = async (id) => rowsOf(id);
  userAnswers = Promise.resolve();
  opening = createOpeningCheck({
    stored: async () => stored,
    user: async (signIn) => {
      const read = await signIn;
      log.push(`auth ${read && "accessToken" in read ? read.accessToken : read ? "failed" : "-"}`); await userAnswers; return { data: { user: { id: "ann" } }, error: null } as unknown as UserResponse; },
    rows: (id) => { log.push(`rows ${id}`); return rows(id); },
    era: () => era,
    allowed: () => may,
  }, () => clock);
  return () => opening.drop();
});

describe("the questions a page opens with", () => {
  it("go out together, the auth server's first, without waiting for its answer", async () => {
    userAnswers = new Promise(() => undefined);
    void opening.take();
    await settle();
    expect(log).toEqual(["auth t1", "rows ann"]);
  });

  it("are asked once for a load that finds them on their way, and again for the next load", async () => {
    expect(await opening.begin()).toBe("ann");
    await opening.begin();
    const check = await opening.take();
    expect((await check.user).data.user?.id).toBe("ann");
    expect(await check.rowsFor("ann")).toEqual(rowsOf("ann"));
    expect(log).toEqual(["auth t1", "rows ann"]);
    expect(check.askedAt).toBe(0);
    clock = 50;
    expect((await opening.take()).askedAt).toBe(50);
    expect(log).toHaveLength(4);
  });

  it.each([
    ["another sign-in is stored now", () => { stored = { userId: "bob", accessToken: "t2" }; }],
    ["the same person signed in again, or passed the second step", () => { stored = { userId: "ann", accessToken: "t2" }; }],
    ["nobody is signed in now", () => { stored = null; }],
    ["the person signed out, switched company or was refused", () => { era += 1; }],
    ["it is too old", () => { clock += OPENING_CHECK_MS; }],
  ])("are asked again when %s", async (_what, change) => {
    await opening.begin();
    change();
    await opening.take();
    await settle();
    expect(log.filter((line) => line.startsWith("auth"))).toHaveLength(2);
  });

  it("are not asked ahead while the session is ending or the company is being switched", async () => {
    may = false;
    expect(await opening.begin()).toBeNull();
    expect(log).toEqual([]);
  });

  it("ask only the auth server when this device holds no sign-in, or one that could not be renewed", async () => {
    stored = null;
    await opening.take();
    stored = { failed: { name: "AuthRetryableFetchError", status: 0 } };
    expect(await opening.begin()).toBeNull();
    await opening.take();
    // Not handed over: the second load asks for itself.
    expect(log).toEqual(["auth -", "auth failed", "auth failed"]);
  });

  it("rows of anyone but the person the auth server named are thrown away and asked again for that person", async () => {
    const forBob = await (await opening.take()).rowsFor("bob");
    expect(forBob).toEqual(rowsOf("bob"));
    expect(log).toEqual(["auth t1", "rows ann", "rows bob"]);

    // The session changed hands between the two: the profile is hers and the company answer is not.
    log = [];
    let first = true;
    rows = async (id) => (first ? (first = false, rowsOf(id, "bob")) : rowsOf(id));
    expect(await (await opening.take()).rowsFor("ann")).toEqual(rowsOf("ann"));
    expect(log).toEqual(["auth t1", "rows ann", "rows ann"]);
  });

  it("a row that could not be read is handed on as it is: the load decides what a failure means", async () => {
    const failed = { ...rowsOf("ann"), profile: { data: null, error: { message: "Service unavailable" } } };
    rows = async () => failed;
    expect(await (await opening.take()).rowsFor("ann")).toBe(failed);
    expect(log).toHaveLength(2);
  });
});
