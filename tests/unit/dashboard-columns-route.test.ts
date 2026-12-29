// Exercise the real dashboard handlers against a request-bound fake. A successful GET must never
// permit a stale company, a support session or an arbitrary columns patch to write.
import { describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { GET, POST } from "@/app/(dashboard)/dashboard/columns/route";

const { profile, client } = vi.hoisted(() => ({ profile: vi.fn(), client: vi.fn() }));
vi.mock("@/lib/server/auth", async (load) => ({
  ...await load<typeof import("@/lib/server/auth")>(), requireProfile: profile, createSupabaseServerClient: client,
}));

const url = "https://example.test/dashboard/columns";
const change = { userId: "u", orgId: "a", dashboard: ["open-jobs"] };
function post(body: unknown = change, origin = "https://example.test") {
  return POST(new Request(url, { method: "POST", headers: {
    origin, "content-type": "application/json", "sec-fetch-site": "same-origin",
  }, body: JSON.stringify(body) }));
}

function setup() {
  const session = { user_id: "u", organization_id: "a", role: "office", secondary_role: null,
    platform_admin: false, support: false, read_only: false, hidden_sections: [], needs_choice: false };
  const row = { organization_id: "a", hidden_columns: { jobs: ["price"] }, updated_at: "2026-12-01T00:00:00Z" };
  const saved: { data: { organization_id: string } | null } = { data: { organization_id: "a" } };
  const write = { eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), maybeSingle: () => saved };
  const update = vi.fn(() => write);
  const read = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: () => ({ data: row }), update };
  const live = { ...session };
  const account = { id: "u", active: true, must_change_password: false };
  const user = { ...read, maybeSingle: () => ({ data: account }) };
  const supabase = {
    auth: { getUser: () => ({ data: { user: { id: "u" } } }) },
    from: (table: string) => table === "user_profiles" ? user : read,
    rpc: (name: string) => ({ data: name === "has_org_role" ? true : name === "current_user_organization_id" ? "a" : live }),
  };
  client.mockResolvedValue(supabase);
  profile.mockResolvedValue({ profile: { id: "u", organization_id: "a" }, user: { id: "u" }, session, supabase });
  return { update, write, row, saved, live, account };
}

describe("dashboard opening columns", () => {
  it("returns only the current identity and never caches the result", async () => {
    const { update } = setup();
    const response = await GET(new Request(url));
    expect(await response.json()).toEqual({ userId: "u", orgId: "a" });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(update).not.toHaveBeenCalled();
    profile.mockResolvedValue(NextResponse.json({}, { status: 401 }));
    expect((await post()).status).toBe(401);
  });
  it("requires a live active profile with no pending password change", async () => {
    const { account } = setup();
    account.active = false;
    expect((await GET(new Request(url))).status).toBe(403);
    account.active = true;
    account.must_change_password = true;
    expect((await GET(new Request(url))).status).toBe(403);
  });
  it.each([{ support: true }, { user_id: "x" }, { organization_id: "b" }, { platform_admin: true },
    { role: "admin" }, { needs_choice: true }, { hidden_sections: ["jobs"] }, { secondary_role: "admin" },
    { read_only: null }, { read_only: true }, { support: undefined }])("rejects changed or malformed access %j", async patch => {
    const { update, live } = setup();
    Object.assign(live, patch);
    expect((await GET(new Request(url))).status).toBe(403);
    expect((await post()).status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });
  it("rejects other origins, accounts, tenants, stale settings and non-office keys", async () => {
    const { update, row } = setup();
    expect((await post(change, "https://other.test")).status).toBe(403);
    for (const patch of [{ userId: "x" }, { orgId: "b" }, { dashboard: ["money-owed"] }, { dashboard: [] }]) {
      expect((await post({ ...change, ...patch })).ok).toBe(false);
    }
    Object.assign(row.hidden_columns, { dashboard: ["open-quotes"] });
    expect((await post()).status).toBe(409);
    expect(update).not.toHaveBeenCalled();
  });
  it("pins the company and row version, preserves other screens and detects a lost race", async () => {
    const { update, write, row, saved } = setup();
    expect((await post()).status).toBe(204);
    expect(profile).toHaveBeenCalledWith(["office"]);
    expect(write.eq.mock.calls).toEqual([["organization_id", "a"], ["updated_at", row.updated_at]]);
    expect(update).toHaveBeenCalledWith({ hidden_columns: { jobs: ["price"], dashboard: change.dashboard }, updated_at: expect.any(String) });
    saved.data = null;
    expect((await post()).status).toBe(409);
  });
});

it("only accepts an early profile that matches the independently verified user", async () => {
  const { account } = setup();
  const check = (user: string) => GET(new Request(url, { headers: { "x-tolra-columns-user": user } }));
  expect((await check("another")).status).toBe(403);
  expect((await check("u")).status).toBe(200);
  account.active = false;
  expect((await check("u")).status).toBe(403);
});
