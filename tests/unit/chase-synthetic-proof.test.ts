// Review-pack proof (scratch-style synthetic data, no real mail): the scheduled invoice chase and Chase All Overdue draft correctly,
// never twice, skip paid / paused / claimed invoices, use the remaining balance for part payments, and a draft is refused at approval
// once payment is recorded. The mailer is a counter that cannot send anything.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { approveChaseDraft } from "@/lib/email/chase/approve";
import { type ChaseDeps, runChase } from "@/lib/email/chase/run";
import { runInvoiceReminders } from "@/lib/email/schedules/reminders";
import { dueOccurrence } from "@/lib/email/schedules/due";
import type { EmailScheduleRow } from "@/lib/email/schedules/store";
import { FakeDb } from "../support/fake-db";

const ORG = "org-a";
const TODAY = "2026-12-09";
const now = new Date("2026-12-09T05:00:00Z"); // 5am UK winter = 05:00 UTC
const inv = (id: string, extra: Record<string, unknown> = {}) => ({
  id, organization_id: ORG, invoice_ref: `INV-${id}`, customer: "Acme Ltd", job_id: null, total: 120, amount_paid: 0, credited_amount: 0, refunded_amount: 0,
  status: "sent", due_date: "2026-11-20", payment_unverified: false, payment_claimed_at: null, ...extra,
});
let db: FakeDb;
let drafts: Array<{ invoiceId: string; stepId: string; to: string; subject: string; body: string; id: string }>;
const mailer = vi.fn(async () => ({ ok: true, mode: "sent", provider: "cannot-send", historyId: "x" }));

// A stand-in for public.chase_create_draft: one draft per invoice and step, recorded in chase_sends like the database does.
const createDraft: NonNullable<ChaseDeps["createDraft"]> = async (_admin, args) => {
  if (db.rows("chase_sends").some((s) => s.invoice_id === args.invoiceId && s.step_id === args.stepId)) return { created: false, reason: "already_drafted" };
  const id = `00000000-0000-4000-8000-${String(drafts.length + 1).padStart(12, "0")}`;
  drafts.push({ invoiceId: args.invoiceId, stepId: args.stepId, to: args.to, subject: args.subject, body: args.body, id });
  db.rows("email_history").push({ id, organization_id: ORG, to_email: args.to, subject: args.subject, body: args.body, status: "drafted", related_to_type: "invoice", related_to_id: args.invoiceId });
  db.rows("chase_sends").push({ id: `cs-${id}`, organization_id: ORG, invoice_id: args.invoiceId, step_id: args.stepId, offset_days: 7, status: "drafted", draft_history_id: id });
  return { created: true, history_id: id };
};

beforeEach(() => {
  drafts = [];
  mailer.mockClear();
  db = new FakeDb({
    invoices: [
      inv("1"), // overdue, owed: drafted
      inv("2", { status: "paid", amount_paid: 120 }), // paid
      inv("3", { customer: "Paused Ltd" }), // customer paused
      inv("4", { payment_claimed_at: "2026-12-01T10:00:00Z" }), // payment claimed
      inv("5", { total: 200, amount_paid: 150, customer: "Part Ltd" }), // part paid: balance 50
      inv("6", { customer: "Held Ltd" }), // invoice paused
      inv("7", { organization_id: "org-b" }), // another company
    ],
    customers: [
      { id: "c1", organization_id: ORG, name: "Acme Ltd", email: "pay@acme.test", contact_name: "Pat" },
      { id: "c2", organization_id: ORG, name: "Paused Ltd", email: "p@paused.test", contact_name: null },
      { id: "c3", organization_id: ORG, name: "Part Ltd", email: "p@part.test", contact_name: null },
      { id: "c4", organization_id: ORG, name: "Held Ltd", email: "h@held.test", contact_name: null },
    ],
    chase_steps: [{ id: "s7", organization_id: ORG, offset_days: 7, tone: "friendly" }],
    chase_pauses: [
      { id: "p1", organization_id: ORG, invoice_id: null, customer_id: "c2", paused_until: null },
      { id: "p2", organization_id: ORG, invoice_id: "6", customer_id: null, paused_until: null },
    ],
    chase_sends: [], email_history: [], email_templates: [],
    organizations: [{ id: ORG, name: "JNR" }], organization_settings: [{ organization_id: ORG, company_profile: { name: "JNR" } }],
  });
});

describe("invoice chaser, synthetic data", () => {
  it("manual Chase All Overdue drafts the right invoices only, with the right recipient, reference and balance", async () => {
    const out = await runChase(db as never, { organizationId: ORG, today: TODAY, userId: "u1" }, { createDraft });
    expect(out).toMatchObject({ sent: 0, drafted: 2, failed: 0 });
    expect(drafts.map((d) => d.invoiceId).sort()).toEqual(["1", "5"]);
    const one = drafts.find((d) => d.invoiceId === "1")!;
    expect(one.to).toBe("pay@acme.test");
    expect(one.subject).toContain("INV-1");
    expect(one.body).toContain("£120.00");
    expect(one.body).toContain("20/11/2026");
    expect(drafts.find((d) => d.invoiceId === "5")!.body).toContain("£50.00"); // remaining balance, not the total
    expect(out.reasons).toMatchObject({ customer_paused: 1, invoice_paused: 1 });
  });

  it("a repeat run, manual or scheduled, makes no duplicate", async () => {
    await runChase(db as never, { organizationId: ORG, today: TODAY, userId: "u1" }, { createDraft });
    const again = await runChase(db as never, { organizationId: ORG, today: TODAY, userId: "u1" }, { createDraft });
    expect(again.drafted).toBe(0);
    expect(drafts).toHaveLength(2);
  });

  it("the scheduled run (5am UK) drafts without a browser and sends nothing", async () => {
    const schedule: EmailScheduleRow = { id: "sch", organization_id: ORG, kind: "invoice_reminder", enabled: true, frequency: "daily", weekday: null, time_of_day: "05:00", run_at: null, timezone: "Europe/London", recipients: null, last_run_at: null, updated_at: "2026-12-01T00:00:00Z" };
    const occurrence = dueOccurrence(schedule, now);
    expect(occurrence).not.toBeNull();
    const out = await runInvoiceReminders(db as never, schedule, occurrence!, now, { createDraft });
    expect(out).toMatchObject({ sent: 0, drafted: 2, error: null });
    expect(mailer).not.toHaveBeenCalled();
  });

  it("a drafted reminder is refused at approval once payment is recorded, and the mailer is never called", async () => {
    await runChase(db as never, { organizationId: ORG, today: TODAY, userId: "u1" }, { createDraft });
    const draft = drafts.find((d) => d.invoiceId === "1")!;
    Object.assign(db.rows("invoices").find((r) => r.id === "1")!, { status: "paid", amount_paid: 120 });
    const admin = Object.assign(new FakeDb({ email_history: [] }), { rpc: vi.fn().mockResolvedValue({ data: { recorded: true }, error: null }) });
    const res = await approveChaseDraft(
      { organizationId: ORG, userId: "u-office", draftId: draft.id, today: TODAY, expectedTo: draft.to, expectedSubject: draft.subject, expectedBody: draft.body },
      { db: db as never, admin: admin as never, provider: async () => ({ name: "cannot-send" }), send: mailer as never, allowlisted: () => false },
    );
    expect(res).toMatchObject({ status: "refused", http: 409 });
    expect(mailer).not.toHaveBeenCalled();
  });
});
