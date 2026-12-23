// Office-user company isolation, run side: the chase pass, the quote follow-up pass, its facts, and the template / company-name reads,
// each run for company A over a database that also holds company B. Nothing of B is drafted, read into a draft, or changed. Fakes only.
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { runChase, type DraftArgs } from "@/lib/email/chase/run";
import { followupFacts, runQuoteFollowups, type FollowupDraftArgs } from "@/lib/email/quote-followup/run";
import { loadCompanyName, loadTemplateOverride } from "@/lib/email/schedules/store";
import { FakeDb } from "../support/fake-db";

const A = "org-a", B = "org-b";
let db: FakeDb;
const inv = (id: string, org: string, customer: string) => ({ id, organization_id: org, invoice_ref: `INV-${id}`, customer, job_id: null, total: 120, amount_paid: 0, credited_amount: 0, refunded_amount: 0, status: "sent", due_date: "2026-11-05", payment_unverified: false });
const quote = (id: string, org: string, customer: string) => ({ id, organization_id: org, quote_ref: `QUO-${id}`, customer, total_value: 100, status: "sent", valid_until: "2099-01-31", sent_at: "2026-11-20T10:00:00Z" });

beforeEach(() => {
  db = new FakeDb({
    invoices: [inv("a1", A, "Acme Ltd"), inv("b1", B, "Beta Ltd")],
    customers: [
      { id: "ca", organization_id: A, name: "Acme Ltd", email: "pay@acme.test", contact_name: "Pat" },
      { id: "cb", organization_id: B, name: "Beta Ltd", email: "secret@beta.test", contact_name: "Bea" },
      // same name in B as in A: must not make A's customer ambiguous nor lend B's address to A
      { id: "cb2", organization_id: B, name: "Acme Ltd", email: "other@beta.test", contact_name: null },
    ],
    chase_steps: [{ id: "sa", organization_id: A, offset_days: 7, tone: "friendly" }, { id: "sb", organization_id: B, offset_days: 1, tone: "friendly" }],
    chase_pauses: [{ organization_id: B, invoice_id: "a1", customer_id: null, paused_until: "2099-01-01" }],
    chase_sends: [], jobs: [], purchase_orders: [],
    email_templates: [
      { organization_id: A, key: "quote_followup", subject: "A subject {{document_number}}", body: "A body" },
      { organization_id: B, key: "quote_followup", subject: "B subject", body: "B body" },
      { organization_id: B, key: "invoice_reminder", subject: "B only", body: "B only" },
    ],
    organizations: [{ id: A, name: "Alpha Co" }, { id: B, name: "Beta Co" }],
    organization_settings: [{ organization_id: B, company_profile: { name: "Beta Secret Name" } }],
    quotes: [quote("qa", A, "Acme Ltd"), quote("qb", B, "Beta Ltd")],
    email_history: [{ organization_id: B, related_to_type: "quote", related_to_id: "qa", status: "sent_via_system", delivery_status: "not_delivered", drafted_at: "2026-11-20T10:00:00Z" }],
    inbound_emails: [{ id: "eb", organization_id: B, linked_quote_id: "qa", received_at: "2026-12-01T09:00:00Z", kind: "reply" }],
    inbound_email_record_links: [{ organization_id: B, inbound_email_id: "eb", record_type: "quote", record_id: "qa", link_status: "manual" }],
    quote_followup_sends: [{ organization_id: B, quote_id: "qa" }],
  });
});

