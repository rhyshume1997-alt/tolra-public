/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * BOUNDARY (module 4, Invoices): the customer statement PDF, end to end but for the browser: figures, PDF, send route, Send click.
 * Made-up companies only; the database is in memory and the mail provider is a recorder, so nothing leaves the machine.
 */
import { renderToBuffer } from "@react-pdf/renderer";
import { NextResponse } from "next/server";
import { createElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333", OTHER = "44444444-4444-4444-8444-444444444444", FOREIGN = "55555555-5555-4555-8555-555555555555";
const KEY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const state = vi.hoisted(() => ({ org: "", role: "office", support: false, origin: true, provider: true, fail: false, credit: 0 as unknown, db: null as any, ledger: new Map<string, any>(), reserved: [] as any[], sends: [] as any[], audits: [] as any[] }));

vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => state.origin,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (error: string, status: number) => NextResponse.json({ error }, { status }),
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: async (roles: string[]) => roles.includes(state.role) ? { supabase: state.db, user: { id: "person-1" }, profile: { organization_id: state.org }, session: { support: state.support } } : NextResponse.json({ error: "Forbidden" }, { status: 403 }),
}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => { throw new Error("Unexpected service role access"); } }));
vi.mock("@/lib/integrations/microsoft/token-source", () => ({ getDelegatedAccessToken: async () => (state.provider ? "fake-token" : null) }));
vi.mock("@/lib/integrations/microsoft/inbox-flow-switch", () => ({ inboxFlowOnFor: async () => false }));
vi.mock("@/lib/email/providers/microsoft", () => ({ microsoftProvider: () => ({ name: "microsoft", send: async (email: any) => { state.sends.push(email); return state.fail ? { outcome: "failed", detail: "refused" } : { outcome: "accepted", detail: "" }; } }) }));

import { GET, POST } from "@/app/api/email/statement/pdf/route";
import { StatementPDF } from "@/components/pdf/StatementPDF";
import { agedDebtors } from "@/lib/aged-debtors";
import { JNR_PROFILE } from "@/lib/company";
import { customerStatement, customerStatementDocument } from "@/lib/email/customer-statement";
import { type Statement, loadStatement, rememberStatement, sendStatement, statementEmailText, statementWarnings, unsettledStatement } from "@/lib/email/statement-send";
import { statementFileName } from "@/lib/invoices/customer-statement-figures";
import { fromPence, gbp } from "@/lib/money";
import { FakeDb } from "../support/fake-db";
import { ilikeMatch } from "../support/ilike";
import { pdfText } from "../support/pdf-text";

const proto = Object.getPrototypeOf(new FakeDb().from("x")) as Record<string, any>;
proto.ilike ??= function (this: { filters: Array<(r: Record<string, unknown>) => boolean> }, col: string, v: string) {
  this.filters.push((r) => ilikeMatch(r[col], v));
  return this;
};

const COMPANY = {
  ...JNR_PROFILE, name: "Practice Shop", documentName: "Practice Shop Ltd", addressLines: ["1 Example Way", "Exampletown"], phone: "", fax: "", email: "office@shop.example", website: "", vatNumber: "", logoSrc: undefined,
  bankDetails: { accountName: "Practice Shop Ltd", bankName: "Example Bank", sortCode: "00-00-00", accountNumber: "00000000", iban: "", bic: "" },
} as typeof JNR_PROFILE;

