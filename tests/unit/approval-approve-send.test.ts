/**
 * PR 10 (Track B): Needs Approval's "Approve and send" for every draft kind when a provider is connected. Pins: (1) the server sends
 * a queued document / RFQ / job / general draft only after checking its record and its address against current data (the party on file,
 * the team or EMAIL_RECIPIENT_DOMAINS), and refuses chase drafts (they keep their own controls); (2) nothing is sent without a click: the
 * page calls the approve route only from the Approve buttons, after a confirmation; (3) Copy, Open in email app and Mark as Sent
 * Manually are shown only when no provider is connected. Mocks only: no provider, no database, no network.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

import { SENT_TEXT } from "@/components/email/send-email-button";
import { approveDraft, type DraftApprovalDeps } from "@/lib/email/approve-draft";
import { MANUAL_AFTER_FAILURE_TEXT, documentDraftNote, manualAfterApproveFailure } from "@/lib/approval-queue";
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
    expect(out.body).toMatchObject({ status: "sent", provider: "microsoft" });
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ kind: "quote", recordType: "quote", recordId: QUOTE, to: ["buyer@acme.test"], subject: "Quote Q-1042", text: "Please find our quote.", requireLedger: true });
  });
  it("a sales order draft uses the customer linked by id (the order's name may differ)", async () => {
    draft({ to_email: "buyer@acme.test", related_to_type: "sales_order", related_to_id: SO });
    expect((await approve()).status).toBe(200);
    expect(sends[0]).toMatchObject({ kind: "sales_order", recordType: "sales_order" });
  });
  it.each([["sales_order", "closed", "This sales order was cancelled or closed, so this can't be sent. Throw the draft away."], ["purchase_order", "cancelled", "This purchase order was cancelled, so this can't be sent. Throw the draft away."]])("a %s draft whose record is %s now: refused, still queued, and sending it by hand is not offered either", async (type, status, error) => {
    const PO = "44444444-4444-4444-8444-444444444444";
    Object.assign(fake.rows("sales_orders")[0], { status });
    fake.tables.purchase_orders = [{ id: PO, organization_id: ORG, supplier: "Steel Ltd", status }];
    fake.tables.suppliers = [{ id: "s-1", organization_id: ORG, name: "Steel Ltd", email: "buyer@acme.test" }];
    draft({ to_email: "buyer@acme.test", related_to_type: type, related_to_id: type === "sales_order" ? SO : PO });
    const out = await approve();
    expect(out).toEqual({ status: 409, body: { status: "failed", error } });
    expect(sends).toEqual([]);
    expect(history().status).toBe("drafted");
    fake.rows("sales_orders")[0].status = "open";
    fake.tables.purchase_orders[0].status = "sent";
    expect((await approve()).status).toBe(200);
  });
  it("a job draft whose job is cancelled now: refused, still queued, not offered by hand; it goes once the job is put back, or if it was really finished", async () => {
    const JOB = "55555555-5555-4555-8555-555555555555";
    fake.tables.jobs = [{ id: JOB, organization_id: ORG, customer: "Acme Ltd", status: "cancelled", finished_at: null }];
    draft({ to_email: "office@ourco.test", related_to_type: "job", related_to_id: JOB });
    expect(await approve()).toEqual({ status: 409, body: { status: "failed", error: "This job was cancelled, so this can't be sent. Throw the draft away." } });
    expect(sends).toEqual([]);
    expect(history().status).toBe("drafted");
    fake.tables.jobs[0].finished_at = "2026-12-01T10:00:00Z";
    expect((await approve()).status).toBe(200);
    Object.assign(fake.tables.jobs[0], { status: "on_track", finished_at: null });
    draft({ to_email: "office@ourco.test", related_to_type: "job", related_to_id: JOB, subject: "Job sheet" });
    expect((await approve()).status).toBe(200);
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
  it("a general draft with no record at all (related_to_id null) is checked and sent, not a TypeError", async () => {
    draft({ to_email: "office@ourco.test", related_to_type: "general", related_to_id: null });
    const out = await approve();
    expect(out.status).toBe(200);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ kind: "alert", recordType: "general", recordId: undefined, to: ["office@ourco.test"] });
    expect(sends[0].idempotencyKey).toBe(`approve-draft:${DRAFT}`);
  });
  it("a recordless draft approved again after a certain failure gets a fresh key (never a replay of the failed attempt)", async () => {
    fake.rows("email_history").push({ id: "failed-1", organization_id: ORG, related_to_type: "general", related_to_id: null, subject: "Quote Q-1042", status: "failed" });
    draft({ to_email: "office@ourco.test", related_to_type: "general", related_to_id: null });
    expect((await approve()).status).toBe(200);
    expect(sends[0].idempotencyKey).toBe(`approve-draft:${DRAFT}:r1`);
  });
  it("a recordless draft is never sent another way (Resend): it can't be matched to an earlier failed send", async () => {
    draft({ to_email: "office@ourco.test", related_to_type: "general", related_to_id: null });
    const r = history();
    const out = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email), provider: "resend", isAdmin: true }, deps());
    expect(out.status).toBe(409);
    expect(sends).toEqual([]);
  });
  it("'a@x, b@y' is two addresses: each is checked, both get the one e-mail", async () => {
    draft({ to_email: "buyer@acme.test, office@ourco.test", related_to_type: "quote", related_to_id: QUOTE });
    expect((await approve()).status).toBe(200);
    expect(sends).toHaveLength(1);
    expect(sends[0].to).toEqual(["buyer@acme.test", "office@ourco.test"]);
    sends = []; fake.rows("email_history").length = 0;
    draft({ to_email: "buyer@acme.test; Office@ourco.test", related_to_type: "quote", related_to_id: QUOTE });
    expect((await approve()).status).toBe(200);
    expect(sends[0].to).toEqual(["buyer@acme.test", "Office@ourco.test"]); // the mailer's checkInput lower-cases each one
  });
  it("one address in the list that isn't allowed, or isn't an address, stops the whole send", async () => {
    draft({ to_email: "buyer@acme.test, someone@elsewhere.test", related_to_type: "quote", related_to_id: QUOTE });
    expect((await approve()).status).toBe(409);
    sends = []; fake.rows("email_history").length = 0;
    vi.stubEnv("EMAIL_RECIPIENT_DOMAINS", "@acme.test");
    draft({ to_email: "buyer@acme.test, not an address@acme.test", related_to_type: "quote", related_to_id: QUOTE });
    expect((await approve()).status).toBe(400);
    expect(sends).toEqual([]);
    expect(history().status).toBe("drafted");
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

describe("the manual ways come back only when the draft certainly wasn't sent: never a double send", () => {
  const quoteDraft = () => draft({ to_email: "buyer@acme.test", related_to_type: "quote", related_to_id: QUOTE });
  const manual = (out: { body: object }) => manualAfterApproveFailure(out.body as { manual?: unknown });

  it("person B approves a draft person A already sent (the sent draft is gone): refused, no manual ways, nothing sent", async () => {
    const out = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: "Quote Q-1042", body: "Please find our quote.", to: "buyer@acme.test" }, deps());
    expect(out.status).toBe(404);
    expect(manual(out)).toBe(false);
    expect(sends).toEqual([]);
  });
  it("A's send is in progress or its outcome unknown: B is refused with no manual ways", async () => {
    for (const status of ["sending", "unknown"]) {
      fake.rows("email_history").length = 0;
      quoteDraft();
      history().status = status;
      const out = await approve();
      expect(out.status, status).toBe(409);
      expect(manual(out), status).toBe(false);
    }
    expect(sends).toEqual([]);
  });
  it("A claims it between B's read and B's claim (the same moment): B gets \"already being sent\", no manual ways", async () => {
    quoteDraft();
    const racing: DraftApprovalDeps = { ...deps(), provider: async () => { history().status = "sending"; return { name: "microsoft", send: async () => ({ outcome: "accepted", detail: "" }) } as never; } };
    const r = history();
    const out = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, racing);
    expect(out.status).toBe(409);
    expect(out.body.error).toMatch(/already being sent/);
    expect(manual(out)).toBe(false);
    expect(sends).toEqual([]);
  });
  it("an unknown provider answer holds the draft: no manual ways", async () => {
    quoteDraft();
    const unknown: DraftApprovalDeps = { ...deps(), send: async (mail) => { sends.push(mail); return { ok: false, code: "provider_error", error: "timeout", uncertain: true }; } };
    const r = history();
    const out = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, unknown);
    expect(out.status).toBe(502);
    expect(manual(out)).toBe(false);
    expect(history().status).toBe("unknown");
  });
  it("refused for certain with the row still a draft: the manual ways come back", async () => {
    quoteDraft();
    const stale = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: "An older subject", body: "Please find our quote.", to: "buyer@acme.test" }, deps());
    expect(stale.status).toBe(409);
    expect(manual(stale)).toBe(true);
    const refused: DraftApprovalDeps = { ...deps(), send: async (mail) => { sends.push(mail); return { ok: false, code: "recipient_refused", error: "Refused by the provider." }; } };
    const r = history();
    const out = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, refused);
    expect(out.status).toBe(403);
    expect(manual(out)).toBe(true);
    expect(history().status).toBe("drafted");
    const noProvider: DraftApprovalDeps = { ...deps(), provider: async () => null };
    const none = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, noProvider);
    expect(none.status).toBe(503);
    expect(manual(none)).toBe(true);
  });
});

describe("the manual ways follow what happened, not the status code", () => {
  const quoteDraft = () => draft({ to_email: "buyer@acme.test", related_to_type: "quote", related_to_id: QUOTE });
  it("a plain provider refusal (a 502, certain, the draft back in the queue) brings the manual ways back", async () => {
    quoteDraft();
    const refused: DraftApprovalDeps = { ...deps(), send: async () => ({ ok: false, code: "provider_error", error: "The provider refused it.", uncertain: false }) };
    const r = history();
    const out = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, refused);
    expect(out.status).toBe(502);
    expect(manualAfterApproveFailure(out.body)).toBe(true);
    expect(history().status).toBe("drafted");
  });
  it("a rate limit (try again shortly) does not", async () => {
    quoteDraft();
    const limited: DraftApprovalDeps = { ...deps(), send: async () => ({ ok: false, code: "rate_limited", error: "Slow down.", uncertain: false }) };
    const r = history();
    const out = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, limited);
    expect(out.status).toBe(429);
    expect(manualAfterApproveFailure(out.body)).toBe(false);
  });
  it("a refusal whose settle-back matches no row (someone moved the draft) is held with no manual ways", async () => {
    quoteDraft();
    const refused: DraftApprovalDeps = { ...deps(), send: async () => { history().status = "unknown"; return { ok: false, code: "provider_error", error: "The provider refused it.", uncertain: false }; } };
    const r = history();
    const out = await approveDraft({ org: ORG, user: USER, draftId: DRAFT, subject: String(r.subject), body: String(r.body), to: String(r.to_email) }, refused);
    expect(out.status).toBe(502);
    expect(out.body.error).toMatch(/Outcome unknown/);
    expect(manualAfterApproveFailure(out.body)).toBe(false);
  });
});

describe("a draft that can't be put back in the queue never gets its manual ways", () => {
  const quoteDraft = () => draft({ to_email: "buyer@acme.test", related_to_type: "quote", related_to_id: QUOTE });
  type Chain = { update: (patch: Row) => unknown; select: (columns?: string) => unknown };
  /** Runs `approve` with `change` applied right after the claim, and the restore-to-drafted write answering `restore`. */
  async function approveWithRestore(change: () => void, restore: { data: unknown; error: { message: string } | null }) {
    fake.rows("customers")[0].email = "buyer@acme.test";
    const from = db.from;
    db.from = (table: string) => {
      const q = from(table) as unknown as Chain;
      if (table === "email_history") {
        const update = q.update.bind(q);
        const select = q.select.bind(q);
        // The change lands after the claim has run, at the re-read of the claimed row (the claim itself filters on subject, body and address).
        q.select = (columns?: string) => { if (typeof columns === "string" && columns.startsWith("to_email")) change(); return select(columns); };
        q.update = (patch: Row) => {
          if (patch.status === "sending") { const out = update(patch); if (!AT_RECHECK.has(change)) change(); return out; }
          if (patch.status === "drafted") { const chain = { eq: () => chain, select: async () => restore }; return chain; }
          return update(patch);
        };
      }
      return q as never;
    };
    try { return await approve(); } finally { db.from = from; }
  }
  const changeBody = () => { history().body = "Someone else's edit."; };
  const changeAddress = () => { fake.rows("customers")[0].email = "new@acme.test"; };
  const AT_RECHECK = new Set([changeBody]);
  const changes = {
    "the draft's text changed after the claim": changeBody,
    "the customer's address changed after the claim": changeAddress,
  };
  for (const [what, change] of Object.entries(changes)) {
    it(`${what}, and the restore works: nothing sent, the manual ways come back`, async () => {
      quoteDraft();
      const out = await approveWithRestore(change, { data: [{ id: DRAFT }], error: null });
      expect(out.status).toBe(409);
      expect(manualAfterApproveFailure(out.body)).toBe(true);
      expect(sends).toEqual([]);
    });
    it(`${what}, but the restore errors or matches no row: held, no manual ways, nothing sent`, async () => {
      for (const restore of [{ data: null, error: { message: "network" } }, { data: [], error: null }]) {
        fake.rows("email_history").length = 0;
        quoteDraft();
        const out = await approveWithRestore(change, restore);
        expect(out.status).toBe(409);
        expect(out.body.error).toMatch(/couldn't be put back in the queue/);
        expect(manualAfterApproveFailure(out.body)).toBe(false);
      }
      expect(sends).toEqual([]);
    });
  }
});

