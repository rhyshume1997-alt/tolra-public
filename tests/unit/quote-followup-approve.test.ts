// Approve and send for a quote follow-up draft: the quote is re-checked as it is now; a failed lookup of the follow-up record refuses (fail
// closed, whoever drafted it); only a table that is definitely missing lets an ordinary quote draft through. No real mail: a counting fake sender.
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { approveDraft, type DraftApprovalDeps } from "@/lib/email/approve-draft";
import type { CompanyEmailInput } from "@/lib/email/send-company-email";
import { FakeDb } from "../support/fake-db";

const ORG = "org-a", DRAFT = "d-1", QUOTE = "22222222-2222-4222-8222-222222222222";
let fake: FakeDb;
let sends: CompanyEmailInput[];
let sendsLookup: { data: unknown; error: { code: string } | null } | null;
const db = {
  from: (table: string) => table === "quote_followup_sends" && sendsLookup
    ? { select: () => ({ eq: () => ({ eq: () => ({ limit: async () => sendsLookup }) }) }) }
    : fake.from(table),
  rpc: async () => ({ data: null, error: null }),
};
const deps = (): DraftApprovalDeps => ({
  db: db as never,
  provider: async () => ({ name: "cannot-send" }) as never,
  send: async (mail) => { sends.push(mail); return { ok: true, mode: "sent", provider: "microsoft", historyId: "x" }; },
});
const approve = (drafter: string | null = null) => {
  const r = fake.rows("email_history")[0]; r.drafted_by = drafter;
  return approveDraft({ org: ORG, user: "u-1", draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, deps());
};

beforeEach(() => {
  sends = [];
  sendsLookup = null;
  fake = new FakeDb({
    customers: [{ id: "c1", organization_id: ORG, name: "Acme Ltd", email: "buyer@acme.test" }],
    quotes: [{ id: QUOTE, organization_id: ORG, customer: "Acme Ltd", status: "sent", valid_until: "2099-01-01", sent_at: "2026-11-01T10:00:00Z", total_value: 100 }],
    email_history: [{ id: DRAFT, organization_id: ORG, to_email: "buyer@acme.test", subject: "Following up on quote QUO-1", body: "Hi", status: "drafted", related_to_type: "quote", related_to_id: QUOTE, drafted_by: null }],
    quote_followup_sends: [{ organization_id: ORG, quote_id: QUOTE, draft_history_id: DRAFT }],
    email_schedules: [{ organization_id: ORG, kind: "quote_followup", timezone: "Europe/London" }],
    inbound_emails: [], inbound_email_record_links: [], user_profiles: [{ id: "u-1", organization_id: ORG, email: "o@jnr.test", workshop_email: null }],
  });
});

describe("quote follow-up approval", () => {
  it("still due: sent once, to the customer on file", async () => {
    const out = await approve();
    expect(out.status).toBe(200);
    expect(sends).toHaveLength(1);
  });
  it("refused, nothing sent, once the quote is accepted, rejected or expired", async () => {
    for (const patch of [{ status: "accepted" }, { status: "rejected" }, { valid_until: "2020-01-01" }]) {
      fake.rows("quotes")[0] = { ...fake.rows("quotes")[0], status: "sent", valid_until: "2099-01-01", ...patch };
      expect((await approve()).status).toBe(409);
    }
    expect(sends).toHaveLength(0);
  });
  it("refused after a genuine customer reply, by the e-mail's own link or by a manual record link; not after an automatic reply", async () => {
    fake.rows("inbound_emails").push({ id: "e1", organization_id: ORG, linked_quote_id: QUOTE, received_at: "2026-11-05T09:00:00Z", kind: "auto_reply" });
    expect((await approve()).status).toBe(200); // out-of-office does not stop it
    sends.length = 0;
    fake.tables.email_history = [{ id: DRAFT, organization_id: ORG, to_email: "buyer@acme.test", subject: "Following up on quote QUO-1", body: "Hi", status: "drafted", related_to_type: "quote", related_to_id: QUOTE, drafted_by: null }];
    fake.rows("inbound_emails").push({ id: "e2", organization_id: ORG, linked_quote_id: null, received_at: "2026-11-06T09:00:00Z", kind: "reply" });
    fake.rows("inbound_email_record_links").push({ organization_id: ORG, inbound_email_id: "e2", record_type: "quote", record_id: QUOTE, link_status: "manual" });
    expect((await approve()).status).toBe(409);
    expect(sends).toHaveLength(0);
  });
  it("refused when the quote's sending e-mail was not delivered", async () => {
    fake.rows("inbound_emails").push({ id: "e3", organization_id: ORG, linked_quote_id: QUOTE, received_at: "2026-11-02T09:00:00Z", kind: "bounce" });
    expect((await approve()).status).toBe(409);
    expect(sends).toHaveLength(0);
  });
  it("refused when the quote went in another quote's e-mail: a bounce or an answer to it can't be seen here", async () => {
    fake.rows("quotes")[0].quote_ref = "QUO-1";
    fake.rows("quotes").push({ id: "q-first", organization_id: ORG, quote_ref: "QUO-2", customer: "Acme Ltd", status: "sent", sent_at: "2026-11-01T10:00:00Z" });
    fake.rows("email_history").push({ id: "h-shared", organization_id: ORG, related_to_type: "quote", related_to_id: "q-first", status: "sent_via_system", drafted_at: "2026-11-01T09:59:00Z", subject: "Quotes QUO-2 and QUO-1", body: "Hi" });
    const out = await approve();
    expect(out.status).toBe(409);
    expect(out.body.error).toContain("in one e-mail with other quotes");
    expect(sends).toHaveLength(0);
  });
  it("fail closed: a failed lookup of the follow-up record refuses, whoever drafted it", async () => {
    sendsLookup = { data: null, error: { code: "XX000" } };
    expect((await approve(null)).status).toBe(409);
    expect((await approve("u-9")).status).toBe(409);
    expect(sends).toHaveLength(0);
  });
  it("only a definitely missing table (p201 not applied) lets an ordinary quote draft carry on", async () => {
    sendsLookup = { data: null, error: { code: "PGRST205" } };
    expect((await approve("u-9")).status).toBe(200);
    expect(sends).toHaveLength(1);
  });
  it("a follow-up record that cannot be checked refuses AND does not offer the manual send", async () => {
    sendsLookup = { data: null, error: { code: "XX000" } };
    const out = await approve();
    expect(out.status).toBe(409);
    expect(out.body).not.toHaveProperty("manual");
    expect(sends).toHaveLength(0);
  });
});
