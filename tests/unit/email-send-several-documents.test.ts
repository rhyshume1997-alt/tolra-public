/**
 * Several quotes, delivery notes, sales orders (one customer) or purchase orders (one supplier) in one e-mail: the server's side (POST /api/email/send
 * with more_quotes, more_delivery_notes, more_sales_orders, more_purchase_orders). Every document is read through the caller's own session and checked
 * like the first; one that isn't right refuses the lot. Each document gets its own audit row. Mocks only: no provider, no database, nothing is sent.
 */
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => { throw new Error("service role used"); } }));

const ORG = "o-1";
const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, audits: [] as Array<Record<string, unknown>>, patterns: [] as string[], namesFail: false }));
function builder(table: string) {
  let rows = [...(db.tables[table] ?? [])];
  let error: { code: string } | null = null;
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
    in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q; },
    // Only the text between the outer wildcards counts here: whether a wide match is the exact name is the code's own to decide.
    ilike: (c: string, pattern: string) => {
      db.patterns.push(pattern);
      const text = pattern.replace(/^%|%$/g, "").replace(/\\(.)/g, "$1");
      rows = rows.filter((r) => String(r[c] ?? "").toLowerCase().includes(text));
      if (db.namesFail) error = { code: "500" };
      return q;
    },
    order: () => q,
    range: (from: number, to: number) => { rows = rows.slice(from, to + 1); return q; },
    limit: (n: number) => { rows = rows.slice(0, n); return q; },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (v: { data: unknown[] | null; error: unknown }) => unknown) => Promise.resolve({ data: error ? null : rows, error }).then(resolve),
  };
  return q;
}
const session = {
  from: (table: string) => builder(table),
  rpc: async (name: string, args: Record<string, unknown>) => { expect(name).toBe("write_audit"); db.audits.push(args); return { data: null, error: null }; },
};
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: async () => ({ supabase: session, user: { id: "u-1" }, profile: { id: "u-1", organization_id: ORG, role: "office" }, session: { support: false } }),
}));
const mailer = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>>, answer: {} as Record<string, unknown> }));
vi.mock("@/lib/email/send-company-email", async (original) => {
  const real = await original<typeof import("@/lib/email/send-company-email")>();
  return { ...real, sendCompanyEmail: vi.fn(async (input: Record<string, unknown>) => { mailer.calls.push(input); return mailer.answer; }) };
});

import { POST } from "@/app/api/email/send/route";
import { CORRECT_THE_CUSTOMER, MORE_FIELDS } from "@/lib/email/more-documents";

type Case = { kind: "quote" | "delivery_note" | "sales_order" | "purchase_order"; field: string; table: string; number: string; file: string; party: "customer" | "supplier"; bad: Array<[Record<string, unknown>, RegExp]> };
const CASES: Case[] = [
  { kind: "quote", field: "more_quotes", table: "quotes", number: "quote_ref", file: "quote", party: "customer", bad: [[{ status: "rejected" }, /D-2 was rejected by the customer, so nothing was sent/], [{ status: "superseded" }, /D-2 has been replaced by a newer version, so nothing was sent/]] },
  // A delivery note can be e-mailed at every status it can have, so it has no wrong one.
  { kind: "delivery_note", field: "more_delivery_notes", table: "delivery_notes", number: "dn_number", file: "delivery-note", party: "customer", bad: [] },
  { kind: "sales_order", field: "more_sales_orders", table: "sales_orders", number: "so_number", file: "sales-order", party: "customer", bad: [[{ so_number: "" }, /has no number yet, so nothing was sent/], [{ status: "closed" }, /D-2 was cancelled or closed, so nothing was sent/]] },
  { kind: "purchase_order", field: "more_purchase_orders", table: "purchase_orders", number: "po_ref", file: "purchase-order", party: "supplier", bad: [[{ status: "draft" }, /D-2 is still a draft, so nothing was sent/], [{ status: "cancelled" }, /D-2 was cancelled, so nothing was sent/]] },
];
const b64 = (text: string | Buffer) => Buffer.from(text).toString("base64");