describe("Needs Approval page: nothing is sent without a click, manual ways only without a provider", () => {
  const page = readFileSync("app/(dashboard)/approval/page.tsx", "utf8");
  it("after a send the toasts say where a bounce goes, never delivered or received (#778's wording)", () => {
    expect(page).toContain("toast.success(answer.provider === \"microsoft\" || answer.provider === \"resend\" ? SENT_TEXT[answer.provider as SentProvider] : OUTCOME_TEXT.sent);");
    expect(page).toContain("toast.success(SENT_TEXT.resend);");
    // The chase reminder's approval: its route names no provider, so it says only that delivery isn't confirmed.
    expect(page).toContain("toast.success(`Sent to ${item.customer}. Delivery isn't confirmed.`);");
    expect(page).not.toContain("toast.success(`Sent to ${item.customer}`);");
    expect(page).not.toContain('"Sent. You can check the record in Email history."');
    expect(page).not.toContain('"Sent through Resend."');
    expect(SENT_TEXT).toEqual({
      microsoft: "Sent from your mailbox. If it bounces, the bounce comes back to your Outlook inbox.",
      resend: "Sent. Delivery isn't confirmed. If it bounces, Tolra's sender gets the bounce, not you.",
    });
  });
  it("the Edit dialog has a To box (the refusals say \"Edit the address\"): saved only when changed, never empty", () => {
    expect(page).toContain("<DialogDescription>Adjust the address, subject or message before sending.</DialogDescription>");
    expect(page).toContain("setEditTo(item.to);");
    expect(page).toContain('toast.error("Enter an e-mail address to send to.")');
    expect(page).toContain("...(to !== item.to ? { to_email: to } : {})");
    expect(page).toMatch(/<label[^>]*>\s*To\s*<input[^>]*value=\{editTo\}/);
  });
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
    // The draft card also shows them again for a draft whose Approve and send was refused for certain (manualIds).
    const openers = /\{connected(?: && !manualIds\.has\(item\.id\))? \? null : <>/g;
    expect(page.match(openers)).toHaveLength(2);
    expect(page).toContain("{connected && !manualIds.has(item.id) ? null : <>");
    for (const label of ["Copy to Clipboard", "Copy draft", "Open in email app", "Mark as Sent Manually"]) {
      const start = page.indexOf("const renderDrafts");
      expect(page.indexOf(label, start)).toBeGreaterThan(start);
      for (let at = page.indexOf(label, start); at >= 0; at = page.indexOf(label, at + 1)) {
        const before = page.slice(0, at);
        expect(Math.max(before.lastIndexOf("{connected ? null : <>"), before.lastIndexOf("{connected && !manualIds.has(item.id) ? null : <>"))).toBeGreaterThan(before.lastIndexOf("</>}"));
      }
    }
  });
  it("after Approve and send is refused for certain, that draft's manual ways come back (never after an unknown outcome)", () => {
    // Only the server's own `manual: true` counts, never a status code (a 409 or 404 can mean someone else already sent it).
    expect(manualAfterApproveFailure({ manual: true })).toBe(true);
    for (const answer of [{}, { manual: "true" }, { manual: false }, null, undefined]) expect(manualAfterApproveFailure(answer), JSON.stringify(answer)).toBe(false);
    const fn = page.slice(page.indexOf("async function approveCustomerDraft"), page.indexOf("function resolveHeld"));
    expect(fn).toContain("const manual = manualAfterApproveFailure(answer);");
    expect(fn).toContain("if (manual) setManualIds((ids) => new Set(ids).add(item.id));");
    // A new Approve attempt clears that draft's earlier manual ways first (before the request), so they come back only on the new answer.
    expect(fn.indexOf("next.delete(item.id)")).toBeGreaterThan(fn.indexOf("window.confirm("));
    expect(fn.indexOf("next.delete(item.id)")).toBeLessThan(fn.indexOf('fetch("/api/email/approve"'));
    expect(fn).toContain("(manual ? MANUAL_AFTER_FAILURE_TEXT : \"\")");
    expect(MANUAL_AFTER_FAILURE_TEXT).toMatch(/Mark as Sent Manually/);
  });
  it("a document draft's confirmation says the PDF isn't attached and points at the document's own Send", () => {
    for (const type of ["quote", "invoice", "purchase_order", "delivery_note"]) expect(documentDraftNote(type)).toContain("The PDF is not attached");
    for (const type of ["general", "job", "rfq", "sales_order"]) expect(documentDraftNote(type)).toBe("");
  });
});