const inv = (id: string, extra: Record<string, unknown> = {}) => ({ id, organization_id: A, invoice_ref: `INV-${id}`, customer: "Acme Example Ltd", total: 100, amount_paid: 0, credited_amount: 0, refunded_amount: 0, status: "sent", invoice_date: "2026-10-01", created_at: "2026-10-01T09:00:00Z", due_date: "2026-12-01", payment_unverified: false, ...extra });
const tables = () => ({
  customers: [
    { id: C, organization_id: A, name: "Acme Example Ltd", email: "Accounts@acme.example", address: "2 Sample Road, Sampleton" },
    { id: OTHER, organization_id: A, name: "Bolt Example Ltd", email: "pay@bolt.example", address: "" },
    { id: FOREIGN, organization_id: B, name: "Foreign Example Ltd", email: "pay@foreign.example", address: "" },
  ],
  user_profiles: [{ id: "p1", organization_id: A, email: "boss@shop.example", workshop_email: null }, { id: "p2", organization_id: B, email: "boss@foreign.example", workshop_email: null }],
  invoices: [
    inv("1", { total: 120.1, amount_paid: 20.2, credited_amount: 10.05, status: "partial", due_date: "2026-10-31" }), // 89.85, 5 days
    inv("2", { total: 0.1, due_date: "2026-09-20", invoice_date: "2026-08-20" }), // 46 days
    inv("3", { total: 0.2, due_date: "2026-11-05" }), // due today
    inv("4", { total: 200, amount_paid: 60, refunded_amount: 10, status: "partial", due_date: null }), // 150, no due date
    inv("5", { total: 33.33, due_date: "2026-07-01", invoice_date: "2026-06-01", status: "overdue" }), // over 90
    ...["draft", "void", "voided", "cancelled", "credited", "written_off", "paid", null].map((status, i) => inv(`left-out-${i}`, { status, total: 7000 + i })),
    inv("unconfirmed", { payment_unverified: true, total: 8000 }),
    inv("settled", { amount_paid: 100, total: 100 }),
    inv("bolt", { customer: "Bolt Example Ltd", total: 9000 }),
    inv("foreign", { organization_id: B, total: 9500 }),
  ],
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-05T12:00:00Z"));
  for (const name of ["VERCEL_ENV", "EMAIL_PROVIDER", "EMAIL_RECIPIENT_DOMAINS", "EMAIL_RESEND_ORG_IDS", "RESEND_API_KEY", "EMAIL_FROM"]) vi.stubEnv(name, "");
  Object.assign(state, { org: A, role: "office", support: false, origin: true, provider: true, fail: false, credit: 15.5, reserved: [], sends: [], audits: [] });
  state.ledger.clear();
  state.db = Object.assign(new FakeDb(tables()), {
    rpc: async (fn: string, p: any) => {
      if (fn === "customer_credit") return { data: [{ customer: "Acme Example Ltd", credit: state.credit }], error: null };
      if (fn === "reserve_company_email") {
        const prior = state.ledger.get(p.p_key);
        if (prior && prior.status !== "failed") return { data: { ...prior, replay: true }, error: null };
        state.reserved.push(p);
        const entry = { send_id: p.p_key, history_id: "h-1", status: p.p_mode, replay: false };
        state.ledger.set(p.p_key, entry);
        return { data: entry, error: null };
      }
      if (fn === "complete_company_email") { state.ledger.get(p.p_send).status = p.p_outcome; return { data: null, error: null }; }
      if (fn === "write_audit") { state.audits.push(p); return { data: null, error: null }; }
      if (fn === "record_company_email_provenance") return { data: null, error: null };
      throw new Error(`Unexpected RPC ${fn}`);
    },
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const get = (id: string) => GET(new Request(`https://app.test/api/email/statement/pdf?customer_id=${id}`));
const post = (data: unknown) => POST(new Request("https://app.test/api/email/statement/pdf", { method: "POST", body: JSON.stringify(data) }));
const made = async (id = C) => (await (await get(id)).json()) as Statement;
const render = (s: Statement) => renderToBuffer(createElement(StatementPDF, { data: { figures: s.figures, version: s.version, billTo: [s.figures.customer], company: COMPANY } }) as any);
async function message(s: Statement, extra: Record<string, unknown> = {}) {
  const pdf = await render(s);
  return { customer_id: s.figures.customerId, to: ["accounts@acme.example"], subject: "Your statement", text: "Please find attached", attachment: { filename: s.filename, content_base64: pdf.toString("base64") }, version: s.version, idempotency_key: KEY, ...extra };
}
/** Refused, and nothing reserved, sent or drafted. */
async function refused(response: Response, status: number, words?: RegExp) {
  expect(response.status).toBe(status);
  if (words) expect((await response.json()).error).toMatch(words);
  expect(state.sends).toEqual([]);
  expect(state.reserved).toEqual([]);
}

describe("the figures", () => {
  it("match the statement e-mail to the penny: same invoices, same total, same credit", async () => {
    const { figures, recordId } = await customerStatementDocument(state.db, A, C);
    const mail = await customerStatement(state.db, A, C);
    expect(figures.totalDuePence).toBe(8985 + 10 + 20 + 15000 + 3333);
    expect(mail.text).toContain(`Total outstanding invoices: ${gbp(fromPence(figures.totalDuePence), 2)}`);
    expect(mail.text).toContain(`Unallocated credit (shown separately): ${gbp(fromPence(figures.creditPence), 2)}`);
    for (const row of figures.invoices) expect(mail.text).toContain(`${row.reference} | Due ${row.due || "No due date"} | Outstanding ${gbp(fromPence(row.balancePence), 2)}`);
    expect(mail.text.match(/ \| Outstanding /g)).toHaveLength(figures.invoices.length);
    // The same figures by the same digest, under a name of its own: Approvals can tell the one that goes with a PDF.
    expect(recordId.replace("customer_statement_pdf:", "customer_statement:")).toBe(mail.recordId);
    expect(recordId.startsWith("customer_statement:")).toBe(false);
  });
  it("keeps the make-up of recordId, so drafts already waiting in Approvals still match", async () => {
    const { createHash } = await import("node:crypto");
    state.db.tables.invoices = [inv("1", { total: 90, due_date: null })];
    const digest = createHash("sha256").update(JSON.stringify([A, C, "accounts@acme.example", [{ id: "1", reference: "INV-1", due: "No due date", pence: 9000 }], 1550])).digest("hex");
    expect((await customerStatement(state.db, A, C)).recordId).toBe(`customer_statement:${C}:${digest}`);
  });
  it("invoices under the name in other capitals, or with spaces round it, are the same customer's: email, draft and PDF agree", async () => {
    const plain = (await customerStatementDocument(state.db, A, C)).figures.totalDuePence;
    state.db.tables.invoices.push(inv("caps", { customer: "ACME EXAMPLE LTD", total: 10 }), inv("spaces", { customer: "  acme example ltd ", total: 5 }), inv("owing-credit", { customer: "ACME EXAMPLE LTD", total: 10, amount_paid: 14 }),
      inv("longer", { customer: "Acme Example Ltd (Leeds)", total: 600 }), inv("elsewhere", { organization_id: B, customer: "ACME EXAMPLE LTD", total: 700 }));
    const rpc = state.db.rpc;
    state.db.rpc = async (fn: string, p: any) => fn === "customer_credit" ? { data: [{ customer: "Acme Example Ltd", credit: 15.5 }, { customer: "ACME EXAMPLE LTD", credit: 4 }, { customer: "Acme Example Ltd (Leeds)", credit: 90 }], error: null } : rpc(fn, p);
    const { figures } = await customerStatementDocument(state.db, A, C);
    const mail = await customerStatement(state.db, A, C);
    expect(figures.totalDuePence).toBe(plain + 1000 + 500);
    expect(figures.creditPence).toBe(1950);
    expect(mail.text).toContain(`Total outstanding invoices: ${gbp(fromPence(plain + 1500), 2)}`);
    expect(mail.text).toContain("Unallocated credit (shown separately): £19.50");
    const pdf = pdfText(await render(await made())).replace(/\n/g, "");
    for (const ref of ["INV-caps", "INV-spaces"]) { expect(mail.text).toContain(ref); expect(pdf).toContain(ref); }
    for (const ref of ["INV-longer", "INV-elsewhere"]) { expect(mail.text).not.toContain(ref); expect(pdf).not.toContain(ref); }
    // Another record with the same name but for a space: whose invoices they are can't be told, so there is no statement.
    state.db.tables.customers.push({ id: "dup", organization_id: A, name: "acme example ltd ", email: "x@acme.example" });
    await expect(customerStatement(state.db, A, C)).rejects.toThrow(/More than one customer has this name/);
    await refused(await get(C), 400, /More than one customer has this name/);
  });
  it("a name's own wildcards mean themselves, and more invoices than one page are all read", async () => {
    state.db.tables.customers[0].name = "Söns 100%_Example";
    state.db.tables.invoices = [...Array.from({ length: 2300 }, (_, i) => inv(String(10000 + i), { customer: i % 2 ? "SÖNS 100%_EXAMPLE" : "Söns 100%_Example", total: 1 })), inv("other", { customer: "Söns 100 or so XExample", total: 50 })];
    const { figures } = await customerStatementDocument(state.db, A, C);
    expect(figures.invoices).toHaveLength(2300);
    expect(figures.totalDuePence).toBe(230000);
  });
  it("part payments, credits and refunds: every row adds up across", async () => {
    const { figures } = await customerStatementDocument(state.db, A, C);
    for (const r of figures.invoices) expect(r.totalPence - r.paidPence - r.creditedPence + r.refundedPence).toBe(r.balancePence);
    expect(figures.invoices.find((r) => r.id === "1")).toMatchObject({ totalPence: 12010, paidPence: 2020, creditedPence: 1005, balancePence: 8985 });
    expect(figures.invoices.find((r) => r.id === "4")).toMatchObject({ refundedPence: 1000, balancePence: 15000 });
  });
  it("leaves out draft, void, cancelled, credited, written-off, paid, settled, unconfirmed and other customers' invoices", async () => {
    const { figures } = await customerStatementDocument(state.db, A, C);
    expect(figures.invoices.map((r) => r.id)).toEqual(["5", "2", "1", "3", "4"]); // oldest first
    expect(figures.unconfirmed).toBe(1);
  });
  it("ages like the aged debtors card, and credit is never taken off the total", async () => {
    const { figures } = await customerStatementDocument(state.db, A, C);
    const card = agedDebtors(state.db.rows("invoices").filter((r: any) => r.organization_id === A && r.customer === "Acme Example Ltd").map((r: any) => ({ customer: r.customer, rawStatus: r.status, amount: r.total, amountPaid: r.amount_paid, credited: r.credited_amount, refunded: r.refunded_amount, paymentUnverified: r.payment_unverified, dueDate: r.due_date })), "2026-11-05");
    expect(figures.ageing).toEqual(card.buckets);
    expect(figures.ageing).toEqual({ current: 20, d1_30: 8985, d31_60: 10, d61_90: 0, d90_plus: 3333, no_due_date: 15000 });
    expect(figures.overduePence).toBe(card.overduePence);
    const before = figures.totalDuePence;
    state.credit = 0;
    expect((await customerStatementDocument(state.db, A, C)).figures.totalDuePence).toBe(before);
  });
  it("another company's customer is not found, whoever asks", async () => {
    await refused(await get(FOREIGN), 404, /not found/i);
    state.org = B;
    await refused(await get(C), 404, /not found/i);
  });
  it("two customers with one name stay ambiguous; a bad amount or bad credit stops it", async () => {
    state.db.tables.customers.push({ id: "dup", organization_id: A, name: "ACME EXAMPLE LTD", email: "x@acme.example" });
    await refused(await get(C), 400, /More than one customer has this name/);
    state.db.tables.customers.pop();
    state.db.tables.invoices[0].total = "broken";
    await refused(await get(C), 400, /amount is invalid\. No statement was made/);
    state.db.tables = tables(); state.credit = -1;
    await refused(await get(C), 400, /credit is invalid/);
  });
  it.each(["workshop", "viewer"])("role %s is refused", async (role) => { state.role = role; await refused(await get(C), 403); });
});

describe("the PDF", () => {
  it("prints the invoices, ageing, total due, separate credit, company and bank details, and carries its version", async () => {
    const s = await made();
    const pdf = await render(s);
    const text = pdfText(pdf).replace(/\n/g, ""); // kerned words come out in pieces
    for (const words of ["STATEMENT", "INV-1", "120.10", "20.20", "10.05", "89.85", "31/10/2026", "5 days", "Refunded", "Exampletown", "Example Bank", "00000000"]) expect(text).toContain(words);
    expect(text).toContain("273.48"); // the total due
    expect(text).toContain("15.50"); // the credit, on its own line
    for (const words of ["left-out", "unconfirmed", "9,000", "9,500"]) expect(text).not.toContain(words);
    expect(pdf.includes(s.version, 0, "latin1")).toBe(true);
  });
  it("runs to more pages when there are many invoices, and every one is on it", async () => {
    state.db.tables.invoices = Array.from({ length: 70 }, (_, i) => inv(String(1000 + i), { total: 1.01 }));
    const s = await made();
    expect(s.figures.totalDuePence).toBe(7070);
    const text = pdfText(await render(s)).replace(/\n/g, "");
    for (let i = 0; i < 70; i++) expect(text).toContain(`INV-${1000 + i}`);
    expect(text).toMatch(/Page 1 of [2-9]/);
  }, 20_000);
  it.each([1, 13, 30])("the table starts below an address of %i lines, and no higher than on the other documents", async (lines) => {
    type Node = { type?: string; value?: string; box?: { top: number; height: number }; children?: Node[] };
    const s = await made();
    const billTo = Array.from({ length: lines }, (_, i) => `Address line ${i + 1}, Sampleton`);
    let layout: Node | undefined;
    const element = StatementPDF({ data: { figures: s.figures, version: s.version, billTo, company: COMPANY } }) as ReactElement<{ onRender?: (made: { _INTERNAL__LAYOUT__DATA_: Node }) => void }>;
    await renderToBuffer(createElement(element.type, { ...element.props, onRender: (made: { _INTERNAL__LAYOUT__DATA_: Node }) => { layout = made._INTERNAL__LAYOUT__DATA_; } } as any) as any);
    // Where each piece of text is on the first page, from its top (a box's own top is counted from its parent's).
    const found = new Map<string, { top: number; bottom: number }>();
    const words = (node: Node): string => (node.value ?? "") + (node.children ?? []).map(words).join("");
    const walk = (node: Node, above: number) => {
      const top = above + (node.box?.top ?? 0);
      if (node.type === "TEXT") found.set(words(node), { top, bottom: top + node.box!.height });
      else for (const child of node.children ?? []) walk(child, top);
    };
    walk(layout!.children![0], 0);
    expect(found.get("Statement To:")!.top).toBeCloseTo(174, 0);
    expect(found.get("Invoice")!.top).toBeGreaterThan(found.get(billTo[lines - 1])!.bottom);
    expect(found.get("Invoice")!.top).toBeGreaterThanOrEqual(280);
    if (lines === 1) expect(found.get("Invoice")!.top).toBeLessThan(283);
  });
  it("the file name is the customer's and the day's, whatever the name holds", () => {
    expect(statementFileName("Acme & Söns / Ltd", "2026-11-05")).toBe("statement-acme-sons-ltd-2026-11-05.pdf");
    expect(statementFileName("株式会社", "2026-11-05")).toBe("statement-customer-2026-11-05.pdf");
  });
});

describe("sending", () => {
  it("sends the one e-mail the person pressed Send on, with this customer's PDF, once per key", async () => {
    const body = await message(await made());
    const out = await post(body);
    expect(out.status).toBe(200);
    expect(await out.json()).toMatchObject({ status: "sent", provider: "microsoft" });
    expect(state.sends).toHaveLength(1);
    expect(state.sends[0]).toMatchObject({ to: ["accounts@acme.example"], subject: "Your statement", attachments: [{ filename: "statement-acme-example-ltd-2026-11-05.pdf", contentType: "application/pdf" }] });
    expect(state.reserved[0]).toMatchObject({ p_org: A, p_related_type: "general", p_mode: "sending" });
    expect(state.reserved[0].p_related_id).toMatch(new RegExp(`^customer_statement_pdf:${C}:`));
    expect((await post(body)).status).toBe(200);
    expect(state.sends).toHaveLength(1);
  });
  it("the team may get it; another customer, another company's staff or a stranger may not", async () => {
    const s = await made();
    for (const to of ["pay@bolt.example", "boss@foreign.example", "stranger@else.example"]) {
      await refused(await post(await message(s, { to: [to] })), 403, /on file or to your own team/);
      await refused(await post(await message(s, { to: ["accounts@acme.example", to] })), 403);
    }
    await refused(await post(await message(s, { to: ["not an address"] })), 400);
    expect((await post(await message(s, { to: ["boss@shop.example"] }))).status).toBe(200);
  });
  it("one customer's PDF can't go in another's e-mail, even renamed", async () => {
    const acme = await made(), bolt = await made(OTHER);
    const boltPdf = (await message(bolt)).attachment;
    await refused(await post(await message(acme, { attachment: boltPdf })), 400, /isn't this customer's statement/);
    await refused(await post(await message(acme, { attachment: { ...boltPdf, filename: acme.filename } })), 400, /isn't this customer's statement/);
    await refused(await post(await message(acme, { customer_id: OTHER, to: ["pay@bolt.example"] })), 409);
  });
  it("another company's customer is refused", async () => {
    await refused(await post(await message(await made(), { customer_id: FOREIGN, to: ["pay@foreign.example"] })), 404);
  });
  it("needs a real PDF with its own name, and not a huge one", async () => {
    const s = await made();
    // Made once: only the attachment differs between these.
    const body = await message(s);
    const { attachment } = body;
    await refused(await post({ ...body, attachment: undefined }), 400);
    await refused(await post({ ...body, attachment: { ...attachment, content_base64: Buffer.from("not a pdf at all").toString("base64") } }), 400, /isn't a PDF/);
    await refused(await post({ ...body, attachment: { ...attachment, filename: "statement.pdf" } }), 400);
    const huge = Buffer.alloc(5 * 1024 * 1024 + 1); huge.write("%PDF-");
    await refused(await post({ ...body, attachment: { ...attachment, content_base64: huge.toString("base64") } }), 413);
  });
  it.each([
    ["a payment", () => { state.db.tables.invoices[0].amount_paid = 30; }],
    ["a payment and a refund that leave the balance alone", () => { Object.assign(state.db.tables.invoices[0], { amount_paid: 30.2, refunded_amount: 10 }); }],
    ["a new address", () => { state.db.tables.customers[0].email = "new@acme.example"; state.db.tables.user_profiles.push({ organization_id: A, email: "accounts@acme.example" }); }],
    ["the next day", () => { vi.setSystemTime(new Date("2026-11-06T12:00:00Z")); }],
  ])("refuses when the account moved on since the box was opened: %s", async (_name, change) => {
    const body = await message(await made());
    change();
    await refused(await post(body), 409, /changed since you opened this box/);
  });
  it("a shared name, support access, another site and other roles are refused", async () => {
    const body = await message(await made());
    state.support = true; await refused(await post(body), 403, /Support access/); state.support = false;
    state.origin = false; await refused(await post(body), 403); state.origin = true;
    state.role = "workshop"; await refused(await post(body), 403); state.role = "office";
    state.db.tables.customers.push({ id: "dup", organization_id: A, name: "Acme Example Ltd", email: "x@acme.example" });
    await refused(await post(body), 400, /More than one customer/);
  });
  it("without an authorised way to send, nothing is sent and nothing is saved; a provider's refusal is audited", async () => {
    const body = await message(await made());
    state.provider = false; await refused(await post(body), 503);
    state.provider = true; state.fail = true;
    expect((await post(body)).status).toBe(502);
    expect(state.audits.at(-1)).toMatchObject({ p_entity_table: "customers", p_entity_id: C, p_new: { outcome: "failed" } });
  });
  it("a restricted site's recipient list still holds", async () => {
    const body = await message(await made());
    vi.stubEnv("EMAIL_RECIPIENT_DOMAINS", "shop.example");
    await refused(await post(body), 403);
  });
});

describe("the browser side (the box itself: customer-statement-actions.test.ts)", () => {
  const viaRoute = (async (url: string, init?: RequestInit) => (init?.method === "POST" ? POST : GET)(new Request(`https://app.test${url}`, init))) as typeof fetch;
  it("reading the statement and its first wording sends nothing; the Send click sends once", async () => {
    const s = await loadStatement(C, viaRoute);
    expect(state.sends).toEqual([]);
    const words = statementEmailText(s.figures, { name: "Practice Shop", hasBankDetails: true });
    expect(words.subject).toBe("Statement of account 05/11/2026 from Practice Shop");
    expect(words.body).toContain(`Total due: ${gbp(fromPence(s.figures.totalDuePence), 2)}`);
    expect(words.body).toContain("not taken off the total: £15.50");
    const pdf = new Blob([new Uint8Array(await render(s))]);
    const out = await sendStatement(s, async () => pdf, { to: s.figures.email, ...words }, KEY, viaRoute);
    expect(out).toMatchObject({ kind: "sent", provider: "microsoft" });
    expect(state.sends).toHaveLength(1);
  });
  it("says so when the account changed, and when the answer never came", async () => {
    const s = await loadStatement(C, viaRoute);
    const pdf = new Blob([new Uint8Array(await render(s))]);
    const fields = { to: "accounts@acme.example", subject: "S", body: "B" };
    state.db.tables.invoices[0].amount_paid = 40;
    expect(await sendStatement(s, async () => pdf, fields, KEY, viaRoute)).toMatchObject({ kind: "error", changed: true });
    const lost = await sendStatement(s, async () => pdf, fields, KEY, async () => { throw new TypeError("connection lost"); });
    expect(lost.kind).toBe("uncertain");
    rememberStatement(C, KEY, lost);
    expect(unsettledStatement(C)).toEqual({ key: KEY, uncertain: true });
    rememberStatement(C, KEY, { kind: "sent" });
    expect(unsettledStatement(C)).toBeNull();
    expect(await sendStatement(s, async () => { throw new Error("no PDF"); }, fields, KEY, viaRoute)).toEqual({ kind: "error", message: "no PDF" });
    expect(state.sends).toEqual([]);
  });
  it("warns about no address, nothing to pay and invoices left out", async () => {
    const { figures } = await made();
    expect(statementWarnings(figures)).toEqual([expect.stringMatching(/^1 imported invoice is left out/)]);
    expect(statementWarnings({ ...figures, email: "", invoices: [], unconfirmed: 0 })).toHaveLength(2);
  });
});
