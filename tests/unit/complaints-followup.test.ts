// Boundary: the complaints follow-up (after #791 and #792): the send route's switch check for a complaint reply, the mailer's
// no-user-means-draft list, the register's open complaints, and a Close that only closes the dialog once it saved.
// Behaviour tests: mocks only (no database, no provider, no network). Must not be loosened to get a change through.
import { readFileSync } from "node:fs";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => { throw new Error("service role used"); } }));

const ORG = "o-1";
const COMPLAINT = "88888888-8888-4888-8888-888888888888";
const state = vi.hoisted(() => ({ switchAnswer: { data: true, error: null } as { data: unknown; error: unknown }, rpcs: [] as string[], tables: {} as Record<string, Array<Record<string, unknown>>> }));
function builder(table: string) {
  let rows = [...(state.tables[table] ?? [])];
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
    limit: (n: number) => { rows = rows.slice(0, n); return q; },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return q;
}
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: vi.fn(async () => ({
    supabase: { from: (t: string) => builder(t), rpc: async (fn: string) => { state.rpcs.push(fn); return state.switchAnswer; } },
    user: { id: "u-1" }, profile: { id: "u-1", organization_id: ORG, role: "office" }, session: { support: false },
  })),
}));
const mailer = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/email/send-company-email", async (original) => {
  const real = await original<typeof import("@/lib/email/send-company-email")>();
  return { ...real, sendCompanyEmail: vi.fn(async (input: Record<string, unknown>) => { mailer.calls.push(input); return { ok: true, mode: "sent", provider: "resend", historyId: "h-1" }; }) };
});

import { POST } from "@/app/api/email/send/route";
import type { Complaint } from "@/lib/complaints/complaints";
import { COMPLAINTS_OFF_NOTICE, COMPLAINTS_ON_MARKER } from "@/lib/complaints/complaints";
import { CLOSED_CAP_NOTICE, CLOSED_COMPLAINTS_SHOWN, attemptSave, closeComplaint, closedHistoryCapped, loadComplaints } from "@/lib/complaints/store";

