// Office-user company isolation, send side: an Office user of company A (org-a) approving, sending or building a statement for company B's
// (org-b) draft, customer or invoice. Fakes only (tests/support/fake-db.ts, counting senders): nothing is sent and nothing of B changes.
// Limit: this proves the org-scoped queries in the server code; live row level security is tests/db's job (needs local Supabase).
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { approveDraft, type DraftApprovalDeps } from "@/lib/email/approve-draft";
import { approveChaseDraft } from "@/lib/email/chase/approve";
import { customerStatement, STATEMENT_PREFIX } from "@/lib/email/customer-statement";
import type { CompanyEmailInput, CompanyEmailResult } from "@/lib/email/send-company-email";
import { FakeDb } from "../support/fake-db";

const A = "org-a", B = "org-b";
const DRAFT_A = "d-a", DRAFT_B = "d-b", QUOTE_B = "q-b";
let db: FakeDb;
let sends: CompanyEmailInput[];
let providerCalls: string[];

const hist = (id: string, org: string, extra: Record<string, unknown> = {}) => ({ id, organization_id: org, to_email: `buyer@${org}.test`, subject: `S ${id}`, body: `Body ${id}`, status: "drafted", related_to_type: "general", related_to_id: null, drafted_by: "u-x", ...extra });

beforeEach(() => {
  sends = []; providerCalls = [];
  db = new FakeDb({
    email_history: [
      hist(DRAFT_A, A, { to_email: "office@a.test" }),
      hist(DRAFT_B, B),
      hist("chase-b", B, { related_to_type: "invoice", related_to_id: "inv-b", subject: "Overdue B", body: "Pay B", to_email: "pay@b.test", drafted_by: null }),
      hist("quote-b", B, { related_to_type: "quote", related_to_id: QUOTE_B, to_email: "q@b.test" }),
    ],
    chase_sends: [{ id: "cs-b", organization_id: B, invoice_id: "inv-b", status: "drafted", draft_history_id: "chase-b" }],
    invoices: [{ id: "inv-b", organization_id: B, customer: "Beta Ltd", invoice_ref: "INV-B", status: "sent", total: 100, amount_paid: 0, credited_amount: 0, refunded_amount: 0, payment_unverified: false, due_date: "2026-11-01" }],
    customers: [{ id: "cust-b", organization_id: B, name: "Beta Ltd", email: "pay@b.test" }, { id: "cust-a", organization_id: A, name: "Alpha Ltd", email: "pay@a.test" }],
    quotes: [{ id: QUOTE_B, organization_id: B, status: "sent", valid_until: "2099-01-01", sent_at: "2026-11-01T10:00:00Z", total_value: 50 }],
    quote_followup_sends: [], chase_pauses: [], email_schedules: [], user_profiles: [{ id: "u-office-a", organization_id: A, email: "office@a.test", workshop_email: null }],
  });
});

const approvalDeps = (): DraftApprovalDeps => ({
  db: db as never,
  provider: async (org) => { providerCalls.push(org); return { name: "fake" } as never; },
  send: async (mail): Promise<CompanyEmailResult> => { sends.push(mail); return { ok: true, mode: "sent", provider: "microsoft", historyId: "h" }; },
});
const snapshot = () => JSON.stringify(db.tables);

