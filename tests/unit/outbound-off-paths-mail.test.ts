// OUTBOUND-OFF PATHS, part 1: the Microsoft mailbox routes (compose new, reply, forward) and the inbound side.
// With EMAIL_RECIPIENT_DOMAINS set to a domain nobody uses ("outbound-off.invalid"), every send must be refused before Microsoft Graph's
// sendMail / reply / forward is called, no 'send' is reserved or recorded as accepted, and inbound reading keeps working.
// Inputs: the REAL route handlers (app/api/mail/*) and the real lib/m365 code; auth and the database are fakes; fetch is a counting fake
// (nothing leaves the test). Must not change: a restricted deployment writes to nobody outside its list.
import { readFileSync } from "node:fs";
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => null }));

const ORG = "org-a";
const INBOUND = "11111111-1111-4111-8111-111111111111";
const state = vi.hoisted(() => ({ rpcs: [] as string[], tables: {} as Record<string, Array<Record<string, unknown>>> }));
function chain(rows: Array<Record<string, unknown>>) {
  const q: unknown = new Proxy({}, { get: (_t, p) => (p === "then" ? (res: (v: unknown) => unknown) => res({ data: rows, error: null }) : p === "maybeSingle" || p === "single" ? async () => ({ data: rows[0] ?? null, error: null }) : () => q) });
  return q;
}
const supabase = {
  from: (table: string) => chain(state.tables[table] ?? []),
  rpc: async (name: string) => {
    state.rpcs.push(name);
    if (name === "reserve_mail_send") return { data: { send_id: "s-1", history_id: "h-1" }, error: null };
    return { data: null, error: null };
  },
};
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  clientIp: () => "127.0.0.1",
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: vi.fn(async () => ({ supabase, user: { id: "u-1" }, profile: { id: "u-1", organization_id: ORG, role: "admin", secondary_role: null }, session: { support: false } })),
}));
vi.mock("@/lib/integrations/microsoft/token-source", () => ({ getDelegatedAccessToken: async () => "fake-token" }));

import { POST as composePOST } from "@/app/api/mail/send/route";
import { POST as replyPOST } from "@/app/api/mail/reply/route";
import { POST as forwardPOST } from "@/app/api/mail/forward/route";
import { POST as pollPOST } from "@/app/api/mail/poll/route";
import { listMyInbox } from "@/lib/integrations/microsoft/inbox";

