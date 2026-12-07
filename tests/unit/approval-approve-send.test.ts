/**
 * PR 10 (Track B): the Approval Queue's "Approve and send" for every draft kind when a provider is connected. Pins: (1) the server sends
 * a queued document / RFQ / job / general draft only after checking its record and its address against current data (the party on file,
 * the team or EMAIL_RECIPIENT_DOMAINS), and refuses chase drafts (they keep their own controls); (2) nothing is sent without a click: the
 * page calls the approve route only from the Approve buttons, after a confirmation; (3) Copy, Open in email app and Mark as Sent
 * Manually are shown only when no provider is connected. Mocks only: no provider, no database, no network.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { approveDraft, type DraftApprovalDeps } from "@/lib/email/approve-draft";
import { documentDraftNote } from "@/lib/approval-queue";
import type { CompanyEmailInput } from "@/lib/email/send-company-email";
import { FakeDb, type Row } from "../support/fake-db";

const ORG = "org-a", USER = "u-1", DRAFT = "d-1";
const QUOTE = "22222222-2222-4222-8222-222222222222", SO = "33333333-3333-4333-8333-333333333333", CUST = "11111111-1111-4111-8111-111111111111";
let fake: FakeDb;
let sends: CompanyEmailInput[];
const db = { from: (table: string) => fake.from(table), rpc: async () => ({ data: null, error: null }) };
const deps = (): DraftApprovalDeps => ({
  db: db as never,
  provider: async () => ({ name: "microsoft", send: async () => ({ outcome: "accepted", detail: "" }) }) as never,
  send: async (mail) => { sends.push(mail); return { ok: true, mode: "sent", provider: "microsoft", historyId: "sent-1" }; },
});
const draft = (row: Partial<Row>) => fake.rows("email_history").push({ id: DRAFT, organization_id: ORG, subject: "Quote Q-1042", body: "Please find our quote.", status: "drafted", drafted_by: USER, ...row });
const history = () => fake.rows("email_history").find((r) => r.id === DRAFT)!;
const approve = () => { const r = history(); return approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, deps()); };

beforeEach(() => {
  sends = [];
  fake = new FakeDb({
    customers: [{ id: CUST, organization_id: ORG, name: "Acme Ltd", email: "buyer@acme.test" }],
    quotes: [{ id: QUOTE, organization_id: ORG, customer: "Acme Ltd" }],
    sales_orders: [{ id: SO, organization_id: ORG, customer: "Renamed Acme", customer_id: CUST }],
    user_profiles: [{ id: USER, organization_id: ORG, email: "office@ourco.test", workshop_email: null }],
    email_history: [],
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("the server sends a queued draft only to the address on file, the team or the allowlist", () => {
  it("a quote draft to the customer on file: the stored text goes once, under the quote's own record", async () => {
    draft({ to_email: "buyer@acme.test", related_to_type: "quote", related_to_id: QUOTE });
    const out = await approve();
    expect(out.status).toBe(200);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ kind: "quote", recordType: "quote", recordId: QUOTE, to: ["buyer@acme.test"], subject: "Quote Q-1042", text: "Please find our quote.", requireLedger: true });
  });
  it("a sales order draft uses the customer linked by id (the order's name may differ)", async () => {
    draft({ to_email: "buyer@acme.test", related_to_type: "sales_order", related_to_id: SO });
    expect((await approve()).status).toBe(200);
    expect(sends[0]).toMatchObject({ kind: "sales_order", recordType: "sales_order" });
  });
  it("an address that isn't on file or the team's: refused, nothing sent, the draft stays in the queue", async () => {
    draft({ to_email: "someone@elsewhere.test", related_to_type: "quote", related_to_id: QUOTE });
    const out = await approve();
    expect(out.status).toBe(409);
    expect(sends).toEqual([]);
    expect(history().status).toBe("drafted");
  });
  it("a customer name two records share is ambiguous: neither address counts", async () => {
    fake.rows("customers").push({ id: "c-2", organization_id: ORG, name: "Acme Ltd", email: "other@acme.test" });
    draft({ to_email: "buyer@acme.test", related_to_type: "quote", related_to_id: QUOTE });
    expect((await approve()).status).toBe(409);
    expect(sends).toEqual([]);
  });
  it("a general draft may go to the team or the allowlist only", async () => {
    draft({ to_email: "office@ourco.test", related_to_type: "general", related_to_id: "timesheet:2026-12-07" });
    expect((await approve()).status).toBe(200);
    expect(sends[0]).toMatchObject({ kind: "alert", recordType: "general" });
    sends = []; fake.rows("email_history").length = 0;
    draft({ to_email: "buyer@acme.test", related_to_type: "general", related_to_id: "timesheet:2026-12-07" });
    expect((await approve()).status).toBe(409);
    vi.stubEnv("EMAIL_RECIPIENT_DOMAINS", "@acme.test");
    expect((await approve()).status).toBe(200);
  });
  it("a draft whose document is gone (or another company's) is refused", async () => {
    draft({ to_email: "buyer@acme.test", related_to_type: "quote", related_to_id: "44444444-4444-4444-8444-444444444444" });
    expect((await approve()).status).toBe(404);
    expect(sends).toEqual([]);
  });
  it("a chase step's draft keeps its own approve controls: refused here, nothing sent", async () => {
    fake.rows("chase_sends").push({ id: "ch-1", organization_id: ORG, draft_history_id: DRAFT });
    draft({ to_email: "buyer@acme.test", related_to_type: "quote", related_to_id: QUOTE });
    expect((await approve()).status).toBe(409);
    expect(sends).toEqual([]);
  });
  it("an address changed on the customer after the claim voids the approval (the check runs again after the claim)", async () => {
    draft({ to_email: "buyer@acme.test", related_to_type: "quote", related_to_id: QUOTE });
    const from = db.from;
    db.from = (table: string) => {
      const q = from(table) as unknown as { update: (p: Row) => unknown };
      if (table === "email_history") {
        const update = q.update.bind(q);
        q.update = (patch: Row) => { if (patch.status === "sending") fake.rows("customers")[0].email = "new@acme.test"; return update(patch); };
      }
      return q as never;
    };
    try {
      expect((await approve()).status).toBe(409);
    } finally { db.from = from; }
    expect(sends).toEqual([]);
    expect(history().status).toBe("drafted");
  });
});

describe("the Approval Queue page: nothing is sent without a click, manual ways only without a provider", () => {
  const page = readFileSync("app/(dashboard)/approval/page.tsx", "utf8");
  it("asks the provider status and treats only a yes as connected", () => {
    expect(page).toContain("const connected = useEmailProviderConnected() === true;");
  });
  it("calls the approve route only from approveCustomerDraft (after a confirmation) and the admin's explicit Resend choice", () => {
    expect(page.match(/"\/api\/email\/approve"/g)).toHaveLength(2);
    const fn = page.slice(page.indexOf("async function approveCustomerDraft"), page.indexOf("function resolveHeld"));
    expect(fn.indexOf("if (!window.confirm(`Send this exact reviewed message to ${item.to}?` + documentDraftNote(item.type))) return;")).toBeGreaterThan(0);
    expect(fn.indexOf("window.confirm")).toBeLessThan(fn.indexOf("fetch("));
    expect(page.match(/approveCustomerDraft\(/g)).toHaveLength(3); // its definition, the card's button and the preview's button
    expect(page).toContain('data-testid="approval-approve-send" onClick={() => void approveCustomerDraft(item)}');
    expect(page).not.toMatch(/useEffect\([^)]*approve/);
  });
  it("Copy, Open in email app and Mark as Sent Manually sit behind `connected ? null`, on both kinds of card", () => {
    expect(page.match(/\{connected \? null : <>/g)).toHaveLength(2);
    for (const label of ["Copy to Clipboard", "Copy draft", "Open in email app", "Mark as Sent Manually"]) {
      const start = page.indexOf("const renderDrafts");
      expect(page.indexOf(label, start)).toBeGreaterThan(start);
      for (let at = page.indexOf(label, start); at >= 0; at = page.indexOf(label, at + 1)) {
        const before = page.slice(0, at);
        expect(before.lastIndexOf("{connected ? null : <>")).toBeGreaterThan(before.lastIndexOf("</>}"));
      }
    }
  });
  it("a document draft's confirmation says the PDF isn't attached and points at the document's own Send", () => {
    for (const type of ["quote", "invoice", "purchase_order", "delivery_note"]) expect(documentDraftNote(type)).toContain("The PDF is not attached");
    for (const type of ["general", "job", "rfq", "sales_order"]) expect(documentDraftNote(type)).toBe("");
  });
});