describe("chase run (lib/email/chase/run.ts) for company A", () => {
  it("drafts only company A's invoices, to company A's customer address; B's invoice, customer, address, step and pause are never used", async () => {
    const drafted: DraftArgs[] = [];
    const out = await runChase(db as never, { organizationId: A, today: "2026-11-20" }, { createDraft: async (_a, args) => { drafted.push(args); return { created: true, history_id: `h-${args.invoiceId}` }; } });
    expect(out).toMatchObject({ sent: 0, drafted: 1, failed: 0 });
    expect(drafted).toHaveLength(1);
    expect(drafted[0]).toMatchObject({ organizationId: A, invoiceId: "a1", to: "pay@acme.test" });
    expect(JSON.stringify(drafted)).not.toMatch(/beta|secret@|other@/i);
    expect(db.log.filter((l) => l.op !== "select")).toEqual([]);
  });
  it("company A's invoice is not paused by company B's pause row on the same invoice id", async () => {
    const out = await runChase(db as never, { organizationId: A, today: "2026-11-20" }, { createDraft: async (_a, args) => ({ created: true, history_id: args.invoiceId }) });
    expect(out.reasons.invoice_paused).toBeUndefined();
    expect(out.drafted).toBe(1);
  });
  it("a company with no chase steps of its own chases nothing, even though another company has steps and overdue invoices", async () => {
    const out = await runChase(db as never, { organizationId: "org-c", today: "2026-11-20" }, { createDraft: async () => { throw new Error("must not draft"); } });
    expect(out).toMatchObject({ drafted: 0, sent: 0, failed: 0 });
  });
});

describe("quote follow-up pass (lib/email/quote-followup/run.ts) for company A", () => {
  it("B's not-delivered mail, B's reply, B's record link and B's follow-up row do not stop A's quote; only A's quote is drafted, with A's template and name", async () => {
    const drafted: FollowupDraftArgs[] = [];
    const out = await runQuoteFollowups(db as never, { organizationId: A, today: "2026-12-09", afterDays: 7 }, { createDraft: async (_a, args) => { drafted.push(args); return { created: true, history_id: "h" }; } });
    expect(out).toMatchObject({ sent: 0, drafted: 1, failed: 0, error: null });
    expect(drafted).toHaveLength(1);
    expect(drafted[0]).toMatchObject({ organizationId: A, quoteId: "qa", to: "pay@acme.test" });
    expect(drafted[0].subject).toBe("A subject QUO-qa");
    expect(JSON.stringify(drafted)).not.toMatch(/beta|B subject|B body/i);
  });
  it("followupFacts for company A reads nothing of company B (no undelivered, replied or drafted flag from B's rows)", async () => {
    const facts = await followupFacts(db as never, A, [{ id: "qa", sent_at: "2026-11-20T10:00:00Z" }]);
    expect([...facts.undelivered, ...facts.replied, ...facts.drafted]).toEqual([]);
    const forB = await followupFacts(db as never, B, [{ id: "qa", sent_at: "2026-11-20T10:00:00Z" }]);
    expect(forB.undelivered.has("qa") && forB.replied.has("qa") && forB.drafted.has("qa")).toBe(true); // the same rows do count for B: the fixture is live
  });
  it("company B's quote is never drafted by a pass for company A (and never read: the quote query is company-scoped)", async () => {
    const drafted: string[] = [];
    await runQuoteFollowups(db as never, { organizationId: A, today: "2026-12-09", afterDays: 7 }, { createDraft: async (_a, args) => { drafted.push(args.quoteId); return { created: true, history_id: "h" }; } });
    expect(drafted).not.toContain("qb");
  });
});

describe("template and company-name reads are company-scoped (lib/email/schedules/store.ts)", () => {
  it("company A gets its own template, never B's", async () => {
    expect(await loadTemplateOverride(db as never, A, "quote_followup")).toMatchObject({ subject: "A subject {{document_number}}", body: "A body" });
  });
  it("company A has no invoice_reminder template of its own, and B's is not returned", async () => {
    expect(await loadTemplateOverride(db as never, A, "invoice_reminder")).toBeNull();
  });
  it("company name: A's falls back to A's organisation, B's profile name is never used for A", async () => {
    expect(await loadCompanyName(db as never, A)).toBe("Alpha Co");
    expect(await loadCompanyName(db as never, B)).toBe("Beta Secret Name");
  });
});
