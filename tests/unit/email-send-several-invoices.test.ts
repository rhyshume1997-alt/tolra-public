/**
 * Several invoices of one customer in one e-mail: the server's side (POST /api/email/send with more_invoices). Every invoice is read through the
 * caller's own session and checked like the first; one that isn't right refuses the lot, so nothing goes. Mocks only: no provider, no database.
 */
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => { throw new Error("service role used"); } }));

const ORG = "o-1";
const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>> }));
function builder(table: string) {
  let rows = [...(db.tables[table] ?? [])];
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
    in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q; },
    limit: (n: number) => { rows = rows.slice(0, n); return q; },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return q;
}
const session = { from: (table: string) => builder(table) };
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: async () => ({ supabase: session, user: { id: "u-1" }, profile: { id: "u-1", organization_id: ORG, role: "office" }, session: { support: false } }),
}));
const mailer = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/email/send-company-email", async (original) => {
  const real = await original<typeof import("@/lib/email/send-company-email")>();
  return { ...real, sendCompanyEmail: vi.fn(async (input: Record<string, unknown>) => { mailer.calls.push(input); return { ok: true, mode: "sent", provider: "microsoft", historyId: "h-1" }; }) };
});

import { POST } from "@/app/api/email/send/route";
import { checkInput, type CompanyEmailInput } from "@/lib/email/send-company-email";