const fetched: Array<{ url: string; method: string }> = [];
const fakeFetch = vi.fn(async (input: unknown, init?: { method?: string }) => {
  const url = String(input);
  fetched.push({ url, method: init?.method ?? "GET" });
  if (/\/messages\/[^/?]+\?\$select=from/.test(url)) return Response.json({ from: { emailAddress: { address: "customer@example.com" } } });
  if (/mailFolders\/inbox\/messages|\/me\/messages|\/inbox/i.test(url) && (init?.method ?? "GET") === "GET") return Response.json({ value: [] });
  return new Response(null, { status: 202 });
});
const sendCalls = () => fetched.filter((f) => f.method !== "GET" && !/login\.microsoftonline/.test(f.url));
const req = (path: string, body: unknown) => new Request(`https://app.test${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const OFF = "outbound-off.invalid";
beforeEach(() => {
  fetched.length = 0; fakeFetch.mockClear(); state.rpcs = [];
  state.tables = { inbound_emails: [{ id: INBOUND, graph_message_id: "g-1", subject: "Hello", rfq_id: null }], customers: [{ email: "customer@example.com" }], rfqs: [] };
  vi.stubGlobal("fetch", fakeFetch);
  vi.stubEnv("EMAIL_RECIPIENT_DOMAINS", OFF);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("outbound off: Microsoft mailbox routes refuse before Graph is asked to send", () => {
  it("compose new mail (POST /api/mail/send): 403, no Graph send, nothing reserved", async () => {
    const res = await composePOST(req("/api/mail/send", { to: "customer@example.com", subject: "Hi", body: "Hello" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Recipient not allowed" });
    expect(sendCalls()).toEqual([]);
    expect(state.rpcs).not.toContain("reserve_mail_send");
    expect(state.rpcs).not.toContain("complete_mail_send");
  });
  it("reply (POST /api/mail/reply), default recipient = the sender: 403, the reply is never posted, nothing reserved", async () => {
    const res = await replyPOST(req("/api/mail/reply", { inboundEmailId: INBOUND, comment: "Thanks" }));
    expect(res.status).toBe(403);
    expect(sendCalls()).toEqual([]);
    expect(fetched.every((f) => f.method === "GET")).toBe(true); // only the read of the sender's address
    expect(state.rpcs).not.toContain("reserve_mail_send");
  });
  it("forward (POST /api/mail/forward): 403, no Graph forward, nothing reserved", async () => {
    const res = await forwardPOST(req("/api/mail/forward", { inboundEmailId: INBOUND, to: "someone@example.com", comment: "FYI" }));
    expect(res.status).toBe(403);
    expect(sendCalls()).toEqual([]);
    expect(state.rpcs).not.toContain("reserve_mail_send");
  });
  it("no response from a refused mail route claims 'accepted' or 'sent'", async () => {
    for (const res of [
      await composePOST(req("/api/mail/send", { to: "customer@example.com", subject: "Hi", body: "Hello" })),
      await forwardPOST(req("/api/mail/forward", { inboundEmailId: INBOUND, to: "someone@example.com" })),
      await replyPOST(req("/api/mail/reply", { inboundEmailId: INBOUND, comment: "x" })),
    ]) expect(JSON.stringify(await res.json())).not.toMatch(/accepted|"sent"/);
  });
  it("control: the same compose on an unrestricted deployment reaches Graph (so the switch is the only difference)", async () => {
    vi.stubEnv("EMAIL_RECIPIENT_DOMAINS", "");
    const res = await composePOST(req("/api/mail/send", { to: "customer@example.com", subject: "Hi", body: "Hello" }));
    expect(res.status).toBe(200);
    expect(sendCalls().length).toBe(1);
    expect(sendCalls()[0].url).toMatch(/\/sendMail$/);
  });
});

describe("outbound off: inbound reading is unaffected", () => {
  it("POST /api/mail/poll still runs (200) with the switch set, and only ever GETs from Graph", async () => {
    const res = await pollPOST(req("/api/mail/poll", {}));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ read: 0, inserted: 0 });
    expect(fetched.some((f) => /graph\.microsoft\.com/.test(f.url))).toBe(true);
    expect(fetched.every((f) => f.method === "GET")).toBe(true);
    expect(fetched.some((f) => /sendMail|\/reply|\/forward/.test(f.url))).toBe(false);
  });
  it("lib/integrations/microsoft/inbox.ts listMyInbox reads a message with the switch set (fake fetch, GET only)", async () => {
    const calls: string[] = [];
    const f = (async (url: unknown, init?: { method?: string }) => { calls.push(`${init?.method} ${String(url)}`); return Response.json({ value: [{ id: "m-1", receivedDateTime: "2026-01-01T00:00:00Z", subject: "Hi" }] }); }) as typeof fetch;
    const out = await listMyInbox("fake-token", { since: "2025-12-31T00:00:00Z" }, f);
    expect(out.messages.map((m) => m.id)).toEqual(["m-1"]);
    expect(calls.every((c) => c.startsWith("GET "))).toBe(true);
  });
  it("the mailbox pass and the poll routes contain no sending code (static)", () => {
    for (const file of ["lib/integrations/microsoft/inbox.ts", "app/api/cron/mail-poll/route.ts", "app/api/mail/poll/route.ts", "app/api/mail/check/route.ts", "app/api/mail/status/route.ts", "app/api/mail/resolve/route.ts",
      "app/api/mail/replied/route.ts", "lib/integrations/microsoft/replied.ts"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/sendCompanyEmail|sendMail|replyToMessage|forwardMessage|resendFromEnv|reserve_mail_send|sendAndLog|\/sendMail/);
    }
  });
});