describe.each(CASES)("several documents in one e-mail: $kind", ({ kind, field, table, number, file, party, bad }) => {
  const pdf = (n: number, content = b64("%PDF-1.4 one")) => ({ filename: `${file}-D-${n}.pdf`, content_base64: content });
  const more = (n: number, content?: string) => ({ record_id: id(n), attachment: pdf(n, content) });
  const base = { kind, record_id: id(1), to: ["orders@party.test"], subject: "D-1, D-2 and D-3", text: "Hello", idempotency_key: "fixture-key-0001", attachment: pdf(1), [field]: [more(2), more(3)] };
  const post = async (over: Record<string, unknown> = {}) => {
    const response = await POST(new Request("http://localhost/api/email/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...base, ...over }) }));
    return { status: response.status, body: await response.json() as { error?: string; status?: string } };
  };
  const nothingSent = () => { expect(mailer.calls).toEqual([]); expect(db.audits).toEqual([]); };
  const records = party === "customer" ? "customers" : "suppliers";

  beforeEach(() => {
    mailer.calls = [];
    mailer.answer = { ok: true, mode: "sent", provider: "microsoft", historyId: "h-1" };
    db.audits = [];
    db.patterns = [];
    db.namesFail = false;
    db.tables = {
      [table]: [1, 2, 3].map((n) => ({ id: id(n), organization_id: ORG, [party]: "Party Ltd", [number]: `D-${n}`, status: "sent" })),
      [records]: [{ id: "p-1", organization_id: ORG, name: "Party Ltd", email: "Orders@Party.test" }],
      user_profiles: [{ organization_id: ORG, email: "me@acme.test", workshop_email: null }],
    };
  });

  it("the same party: one e-mail with every document's own PDF, and an audit row for each extra one", async () => {
    expect(MORE_FIELDS[kind]).toBe(field);
    expect(await post()).toMatchObject({ status: 200, body: { status: "sent" } });
    expect(mailer.calls).toHaveLength(1);
    expect(mailer.calls[0]).toMatchObject({ kind, recordId: id(1), to: ["orders@party.test"], maxAttachments: 20, requireLedger: true, refuseWithoutProvider: true });
    expect((mailer.calls[0].attachments as Array<{ filename: string }>).map((a) => a.filename)).toEqual([1, 2, 3].map((n) => `${file}-D-${n}.pdf`));
    // The first has the e-mail's history row, as when it is sent alone; the others point to it.
    expect(db.audits.map((audit) => [audit.p_entity_table, audit.p_entity_id, audit.p_new, audit.p_metadata])).toEqual([2, 3].map((n) => [table, id(n), { outcome: "sent" }, { channel: "email-send", history_id: "h-1" }]));
  });

  it("one document on its own is sent exactly as before", async () => {
    expect((await post({ [field]: undefined })).status).toBe(200);
    expect(mailer.calls[0]).not.toHaveProperty("maxAttachments");
    expect(db.audits).toEqual([]);
  });

  it("a failed or unclear send leaves an audit row on every document, and none says sent", async () => {
    for (const [uncertain, outcome] of [[false, "failed"], [true, "unknown"]] as const) {
      db.audits = [];
      mailer.answer = { ok: false, code: "provider_error", error: "No", ...(uncertain ? { uncertain } : {}) };
      expect((await post()).status).toBe(502);
      expect(db.audits.map((audit) => [audit.p_entity_table, audit.p_entity_id, audit.p_new])).toEqual([1, 2, 3].map((n) => [table, id(n), { outcome }]));
    }
  });

  it("a draft for Approvals is not recorded as sent", async () => {
    mailer.answer = { ok: true, mode: "drafted", provider: "none", historyId: "h-1" };
    expect((await post()).body.status).toBe("drafted");
    expect(db.audits).toEqual([]);
  });

  it.each([
    ["another company's", () => { db.tables[table][1].organization_id = "o-2"; }, 404, /couldn't be found, so nothing was sent/],
    ["one that isn't there", () => { db.tables[table].splice(2, 1); }, 404, /couldn't be found, so nothing was sent/],
    ["another party's", () => { db.tables[table][2][party] = "Someone Else"; }, 409, new RegExp(`D-3 is for a different ${party}, so nothing was sent`)],
    ["nobody's name on any", () => { for (const row of db.tables[table]) row[party] = " "; }, 409, new RegExp(`has no ${party} name`)],
  ])("with %s among them, nothing goes", async (_label, spoil, status, error) => {
    spoil();
    const answer = await post({ to: ["me@acme.test"] });
    expect(answer.status).toBe(status);
    expect(answer.body.error).toMatch(error);
    nothingSent();
  });

  it("one that can't be e-mailed on its own refuses the lot, wherever it is", async () => {
    for (const [change, error] of bad) {
      const before = { ...db.tables[table][1] };
      Object.assign(db.tables[table][1], change);
      const answer = await post();
      expect([answer.status, answer.body.error]).toEqual([409, expect.stringMatching(error)]);
      const asFirst = await post({ record_id: id(2), attachment: pdf(2), [field]: [more(1)] });
      expect(asFirst.status, "as the first").toBe(409);
      db.tables[table][1] = before;
    }
    nothingSent();
  });

  it("each PDF has to be that document's own, and a PDF", async () => {
    expect((await post({ [field]: [{ record_id: id(2), attachment: pdf(3) }] })).body.error).toMatch(/isn't this document's PDF/);
    expect((await post({ [field]: [more(2, b64("<html></html>"))] })).body.error).toMatch(/isn't a PDF/);
    nothingSent();
  });

  it("refuses the same document twice, a missing first PDF, none, more than 20, and more than 3 MB", async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ record_id: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`, attachment: pdf(2) }));
    for (const over of [{ [field]: [more(1)] }, { [field]: [more(2), more(2)] }, { [field]: [more(2), { ...more(2), record_id: id(2).toUpperCase() }] }, { attachment: undefined }, { [field]: [] }, { [field]: many }]) {
      expect((await post(over)).status, JSON.stringify(over).slice(0, 80)).toBe(400);
    }
    const big = b64(Buffer.concat([Buffer.from("%PDF-1.4 "), Buffer.alloc(1_100_000)]));
    const answer = await post({ attachment: pdf(1, big), [field]: [more(2, big), more(3, big)] });
    expect(answer.status).toBe(413);
    expect(answer.body.error).toMatch(new RegExp(`one email can hold 3 MB, so nothing was sent\\. Untick some of the ${kind.replace("_", " ")}s`));
    nothingSent();
  });

  it("a more_* field works only with its own kind, and only one of them", async () => {
    for (const other of Object.values(MORE_FIELDS).filter((name) => name !== field)) {
      expect((await post({ [field]: undefined, [other]: [more(2)] })).status, other).toBe(400);
      expect((await post({ [other]: [more(2)] })).status, `${field} with ${other}`).toBe(400);
    }
    nothingSent();
  });

  it("only the party's address on file or the company's own people; one name on two records is trusted for neither", async () => {
    expect((await post({ to: ["stranger@evil.test"] })).status).toBe(403);
    nothingSent();
    db.tables[table][1][party] = "PARTY LTD";
    expect((await post()).status).toBe(200);
    db.tables[records].push({ id: "p-2", organization_id: ORG, name: "PARTY LTD", email: "other@party.test" });
    expect((await post()).status).toBe(403);
  });

  if (kind === "delivery_note" || kind === "sales_order") {
    it("linked to a customer record: capitals and end spaces don't matter, another record isn't the same customer", async () => {
      const rows = db.tables[table];
      for (const row of rows) row.customer_id = "p-1";
      rows[1].customer = " PARTY ltd ";
      expect((await post()).status).toBe(200);
      mailer.calls = []; db.audits = [];
      for (const other of ["p-2", null]) {
        rows[2].customer_id = other;
        expect((await post()).body.error).toMatch(/D-3 is for a different customer/);
      }
      nothingSent();
    });
  }

  if (kind === "delivery_note" || kind === "sales_order") {
    it("one made out to another customer than the record it is linked to refuses the lot, wherever it is, and is refused on its own too", async () => {
      const rows = db.tables[table];
      for (const row of rows) row.customer_id = "p-1";
      for (const at of [0, 1, 2]) {
        rows[at].customer = "Someone Else";
        expect(await post()).toEqual({ status: 409, body: { error: `D-${at + 1} is made out to Someone Else but linked to Party Ltd, so nothing was sent. Correct the customer first: press Edit, pick the right one and save. If it can't be edited any more, download its PDF and send it from your own mailbox.` } });
        rows[at].customer = "Party Ltd";
      }
      // Every one of them edited the same way is still not that record's.
      for (const row of rows) row.customer = "Someone Else";
      expect((await post()).status).toBe(409);
      db.tables[records] = [];
      expect((await post({ to: ["me@acme.test"] })).body.error).toMatch(/linked to couldn't be checked, so nothing was sent/);
      nothingSent();
      db.tables[records] = [{ id: "p-1", organization_id: ORG, name: "Party Ltd", email: "orders@party.test" }];
      const alone = { [field]: undefined };
      const refusal = { status: 409, body: { error: `D-1 is made out to Someone Else but linked to Party Ltd, so nothing was sent. ${CORRECT_THE_CUSTOMER}` } };
      expect(await post(alone)).toEqual(refusal);
      expect(await post({ ...alone, to: ["me@acme.test"] }), "nor to the company's own people").toEqual(refusal);
      // A link to a record that can't be found is no safer.
      db.tables[records] = [];
      expect((await post({ ...alone, to: ["me@acme.test"] })).body.error).toMatch(/^D-1 is linked to a customer that couldn't be checked, so nothing was sent/);
      nothingSent();
    });

    it("on its own it still goes when the names differ only in capitals or outer spaces, or when it has no link", async () => {
      const [row] = db.tables[table];
      const alone = { [field]: undefined };
      Object.assign(row, { customer_id: "p-1", customer: " PARTY ltd " });
      expect((await post(alone)).status).toBe(200);
      Object.assign(row, { customer_id: null, customer: "Party Ltd" });
      expect((await post(alone)).status).toBe(200);
      expect(mailer.calls).toHaveLength(2);
    });

    it.each([
      ["Limited and Ltd", "Party Limited", "Party Ltd"], ["& and and", "Party & Co", "Party and Co"], ["punctuation", "P.A.R.T.Y. (UK)", "P A R T Y UK"],
      ["double spaces", "Party  Tools", "Party Tools"], ["accents", "Part\u00e9 Tools", "Parte Tools"],
    ])("linked by the import with its name as the file had it, %s: goes to the linked record, on its own and with others", async (_what, onRecord, onDocument) => {
      db.tables[records][0].name = onRecord;
      for (const row of db.tables[table]) Object.assign(row, { customer_id: "p-1", customer: onDocument });
      db.tables[table][1].customer = onRecord;
      expect((await post()).status).toBe(200);
      expect((await post({ [field]: undefined })).status).toBe(200);
      expect(mailer.calls.map((call) => call.to)).toEqual([["orders@party.test"], ["orders@party.test"]]);
      // Without the link the address is still looked up by the exact name, so it isn't on file.
      Object.assign(db.tables[table][0], { customer_id: null });
      expect((await post({ [field]: undefined })).status).toBe(403);
      expect(mailer.calls).toHaveLength(2);
    });

    it("two customers whose names match by the import's rule: the link decides, and the other one's address is refused", async () => {
      db.tables[records].push({ id: "p-2", organization_id: ORG, name: "Party (Ltd)", email: "other@party.test" });
      for (const row of db.tables[table]) Object.assign(row, { customer_id: "p-1", customer: "Party Limited" });
      for (const over of [{}, { [field]: undefined }]) {
        expect((await post({ ...over, to: ["other@party.test"] })).status).toBe(403);
        nothingSent();
      }
      expect((await post()).status).toBe(200);
      expect((await post({ [field]: undefined })).status).toBe(200);
    });

    describe("another customer record has exactly the document's name", () => {
      const both = [{}, { [field]: undefined }];
      beforeEach(() => {
        db.tables[records].push({ id: "p-2", organization_id: ORG, name: "PARTY Limited ", email: "other@party.test" });
        for (const row of db.tables[table]) Object.assign(row, { customer_id: "p-1", customer: "Party Limited" });
      });

      it("refused on its own and with others, wherever it is and whoever it would go to", async () => {
        for (const over of both) {
          for (const to of ["orders@party.test", "other@party.test", "me@acme.test"]) {
            expect(await post({ ...over, to: [to] })).toEqual({ status: 409, body: { error: `D-1 is made out to Party Limited but linked to Party Ltd, so nothing was sent. ${CORRECT_THE_CUSTOMER}` } });
          }
        }
        for (const row of db.tables[table].slice(0, 2)) row.customer = "Party Ltd";
        expect((await post()).body.error).toMatch(/^D-3 is made out to Party Limited but linked to Party Ltd/);
        // Two records with the exact name are no better than one.
        db.tables[records].push({ id: "p-3", organization_id: ORG, name: "Party Limited", email: "third@party.test" });
        expect((await post()).status).toBe(409);
        nothingSent();
      });

      it("linked to that record it goes", async () => {
        for (const row of db.tables[table]) row.customer_id = "p-2";
        for (const over of both) expect((await post({ ...over, to: ["other@party.test"] })).status).toBe(200);
      });

      it("one in another company, or whose name only holds this one, changes nothing", async () => {
        db.tables[records][1].organization_id = "o-2";
        db.tables[records].push({ id: "p-3", organization_id: ORG, name: "Party Limited Holdings", email: "third@party.test" });
        for (const over of both) expect((await post(over)).status).toBe(200);
        expect([...new Set(db.patterns)]).toEqual(["%party limited%"]);
      });

      it("records that can't be read refuse it, and aren't read when the names are the same", async () => {
        db.namesFail = true;
        for (const over of both) {
          const answer = await post(over);
          expect(answer.status).toBe(409);
          expect(answer.body.error).toMatch(/couldn't be checked, so nothing was sent/);
        }
        nothingSent();
        db.patterns = [];
        for (const row of db.tables[table]) row.customer = "PARTY ltd ";
        for (const over of both) expect((await post(over)).status).toBe(200);
        expect(db.patterns).toEqual([]);
      });
    });

    it("a name that still differs by the import's rule is refused, on its own and with others", async () => {
      for (const row of db.tables[table]) Object.assign(row, { customer_id: "p-1", customer: "Party" });
      for (const over of [{}, { [field]: undefined }]) expect((await post(over)).body.error).toMatch(/D-1 is made out to Party but linked to Party Ltd/);
      nothingSent();
    });
  }

  if (kind === "delivery_note") {
    it("one made out to another customer that holds its own address goes to that address and to no other", async () => {
      Object.assign(db.tables[table][0], { customer_id: "p-1", customer: "Someone Else", customer_email: "Site@else.test" });
      const alone = { [field]: undefined };
      for (const over of [{ to: ["orders@party.test"] }, { to: ["site@else.test"], cc: ["orders@party.test"] }, { to: ["me@acme.test"] }]) {
        const answer = await post({ ...alone, ...over });
        expect(answer.status, JSON.stringify(over)).toBe(409);
        expect(answer.body.error).toContain("It can only go to its own address, site@else.test.");
      }
      nothingSent();
      expect((await post({ ...alone, to: ["site@else.test"] })).status).toBe(200);
    });

    it("one made out to another customer can't go to the address it holds when the linked record has none now: it may be a copy of that record's old one", async () => {
      Object.assign(db.tables[table][0], { customer_id: "p-1", customer: "Someone Else", customer_email: "old@party.test" });
      for (const email of ["", null]) {
        Object.assign(db.tables[records].find((record) => record.id === "p-1")!, { email });
        const answer = await post({ [field]: undefined, to: ["old@party.test"] });
        expect(answer.status).toBe(409);
        expect(answer.body.error).not.toContain("its own address");
      }
      nothingSent();
    });

    it("one made out to another customer whose address is the linked record's own goes nowhere, on its own or with others", async () => {
      for (const row of db.tables[table]) Object.assign(row, { customer_id: "p-1", customer: "Someone Else", customer_email: " ORDERS@party.test" });
      for (const over of [{}, { [field]: undefined }]) {
        for (const to of ["orders@party.test", "me@acme.test"]) {
          const answer = await post({ ...over, to: [to] });
          expect(answer.status).toBe(409);
          expect(answer.body.error).toMatch(/made out to Someone Else but linked to Party Ltd/);
          expect(answer.body.error).not.toContain("its own address");
        }
      }
      // Nor when the record can't be read, so nobody can tell whose address it is.
      db.tables[records] = [];
      expect((await post({ [field]: undefined })).status).toBe(409);
      nothingSent();
    });

    it("an address held on a note is accepted only when every note holds it", async () => {
      const rows = db.tables[table];
      rows[0].customer_email = "site@party.test";
      expect((await post({ to: ["site@party.test"] })).status).toBe(403);
      nothingSent();
      for (const row of rows) row.customer_email = "Site@party.test";
      expect((await post({ to: ["site@party.test"] })).status).toBe(200);
    });

    it("the cert pack doesn't go with several notes", async () => {
      expect((await post({ include_job_certs: true })).status).toBe(400);
      expect((await post({ extra_attachments: [{ filename: "certificate-of-conformity-D-1.pdf", content_base64: b64("%PDF-1.4") }] })).status).toBe(400);
      nothingSent();
    });
  }
});