const pdf = (text = "one") => Buffer.from(`%PDF-1.4 ${text}`).toString("base64");
const file = (ref: string, content = pdf()) => ({ filename: `invoice-${ref}.pdf`, content_base64: content });
const base = {
  kind: "invoice", record_id: id(1), to: ["acc@customer.test"], subject: "Invoices INV-1, INV-2 and INV-3", text: "Hello", idempotency_key: "fixture-key-0001",
  attachment: file("INV-1"), more_invoices: [{ record_id: id(2), attachment: file("INV-2") }, { record_id: id(3), attachment: file("INV-3") }],
};
const post = async (over: Record<string, unknown> = {}) => {
  const response = await POST(new Request("http://localhost/api/email/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...base, ...over }) }));
  return { status: response.status, body: await response.json() as { error?: string; status?: string } };
};
const invoice = (n: number, over: Record<string, unknown> = {}) => ({ id: id(n), organization_id: ORG, customer: "Customer Ltd", invoice_ref: `INV-${n}`, status: "issued", ...over });

beforeEach(() => {
  mailer.calls = [];
  db.tables = {
    invoices: [invoice(1), invoice(2), invoice(3)],
    customers: [{ id: "c-1", organization_id: ORG, name: "Customer Ltd", email: "Acc@Customer.test" }],
    user_profiles: [{ organization_id: ORG, email: "me@acme.test", workshop_email: null }],
  };
});

describe("several invoices in one e-mail", () => {
  it("goes once, to the customer on file, with every invoice's own PDF", async () => {
    expect(await post()).toMatchObject({ status: 200, body: { status: "sent" } });
    expect(mailer.calls).toHaveLength(1);
    expect(mailer.calls[0]).toMatchObject({ kind: "invoice", recordId: id(1), to: ["acc@customer.test"], maxAttachments: 20, requireLedger: true, refuseWithoutProvider: true });
    expect((mailer.calls[0].attachments as Array<{ filename: string }>).map((a) => a.filename)).toEqual(["invoice-INV-1.pdf", "invoice-INV-2.pdf", "invoice-INV-3.pdf"]);
  });

  it("one invoice on its own is sent exactly as before (no raised limit)", async () => {
    expect((await post({ more_invoices: undefined })).status).toBe(200);
    expect(mailer.calls[0]).not.toHaveProperty("maxAttachments");
  });

  it.each([
    ["another company's", () => { db.tables.invoices[1].organization_id = "o-2"; }, 404, /couldn't be found/],
    ["one that isn't there", () => { db.tables.invoices.splice(2, 1); }, 404, /couldn't be found/],
    ["a draft", () => { db.tables.invoices[1].status = "draft"; }, 409, /INV-2 is still a draft, so nothing was sent/],
    ["a void one", () => { db.tables.invoices[2].status = "void"; }, 409, /INV-3 was voided, so nothing was sent/],
    ["another customer's", () => { db.tables.invoices[2].customer = "Someone Else"; }, 409, /INV-3 is for a different customer, so nothing was sent/],
  ])("with %s among them, nothing goes", async (_label, spoil, status, error) => {
    spoil();
    const answer = await post();
    expect(answer.status).toBe(status);
    expect(answer.body.error).toMatch(error);
    expect(mailer.calls).toEqual([]);
  });

  it("each PDF has to be that invoice's own, and a PDF", async () => {
    expect((await post({ more_invoices: [{ record_id: id(2), attachment: file("INV-3") }] })).body.error).toMatch(/isn't this document's PDF/);
    expect((await post({ more_invoices: [{ record_id: id(2), attachment: file("INV-2", Buffer.from("<html></html>").toString("base64")) }] })).body.error).toMatch(/isn't a PDF/);
    expect(mailer.calls).toEqual([]);
  });

  it("refuses the same invoice twice, a missing first PDF, another kind of document, none, and more than 20", async () => {
    const more = (n: number) => Array.from({ length: n }, (_, i) => ({ record_id: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`, attachment: file("INV-2") }));
    for (const over of [
      { more_invoices: [{ record_id: id(1), attachment: file("INV-1") }] },
      { more_invoices: [base.more_invoices[0], base.more_invoices[0]] },
      { attachment: undefined },
      { kind: "quote" },
      { more_invoices: [] },
      { more_invoices: more(20) },
    ]) expect((await post(over)).status, JSON.stringify(over).slice(0, 80)).toBeGreaterThanOrEqual(400);
    expect(mailer.calls).toEqual([]);
  });

  it("the PDFs together have to fit in one e-mail (3 MB)", async () => {
    const big = Buffer.concat([Buffer.from("%PDF-1.4 "), Buffer.alloc(1_100_000)]).toString("base64");
    const answer = await post({ attachment: file("INV-1", big), more_invoices: [{ record_id: id(2), attachment: file("INV-2", big) }, { record_id: id(3), attachment: file("INV-3", big) }] });
    expect(answer.status).toBe(413);
    expect(answer.body.error).toMatch(/3\.\d MB together and one email can hold 3 MB, so nothing was sent/);
    expect(mailer.calls).toEqual([]);
  });

  it("only the customer's address on file or the company's own people", async () => {
    expect((await post({ to: ["stranger@evil.test"] })).status).toBe(403);
    expect((await post({ to: ["me@acme.test"] })).status).toBe(200);
  });

  it("the same customer written in capitals is one customer; when that is two records, neither address is trusted", async () => {
    db.tables.invoices[1].customer = "CUSTOMER LTD";
    expect((await post()).status).toBe(200);
    db.tables.customers.push({ id: "c-2", organization_id: ORG, name: "CUSTOMER LTD", email: "other@customer.test" });
    expect((await post()).status).toBe(403);
  });
});

describe("the mailer's attachment limit", () => {
  const mail = (count: number, over: Partial<CompanyEmailInput> = {}): CompanyEmailInput => ({
    organizationId: ORG, userId: "u-1", kind: "invoice", to: ["acc@customer.test"], subject: "Invoices", text: "Hello",
    attachments: Array.from({ length: count }, (_, i) => ({ filename: `invoice-INV-${i}.pdf`, content: Buffer.from("%PDF-1.4"), contentType: "application/pdf" })), ...over,
  });
  it("stays at five files, and is raised only where it is asked for; the size limit stays", () => {
    expect(checkInput(mail(5), {})).toHaveProperty("email");
    expect(checkInput(mail(6), {})).toMatchObject({ error: "Check the attachments." });
    expect(checkInput(mail(20, { maxAttachments: 20 }), {})).toHaveProperty("email");
    expect(checkInput(mail(21, { maxAttachments: 20 }), {})).toMatchObject({ error: "Check the attachments." });
    const huge = mail(2, { maxAttachments: 20 });
    huge.attachments![0].content = Buffer.alloc(5 * 1024 * 1024);
    expect(checkInput(huge, {})).toMatchObject({ error: "The attachments are too large to send (5 MB at most)." });
  });
});