const post = (body: Record<string, unknown>) => POST(new Request("http://localhost/api/email/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const reply = { kind: "complaint", record_id: COMPLAINT, to: ["buyer@customer.test"], subject: "Your complaint", text: "We have received it.", idempotency_key: "complaint-key-0001" };

describe("POST /api/email/send for a complaint reply follows the company's switch", () => {
  beforeEach(() => {
    mailer.calls = [];
    state.rpcs = [];
    state.switchAnswer = { data: true, error: null };
    state.tables = {
      complaints: [{ id: COMPLAINT, organization_id: ORG, customer_id: null, customer_email: "buyer@customer.test" }],
      organization_settings: [{ organization_id: ORG, hidden_nav: [COMPLAINTS_ON_MARKER] }],
    };
  });
  it("switched on (the company's complaints:on marker in its settings): the reply is sent once", async () => {
    expect((await post(reply)).status).toBe(200);
    expect(mailer.calls).toHaveLength(1);
  });
  it("switched off again (marker gone, no settings row, or other markers only): 403, nothing sent, even for an existing complaint", async () => {
    for (const settings of [[{ organization_id: ORG, hidden_nav: [] }], [{ organization_id: ORG, hidden_nav: null }], [{ organization_id: ORG, hidden_nav: ["inbox-flow:on"] }], []]) {
      state.tables.organization_settings = settings;
      const response = await post(reply);
      expect(response.status, JSON.stringify(settings)).toBe(403);
      expect((await response.json()).error).toBe(COMPLAINTS_OFF_NOTICE);
    }
    expect(mailer.calls).toHaveLength(0);
  });
  it("another company's complaint is still 'not found' (the switch isn't asked about it)", async () => {
    state.tables.complaints[0].organization_id = "o-2";
    expect((await post(reply)).status).toBe(404);
    expect(state.rpcs).toEqual([]);
  });
  it("other kinds never ask about the switch", async () => {
    state.tables.delivery_notes = [{ id: COMPLAINT, organization_id: ORG, customer: "Customer Ltd", customer_id: null, customer_email: "buyer@customer.test", dn_number: "DN-1", job_ref: null, sales_order_id: null }];
    state.tables.customers = [{ organization_id: ORG, name: "Customer Ltd", email: "buyer@customer.test" }];
    const response = await post({ ...reply, kind: "delivery_note", subject: "DN-1" });
    expect(response.status).toBe(200);
    expect(state.rpcs).toEqual([]);
  });
});

describe("the mailer: a message with no signed-in user is a draft for these kinds too", () => {
  it("complaint, credit_note and sales_order with no signed-in user are saved as drafts, never sent", async () => {
    const { sendCompanyEmail } = await vi.importActual<typeof import("@/lib/email/send-company-email")>("@/lib/email/send-company-email");
    const send = vi.fn(async () => ({ outcome: "accepted", detail: "ok", providerMessageId: "re_1" }));
    const provider = { name: "resend", send } as never;
    let drafts = 0;
    const db = { rpc: async (_fn: string, args: Record<string, unknown>) => { if (args.p_mode === "drafted") drafts += 1; return { data: { send_id: "s-1", history_id: "h-1", status: String(args.p_mode), replay: false }, error: null }; }, from: () => { throw new Error("unexpected table"); } } as never;
    const env = { RESEND_API_KEY: "re_test", EMAIL_FROM: "Acme <billing@acme.test>" };
    for (const kind of ["complaint", "credit_note", "sales_order"] as const) {
      const input = { organizationId: ORG, userId: "", kind: kind as never, to: ["buyer@customer.test"], subject: `Subject ${kind}`, text: "Hello", recordType: kind, recordId: "rec-1", idempotencyKey: `key-${kind}-00000001`, requireLedger: true };
      const unattended = await sendCompanyEmail(input, { db, env, getToken: async () => null, providers: { resend: () => provider } });
      expect(unattended, kind).toMatchObject({ ok: true, mode: "drafted" });
    }
    expect(send).not.toHaveBeenCalled();
    expect(drafts).toBe(3);
  });
});

type Row = Pick<Complaint, "id" | "status" | "created_at">;
function registerDb(rows: Row[]) {
  const queries: Array<{ filter: string; limit: number | null }> = [];
  const db = {
    rpc: async () => ({ data: null, error: null }),
    from: (table: string) => {
      expect(table).toBe("complaints");
      let filter = "";
      let limit: number | null = null;
      const q = {
        select: () => q,
        neq: (col: string, value: string) => { filter = `${col}!=${value}`; return q; },
        eq: (col: string, value: string) => { filter = `${col}=${value}`; return q; },
        order: () => q,
        limit: (n: number) => { limit = n; return q; },
        then: (resolve: (v: { data: Row[]; error: null }) => unknown) => {
          queries.push({ filter, limit });
          const hit = rows.filter((r) => (filter.includes("!=") ? r.status !== filter.split("!=")[1] : r.status === filter.split("=")[1]));
          hit.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
          return Promise.resolve({ data: limit === null ? hit : hit.slice(0, limit), error: null }).then(resolve);
        },
      };
      return q;
    },
  };
  return { db: db as never, queries };
}
const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString();

describe("the register always lists every open complaint, however many closed ones are newer", () => {
  it("an old open complaint is listed after more than 200 newer closed ones; the closed list is the newest 200", async () => {
    const rows: Row[] = [{ id: "old-open", status: "open", created_at: day(0) }, { id: "old-investigating", status: "investigating", created_at: day(1) }, { id: "old-resolved", status: "resolved", created_at: day(2) }];
    for (let i = 0; i < 250; i++) rows.push({ id: `closed-${i}`, status: "closed", created_at: day(10 + i) });
    const { db, queries } = registerDb(rows);
    const result = await loadComplaints(db);
    expect(result.available).toBe(true);
    const ids = result.available ? result.rows.map((r) => r.id) : [];
    expect(ids).toContain("old-open");
    expect(ids).toContain("old-investigating");
    expect(ids).toContain("old-resolved");
    expect(ids.filter((id) => id.startsWith("closed-"))).toHaveLength(CLOSED_COMPLAINTS_SHOWN);
    expect(ids).toContain("closed-249");
    expect(ids).not.toContain("closed-0");
    // Newest first, whatever the status.
    const dates = result.available ? result.rows.map((r) => r.created_at) : [];
    expect(dates).toEqual([...dates].sort().reverse());
    expect(queries).toEqual(expect.arrayContaining([{ filter: "status!=closed", limit: null }, { filter: "status=closed", limit: CLOSED_COMPLAINTS_SHOWN }]));
    // The page says so when the closed history may be cut.
    expect(result.available && closedHistoryCapped(result.rows)).toBe(true);
    expect(CLOSED_CAP_NOTICE).toContain("every open complaint");
  });
  it("a short register is shown whole, with no cap notice; a missing table is 'not available'", async () => {
    const { db } = registerDb([{ id: "a", status: "open", created_at: day(1) }, { id: "b", status: "closed", created_at: day(2) }]);
    const result = await loadComplaints(db);
    expect(result.available && result.rows.map((r) => r.id)).toEqual(["b", "a"]);
    expect(result.available && closedHistoryCapped(result.rows)).toBe(false);
    const missing = { from: () => ({ select: () => ({ neq: () => ({ order: async () => ({ data: null, error: { code: "42P01", message: "relation does not exist" } }) }), eq: () => ({ order: () => ({ limit: async () => ({ data: null, error: { code: "42P01", message: "relation does not exist" } }) }) }) }) }) } as never;
    expect(await loadComplaints(missing)).toEqual({ available: false });
  });
});

describe("Close keeps the dialog (and what was typed) when the save fails", () => {
  const db = (error: { code?: string; message: string; hint?: string } | null) => ({ rpc: vi.fn(async () => ({ data: { status: "closed" }, error })), from: () => { throw new Error("no table writes"); } }) as never;
  it("a refused close is 'not saved' and carries the error; a good one is saved", async () => {
    const refused = await attemptSave(() => closeComplaint(db({ code: "42501", message: "db text", hint: "switch_off" }), COMPLAINT, "Refunded in full by the supplier"));
    expect(refused.saved).toBe(false);
    expect(refused.saved ? null : (refused.error as { hint?: string }).hint).toBe("switch_off");
    expect(await attemptSave(() => closeComplaint(db(null), COMPLAINT, "Refunded in full by the supplier"))).toEqual({ saved: true });
  });
  it("the view closes its dialog only on a saved close, and the write's own error is shown", () => {
    const view = readFileSync("components/complaints/complaints-view.tsx", "utf8").replace(/\r\n/g, "\n");
    expect(view).toContain("const result = await attemptSave(action);");
    expect(view).toContain("if (!result.saved) {");
    expect(view).toContain('.then((saved) => { if (saved) setClosing(false); })');
    expect(view).not.toContain('"Complaint closed").then(() => setClosing(false))');
  });
});
