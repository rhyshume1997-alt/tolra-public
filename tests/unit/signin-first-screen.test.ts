/**
 * BOUNDARY (tests, module 1, Sign-in): what /api/auth/signin says about the first screen.
 * Proves: the person's own row is read with the session just made, never with the service role; the screen is named only for an account that is switched
 * on; anything else is left out of an answer that otherwise stays the same; nothing is read or said after a wrong password.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ correct: true, row: null as unknown, error: null as unknown, throws: false, readAs: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: () => undefined }), headers: async () => new Headers() }));
vi.mock("@/lib/server/login", async (original) => ({
  ...(await original<typeof import("@/lib/server/login")>()),
  withinLimit: async () => true, recentHits: async () => 0, resolveLoginEmail: async () => "ann@example.test",
}));
vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdminClient: () => ({ from: (table: string) => ({ select: () => { h.readAs.push(`service role: ${table}`); throw new Error("not here"); }, update: () => ({ eq: async () => ({ error: null }) }) }) }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { signInWithPassword: async () => (h.correct ? { data: { user: { id: "ann" } }, error: null } : { data: { user: null }, error: { name: "AuthApiError", status: 400, message: "Invalid login credentials" } }) },
    from: (table: string) => ({ select: () => ({ eq: (column: string, value: string) => ({ maybeSingle: async () => { h.readAs.push(`person: ${table} ${column}=${value}`); if (h.throws) throw new Error("no answer"); return { data: h.row, error: h.error }; } }) }) }),
  }),
}));

import { POST } from "@/app/api/auth/signin/route";

const post = async () => {
  const res = await POST(new Request("https://app.test/api/auth/signin", { method: "POST", body: JSON.stringify({ identifier: "ann", password: "Right-pass-9" }), headers: { "x-real-ip": "203.0.113.9" } }));
  return { status: res.status, body: await res.json() };
};
const row = (extra: object = {}) => ({ id: "ann", active: true, role: "office", secondary_role: null, ...extra });

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  Object.assign(h, { correct: true, row: row(), error: null, throws: false, readAs: [] });
});

describe("the first screen after a correct password", () => {
  it.each([
    ["an admin", row({ role: "admin" }), "/select-role"],
    ["a person with two views", row({ secondary_role: "workshop" }), "/select-role"],
    ["a person with one view", row(), "/dashboard"],
  ])("is named for %s, from their own row read as them", async (_who, data, opens) => {
    h.row = data;
    expect(await post()).toEqual({ status: 200, body: { ok: true, opens } });
    expect(h.readAs).toEqual(["person: user_profiles id=ann"]);
  });

  it.each([
    ["switched off", () => { h.row = row({ active: false }); }],
    ["not known to be switched on", () => { h.row = row({ active: null }); }],
    ["missing", () => { h.row = null; }],
    ["without a role", () => { h.row = row({ role: null }); }],
    ["somebody else's", () => { h.row = row({ id: "bob" }); }],
    ["unread", () => { h.error = { message: "Service unavailable" }; }],
    ["unread, with no answer at all", () => { h.throws = true; }],
  ])("is not named when the row is %s", async (_what, make) => {
    make();
    expect(await post()).toEqual({ status: 200, body: { ok: true } });
  });

  it("nothing is read or said after a wrong password", async () => {
    h.correct = false;
    expect(await post()).toEqual({ status: 401, body: { error: "Invalid username or password" } });
    expect(h.readAs).toEqual([]);
  });
});