describe("approve and send (lib/email/approve-draft.ts): company A cannot act on company B's draft", () => {
  it.each([DRAFT_B, "chase-b", "quote-b"])("draft %s of company B is 'not found' for an Office user of company A, with exact text, and nothing happens", async (id) => {
    const r = db.rows("email_history").find((x) => x.id === id)!;
    const before = snapshot();
    const out = await approveDraft({ org: A, user: "u-office-a", draftId: id, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, approvalDeps());
    expect(out.status).toBe(404);
    expect(sends).toHaveLength(0);
    expect(providerCalls).toHaveLength(0);
    expect(db.log.filter((l) => l.op !== "select")).toEqual([]);
    expect(snapshot()).toBe(before);
  });
  it("company A's own draft still sends, only to its own address, as company A", async () => {
    const r = db.rows("email_history")[0];
    const out = await approveDraft({ org: A, user: "u-office-a", draftId: DRAFT_A, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, approvalDeps());
    expect(out.status).toBe(200);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ organizationId: A, to: ["office@a.test"] });
    expect(JSON.stringify(sends)).not.toContain("org-b");
  });
  it("company B's draft is unchanged and still 'drafted' after A's attempts", async () => {
    const r = db.rows("email_history")[1];
    await approveDraft({ org: A, user: "u", draftId: DRAFT_B, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, approvalDeps());
    expect(db.rows("email_history").find((x) => x.id === DRAFT_B)).toMatchObject({ status: "drafted", organization_id: B });
  });
  it("a quote follow-up record of company B is not visible to A: A cannot approve B's quote draft even with a matching follow-up row", async () => {
    db.rows("quote_followup_sends").push({ organization_id: B, quote_id: QUOTE_B, draft_history_id: "quote-b" });
    const r = db.rows("email_history").find((x) => x.id === "quote-b")!;
    expect((await approveDraft({ org: A, user: "u", draftId: "quote-b", subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, approvalDeps())).status).toBe(404);
    expect(sends).toHaveLength(0);
  });
  it("a draft whose row claims the wrong company is refused even if a lookup returned it (defence in depth)", async () => {
    const leaky = { ...approvalDeps(), db: { from: (t: string) => t === "email_history" ? { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: hist(DRAFT_B, B), error: null }) }) }) }) } : db.from(t) } as never };
    const out = await approveDraft({ org: A, user: "u", draftId: DRAFT_B, subject: "S d-b", body: "Body d-b", to: "buyer@org-b.test" }, leaky);
    expect(out.status).toBe(404);
    expect(sends).toHaveLength(0);
  });
});

describe("chase approve (lib/email/chase/approve.ts): company A cannot act on company B's chase draft", () => {
  const admin = () => Object.assign(new FakeDb({ email_history: [] }), { rpc: vi.fn().mockResolvedValue({ data: { recorded: true }, error: null }) });
  it("refused 404, nothing sent, nothing recorded, B's draft and chase row untouched", async () => {
    const send = vi.fn();
    const adm = admin();
    const before = snapshot();
    const out = await approveChaseDraft(
      { organizationId: A, userId: "u-office-a", draftId: "chase-b", today: "2026-11-13", expectedTo: "pay@b.test", expectedSubject: "Overdue B", expectedBody: "Pay B" },
      { db: db as never, admin: adm as never, provider: async () => ({ name: "fake" }), send, allowlisted: () => true },
    );
    expect(out).toMatchObject({ status: "refused", http: 404 });
    expect(send).not.toHaveBeenCalled();
    expect(adm.rpc).not.toHaveBeenCalled();
    expect(snapshot()).toBe(before);
  });
  it("the same call as company B's own Office user reaches the send (so the refusal above is the company check, not a broken fixture)", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, mode: "sent", provider: "fake", historyId: "s1" });
    const out = await approveChaseDraft(
      { organizationId: B, userId: "u-office-b", draftId: "chase-b", today: "2026-11-13", expectedTo: "pay@b.test", expectedSubject: "Overdue B", expectedBody: "Pay B" },
      { db: db as never, admin: admin() as never, provider: async () => ({ name: "fake" }), send, allowlisted: () => false },
    );
    expect(out.status).toBe("sent");
    expect(send.mock.calls[0][0]).toMatchObject({ organizationId: B });
  });
});

describe("statement send (lib/email/customer-statement.ts and the statement path of approveDraft)", () => {
  it("company A cannot build a statement for company B's customer", async () => {
    await expect(customerStatement(db as never, A, "cust-b")).rejects.toThrow("Customer not found.");
  });
  it("company A cannot approve a statement draft of company B (draft lookup is company-scoped), so nothing is sent", async () => {
    db.rows("email_history").push(hist("stmt-b", B, { related_to_id: `${STATEMENT_PREFIX}cust-b:abc`, to_email: "pay@b.test" }));
    const out = await approveDraft({ org: A, user: "u", draftId: "stmt-b", subject: "S stmt-b", body: "Body stmt-b", to: "pay@b.test" }, approvalDeps());
    expect(out.status).toBe(404);
    expect(sends).toHaveLength(0);
  });
  it("a statement draft in company A that names company B's customer id is refused at the current-data check, nothing sent", async () => {
    db.rows("email_history").push(hist("stmt-x", A, { related_to_id: `${STATEMENT_PREFIX}cust-b:abc`, to_email: "pay@b.test" }));
    const out = await approveDraft({ org: A, user: "u", draftId: "stmt-x", subject: "S stmt-x", body: "Body stmt-x", to: "pay@b.test" }, approvalDeps());
    expect(out.status).toBe(409);
    expect(sends).toHaveLength(0);
  });
});
