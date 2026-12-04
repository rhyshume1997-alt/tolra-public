/**
 * Unit tests proving accountingConnection and /api/accounting/[provider]/[action] fail closed (HTTP 503) on transient
 * accounting_cloud_connections_ready RPC failures instead of falsely answering 200 { configured: false }, while keeping
 * pre-migration missing RPCs (PGRST202 / 42883 / schema cache) and explicit `false` returning null / { configured: false }.
 */
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  rpcResult: { data: true, error: null } as { data: unknown; error: { code?: string; message?: string } | null } | "throw",
}));

const serviceClient = vi.hoisted(() => ({
  rpc: vi.fn(async (name: string) => {
    if (name !== "accounting_cloud_connections_ready") return { data: null, error: null };
    if (state.rpcResult === "throw") throw new Error("network reset");
    return state.rpcResult;
  }),
  from: () => ({
    select: () => ({
      eq: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  jsonError: (error: string, status: number) => NextResponse.json({ error }, { status }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  requireProfile: async () => ({
    profile: { organization_id: "org-1" },
    user: { id: "admin-1" },
    session: { support: false, read_only: false },
    supabase: {
      auth: {
        mfa: {
          getAuthenticatorAssuranceLevel: async () => ({
            data: { currentLevel: "aal2", currentAuthenticationMethods: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) }] },
            error: null,
          }),
        },
      },
      from: serviceClient.from,
      rpc: vi.fn(),
    },
  }),
}));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdminClient: () => serviceClient,
}));

import { GET, POST } from "@/app/api/accounting/[provider]/[action]/route";
import { accountingConnection } from "@/lib/accounting/connections";
import { AccountingReadinessUnavailableError } from "@/lib/accounting/types";

const ENV_KEYS = ["SAGE_CLIENT_ID", "SAGE_CLIENT_SECRET", "SAGE_REDIRECT_URI", "INTEGRATIONS_ENCRYPTION_KEY"] as const;
const savedEnv: Record<string, string | undefined> = {};

const ctx = (action: string, provider = "sage") => ({ params: Promise.resolve({ provider, action }) });

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.SAGE_CLIENT_ID = "sage-client";
  process.env.SAGE_CLIENT_SECRET = "sage-secret";
  process.env.SAGE_REDIRECT_URI = "https://tolra.example.test/api/accounting/sage/callback";
  process.env.INTEGRATIONS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  state.rpcResult = { data: true, error: null };
  serviceClient.rpc.mockClear();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("accountingConnection readiness fail-closed", () => {
  const callConnection = () =>
    accountingConnection("sage", {
      userClient: serviceClient as never,
      service: serviceClient as never,
      org: "org-1",
      userId: "admin-1",
    });

  it("returns null (not configured) when the readiness RPC is not installed yet (PGRST202 / 42883 / schema cache)", async () => {
    for (const error of [
      { code: "PGRST202", message: "Could not find the function public.accounting_cloud_connections_ready" },
      { code: "42883", message: "function accounting_cloud_connections_ready() does not exist" },
      { message: "Could not find the function public.accounting_cloud_connections_ready in the schema cache" },
    ]) {
      state.rpcResult = { data: null, error };
      expect(await callConnection()).toBeNull();
      const res = await GET(new Request("https://tolra.example.test/api/accounting/sage/status"), ctx("status"));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ configured: false, status: "not_connected" });
    }
  });

  it("returns null (not configured) when the readiness RPC succeeds and answers false", async () => {
    state.rpcResult = { data: false, error: null };
    expect(await callConnection()).toBeNull();
    const res = await GET(new Request("https://tolra.example.test/api/accounting/sage/status"), ctx("status"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ configured: false, status: "not_connected" });
  });

  it("throws AccountingReadinessUnavailableError and returns HTTP 503 on transient DB errors (never 200 configured:false)", async () => {
    for (const failure of [
      { data: null, error: { code: "57P01", message: "terminating connection due to administrator command" } },
      { data: null, error: { code: "XX000", message: "internal database error" } },
      "throw" as const,
    ]) {
      state.rpcResult = failure;
      await expect(callConnection()).rejects.toBeInstanceOf(AccountingReadinessUnavailableError);

      const statusRes = await GET(new Request("https://tolra.example.test/api/accounting/sage/status"), ctx("status"));
      expect(statusRes.status).toBe(503);
      expect(await statusRes.json()).toEqual({ error: "Accounting status is temporarily unavailable. Try again." });

      const connectRes = await POST(new Request("https://tolra.example.test/api/accounting/sage/connect", { method: "POST" }), ctx("connect"));
      expect(connectRes.status).toBe(503);

      const callbackRes = await GET(new Request("https://tolra.example.test/api/accounting/sage/callback?code=abc&state=12345678901234567890"), ctx("callback"));
      expect(callbackRes.status).toBe(303);
      expect(callbackRes.headers.get("location")).toContain("/admin/integrations?accounting=sage&result=failed");
    }
  });

  it("returns configured: true when credentials, encryption key, and readiness RPC all succeed", async () => {
    state.rpcResult = { data: true, error: null };
    expect(await callConnection()).not.toBeNull();
    const res = await GET(new Request("https://tolra.example.test/api/accounting/sage/status"), ctx("status"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ configured: true, status: "not_connected" });
  });
});
