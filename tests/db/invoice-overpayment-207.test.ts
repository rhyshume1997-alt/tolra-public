/**
 * Proposal p207 (supabase/proposals/p207_invoice_overpayment.sql): a payment above what an invoice owes, the extra kept as customer credit.
 * Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Every test runs inside ONE transaction that is rolled back: the
 * proposal is applied in it, two made-up companies are made in it, and nothing survives.
 * Proves: the extra becomes credit that is applied, refunded and reversed by the functions already there; one request is one payment; a
 * figure that moved while the box was open is refused; who may use it; what it refuses; money owed is not changed; ordinary payments are
 * exactly as they were; rollback and re-apply.
 * Not proved here: two connections really waiting on each other's lock (the function isn't committed on the shared stack). That was run on a
 * throwaway copy: supabase/proposals/p207_invoice_overpayment.rehearsal.md.
 * Must not change: this file proves; it never edits the proposal to make itself pass.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";

import { verifyBackendIdentity, withDb } from "../support/fixtures";

const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");
/** A proposal without its own BEGIN / COMMIT, to run inside the test's transaction. */
const body = (file: string) => read(file).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const PROPOSAL = body("supabase/proposals/p207_invoice_overpayment.sql");
const ROLLBACK = body("supabase/proposals/p207_invoice_overpayment.rollback.sql");
const OVER = "public.record_invoice_overpayment(uuid,numeric,date,text,text,uuid,numeric,numeric)";
const PAY = "public.record_invoice_payment(uuid,numeric,date,text,text,uuid)";
const CUSTOMER = "Example Fabrications Ltd";

type Role = "admin" | "office" | "workshop" | "viewer";
type Person = { id: string; email: string; session: string };
type Company = { org: string; people: Record<Role, Person> };
type Said = { data: Record<string, unknown> | null; code: string | null; message: string };

async function company(db: Client): Promise<Company> {
  const org = randomUUID();
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,'p207 test',$2,'active')", [org, `t-p207-${org.slice(0, 8)}`]);
  const people = {} as Record<Role, Person>;
  for (const role of ["admin", "office", "workshop", "viewer"] as const) {
    const p = { id: randomUUID(), email: `${role}.${org.slice(0, 8)}@example.test`, session: randomUUID() };
    await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [p.id, p.email]);
    await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,$3,$4,$5,true,false)", [p.id, p.email, `Synthetic ${role}`, role, org]);
    await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active) VALUES($1,$2,$3,true)", [p.id, org, role]);
    await db.query("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [p.session, p.id]);
    await db.query("INSERT INTO security_audit.session_company(session_id,user_id,organization_id) VALUES($1,$2,$3)", [p.session, p.id, org]);
    people[role] = p;
  }
  return { org, people };
}

/** One statement as a signed-in person; a refusal is returned, not thrown, and undoes only itself. */
async function as(db: Client, p: Person | "anon", sql: string, params: unknown[] = [], aal = "aal2"): Promise<Said> {
  await db.query("SAVEPOINT p207_try");
  try {
    if (p === "anon") await db.query("SET LOCAL ROLE anon");
    else {
      await db.query("SELECT set_config('request.jwt.claims',$1,true), set_config('request.jwt.claim.sub',$2,true)",
        [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal, email: p.email, session_id: p.session }), p.id]);
      await db.query("SET LOCAL ROLE authenticated");
    }
    const { rows } = await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p207_try");
    return { data: rows[0]?.r ?? null, code: null, message: "" };
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p207_try");
    await db.query("RESET ROLE");
    return { data: null, code: (err as { code?: string }).code ?? "error", message: (err as Error).message };
  }
}

/** Runs `fn` in a transaction that never commits, with p207 applied and one company made. */
const scene = (fn: (db: Client, c: Company) => Promise<void>) => withDb(async (db) => {
  await db.query("BEGIN");
  try {
    await db.query(PROPOSAL);
    await fn(db, await company(db));
  } finally {
    await db.query("ROLLBACK");
  }
});

/** An issued invoice for `net` pounds (plus 20% VAT when asked). */
async function issued(db: Client, c: Company, net = 100, options: { vat?: boolean; customer?: string } = {}): Promise<string> {
  const vat = options.vat ? net * 0.2 : 0;
  const header = { customer: options.customer ?? CUSTOMER, subtotal: net, carriage: 0, vat, total: net + vat, vat_enabled: Boolean(options.vat), carriage_vat: false, status: "draft", amount_paid: 0, due_date: "2026-01-31" };
  const lines = [{ position: 0, description: "Widget", quantity: 10, unit_price: net / 10, vat_pct: options.vat ? 20 : 0, vat_exempt: false }];
  const made = await as(db, c.people.admin, "SELECT to_jsonb(public.create_with_lines('invoices',$1::jsonb,'invoice_line_items','invoice_id',$2::jsonb)) AS r", [JSON.stringify(header), JSON.stringify(lines)]);
  expect(made.message).toBe("");
  const id = made.data as unknown as string;
  expect((await as(db, c.people.admin, "SELECT to_jsonb(public.issue_invoice($1)) AS r", [id])).message).toBe("");
  return id;
}

type Extra = { on?: string | null; method?: string | null; ref?: string | null; id?: string | null; aal?: string };
const TODAY = "(now() AT TIME ZONE 'Europe/London')::date";
const pay = (db: Client, p: Person | "anon", invoice: string, amount: number | string, o: Extra = {}) =>
  as(db, p, `SELECT public.record_invoice_payment($1,$2::numeric,coalesce($3::date,${TODAY}),$4,$5,$6) AS r`, [invoice, amount, o.on ?? null, o.method ?? "BACS", o.ref ?? null, o.id === undefined ? randomUUID() : o.id], o.aal);
const over = (db: Client, p: Person | "anon", invoice: string, amount: number | string | null, credit: number | string | null, seen: number | null, o: Extra = {}) =>
  as(db, p, `SELECT public.record_invoice_overpayment($1,$2::numeric,coalesce($3::date,${TODAY}),$4,$5,$6,$7::numeric,$8::numeric) AS r`, [invoice, amount, o.on ?? null, o.method === undefined ? "BACS" : o.method, o.ref ?? null, o.id === undefined ? randomUUID() : o.id, credit, seen], o.aal);
const reverse = (db: Client, p: Person, payment: unknown) => as(db, p, "SELECT public.reverse_invoice_payment($1,'Not received') AS r", [payment]);
const apply = (db: Client, p: Person, from: string, to: string, amount: number, id = randomUUID()) => as(db, p, "SELECT public.apply_customer_credit($1,$2,$3,$4) AS r", [from, to, amount, id]);
const refund = (db: Client, p: Person, invoice: string, amount: number) => as(db, p, `SELECT public.refund_customer_credit($1,$2,${TODAY},'BACS',null,'Asked for it back',$3) AS r`, [invoice, amount, randomUUID()]);
const creditOf = async (db: Client, p: Person, customer = CUSTOMER) => Number((await as(db, p, "SELECT to_jsonb(coalesce(sum(credit),0)) AS r FROM public.customer_credit($1)", [customer])).data ?? 0);
const owed = async (db: Client, p: Person) => (await as(db, p, `SELECT public.dashboard_money_owed(${TODAY}) AS r`)).data!;

/** The stored figures, after checking they agree with the payments and the credit records under them. */
async function figures(db: Client, id: string) {
  const { rows } = await db.query(`SELECT i.status, i.total::float, i.subtotal::float, i.vat::float, i.amount_paid::float AS paid, i.credited_amount::float AS credited, i.refunded_amount::float AS refunded, to_char(i.paid_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS paid_at,
      (SELECT count(*)::int FROM public.invoice_payments p WHERE p.invoice_id = i.id) AS payments,
      (SELECT coalesce(sum(p.amount),0)::float FROM public.invoice_payments p WHERE p.invoice_id = i.id) AS sum,
      (SELECT coalesce(sum(a.amount),0) FROM public.invoice_credit_allocations a WHERE a.invoice_id = i.id)::float + (SELECT coalesce(sum(l.amount),0) FROM public.customer_credit_ledger l WHERE l.to_invoice_id = i.id)::float AS came_in,
      (SELECT coalesce(sum(l.amount),0) FROM public.customer_credit_ledger l WHERE l.invoice_id = i.id)::float AS went_out
    FROM public.invoices i WHERE i.id = $1`, [id]);
  const { sum, came_in, went_out, ...row } = rows[0];
  expect(row.paid).toBe(sum);
  expect(row.credited).toBe(came_in);
  expect(row.refunded).toBe(went_out);
  return row;
}

beforeAll(async () => { await verifyBackendIdentity(); });

describe("the extra becomes customer credit", () => {
  it("£150 on a £100 invoice: one payment, paid, £50 credit; VAT and total are not touched", () => scene(async (db, c) => {
    const id = await issued(db, c, 1000, { vat: true });
    const said = await over(db, c.people.office, id, 1250, 50, 0, { on: "2026-03-04", method: "cheque", ref: "CHQ 1" });
    expect(said).toMatchObject({ code: null, data: { amount_paid: 1250, balance_due: 0, customer_credit: 50, status: "paid" } });
    expect(await figures(db, id)).toEqual({ status: "paid", total: 1200, subtotal: 1000, vat: 200, paid: 1250, credited: 0, refunded: 0, paid_at: "2026-03-04", payments: 1 });
    expect(await creditOf(db, c.people.office)).toBe(50);
    expect((await db.query("SELECT amount::float, method, reference, source, created_by FROM public.invoice_payments WHERE invoice_id=$1", [id])).rows).toEqual([{ amount: 1250, method: "cheque", reference: "CHQ 1", source: "recorded", created_by: c.people.office.id }]);
  }), 60_000);

  it("after a part payment, to the penny, and after a credit note", () => scene(async (db, c) => {
    const id = await issued(db, c);
    expect((await pay(db, c.people.office, id, 60.1)).code).toBeNull();
    expect((await over(db, c.people.office, id, 40, 0.1, 60.1)).data).toMatchObject({ customer_credit: 0.1, status: "paid" });
    expect(await figures(db, id)).toMatchObject({ paid: 100.1, payments: 2 });

    const noted = await issued(db, c, 100, { customer: "Noted Example Ltd" });
    const line = (await db.query("SELECT id FROM public.invoice_line_items WHERE invoice_id=$1", [noted])).rows[0].id;
    const note = await as(db, c.people.admin, `SELECT to_jsonb(public.create_credit_note($1,'Returned',${TODAY},$2::jsonb)) AS r`, [noted, JSON.stringify([{ invoice_line_id: line, quantity: 3 }])]);
    expect(note.message).toBe("");
    expect((await as(db, c.people.admin, "SELECT to_jsonb(public.issue_credit_note($1)) AS r", [note.data])).message).toBe("");
    expect((await over(db, c.people.office, noted, 100, 30, 0)).data).toMatchObject({ customer_credit: 30 }); // £70 was owed
    expect(await figures(db, noted)).toMatchObject({ status: "paid", paid: 100, credited: 30 });
  }), 60_000);

  it("a paid invoice paid again: all of it is credit, and the settled date stays", () => scene(async (db, c) => {
    const id = await issued(db, c);
    await pay(db, c.people.office, id, 100, { on: "2026-02-03" });
    expect((await over(db, c.people.office, id, 20, 20, 100, { on: "2026-04-05" })).data).toMatchObject({ customer_credit: 20, status: "paid", balance_due: 0 });
    expect(await figures(db, id)).toMatchObject({ paid: 120, paid_at: "2026-02-03", payments: 2 });
    expect((await over(db, c.people.office, id, 5, 5, 120)).data).toMatchObject({ customer_credit: 25 });
  }), 60_000);

  it("money owed and late do not move because of the extra", () => scene(async (db, c) => {
    const id = await issued(db, c);
    await issued(db, c, 300);
    expect(await owed(db, c.people.office)).toMatchObject({ invoices: 2, owed_pence: 40000 });
    await over(db, c.people.office, id, 150, 50, 0);
    const after = await owed(db, c.people.office);
    expect(after).toMatchObject({ invoices: 1, owed_pence: 30000 });
    expect(Number(after.late_1_30) + Number(after.late_31_60) + Number(after.late_60_plus)).toBe(30000);
  }), 60_000);

  it("Activity shows it as a payment with the credit, and hides the money names from people who may not see money", () => scene(async (db, c) => {
    const id = await issued(db, c);
    await over(db, c.people.office, id, 150, 50, 0);
    const { rows } = await db.query("SELECT actor_user_id, metadata, security_audit.redact_money(metadata) AS hidden FROM security_audit.audit_log WHERE entity_id=$1 AND action='RECORD_PAYMENT'", [id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_user_id: c.people.office.id, metadata: { amount: 150, balance_due: 0, credit_amount: 50, customer_credit_total: 50, status: "paid", method: "BACS" } });
    expect(Object.keys(rows[0].hidden)).not.toEqual(expect.arrayContaining(["credit_amount"]));
    expect(Object.keys(rows[0].hidden)).not.toEqual(expect.arrayContaining(["customer_credit_total"]));
    const seen = await as(db, c.people.admin, "SELECT to_jsonb(a) AS r FROM public.record_activity('invoices',$1) a WHERE a.action='RECORD_PAYMENT'", [id]);
    expect(seen.data).toMatchObject({ metadata: { credit_amount: 50 } });
  }), 60_000);
});

describe("using the credit, and putting it right", () => {
  it("office applies it to another invoice; only an admin refunds; never more than there is", () => scene(async (db, c) => {
    const id = await issued(db, c);
    const other = await issued(db, c);
    await over(db, c.people.office, id, 150, 50, 0);
    const request = randomUUID();
    expect((await apply(db, c.people.office, id, other, 30, request)).data).toMatchObject({ from_credit: 20, to_balance_due: 70 });
    expect((await apply(db, c.people.office, id, other, 30, request)).data).toMatchObject({ repeated: true });
    expect((await refund(db, c.people.office, id, 20)).code).toBe("42501");
    expect((await refund(db, c.people.admin, id, 20.01)).code).toBe("22023");
    expect((await refund(db, c.people.admin, id, 20)).data).toMatchObject({ customer_credit: 0 });
    expect(await figures(db, id)).toMatchObject({ status: "paid", paid: 150, refunded: 50 });
    expect(await figures(db, other)).toMatchObject({ credited: 30, paid: 0 });
    expect(await creditOf(db, c.people.office)).toBe(0);
    // Paid again after the credit was used up: only the new money is credit.
    expect((await over(db, c.people.office, id, 10, 10, 150)).data).toMatchObject({ customer_credit: 10 });
    expect(await figures(db, id)).toMatchObject({ paid: 160 });
  }), 60_000);

  it("reversing it before the credit is used puts the invoice back as it was", () => scene(async (db, c) => {
    const id = await issued(db, c);
    await pay(db, c.people.office, id, 40);
    const said = await over(db, c.people.office, id, 90, 30, 40);
    expect((await reverse(db, c.people.office, said.data!.payment_id)).code).toBe("42501");
    expect((await reverse(db, c.people.admin, said.data!.payment_id)).data).toMatchObject({ amount_paid: 40, balance_due: 60, status: "partial" });
    expect(await figures(db, id)).toMatchObject({ status: "partial", paid: 40, paid_at: null });
    expect(await creditOf(db, c.people.office)).toBe(0);
    expect((await pay(db, c.people.office, id, 60)).data).toMatchObject({ status: "paid", balance_due: 0 });
  }), 60_000);

  it("reversing the extra on an invoice paid twice leaves it paid; reversing it after the credit was used says what is really owed", () => scene(async (db, c) => {
    const twice = await issued(db, c);
    await pay(db, c.people.office, twice, 100, { on: "2026-02-03" });
    const again = await over(db, c.people.office, twice, 100, 100, 100);
    expect((await reverse(db, c.people.admin, again.data!.payment_id)).data).toMatchObject({ status: "paid", balance_due: 0 });
    expect(await figures(db, twice)).toMatchObject({ paid: 100, paid_at: "2026-02-03" });

    const id = await issued(db, c);
    const other = await issued(db, c);
    const said = await over(db, c.people.office, id, 150, 50, 0);
    await apply(db, c.people.office, id, other, 50);
    expect((await reverse(db, c.people.admin, said.data!.payment_id)).data).toMatchObject({ amount_paid: 0, balance_due: 150 });
    expect(await owed(db, c.people.office)).toMatchObject({ owed_pence: 15000 + 5000 }); // £150 here and £50 on the other: £200 billed, nothing received
    // The money does come after all: the £150 settles it, and nothing is left over.
    expect((await pay(db, c.people.office, id, 150)).data).toMatchObject({ status: "paid", balance_due: 0 });
    expect(await creditOf(db, c.people.office)).toBe(0);
  }), 60_000);
});

describe("one press is one payment, and figures that moved are refused", () => {
  it("the same request again records nothing more, and says so", () => scene(async (db, c) => {
    const id = await issued(db, c);
    const other = await issued(db, c);
    const request = randomUUID();
    const first = await over(db, c.people.office, id, 150, 50, 0, { id: request });
    expect((await over(db, c.people.office, id, 150, 50, 0, { id: request })).data).toMatchObject({ payment_id: first.data!.payment_id, repeated: true, amount_paid: 150, balance_due: 0, customer_credit: 50 });
    // "Check and save" sends the same id through the ordinary function: it finds the same payment.
    expect((await pay(db, c.people.office, id, 150, { id: request })).data).toMatchObject({ payment_id: first.data!.payment_id, repeated: true });
    expect((await over(db, c.people.office, other, 150, 50, 0, { id: request })).message).toMatch(/used for another invoice/);
    expect(await figures(db, id)).toMatchObject({ paid: 150, payments: 1 });
    expect(await figures(db, other)).toMatchObject({ paid: 0, payments: 0 });
  }), 60_000);

  it("someone else records a payment while the box is open: refused, nothing saved", () => scene(async (db, c) => {
    const id = await issued(db, c);
    await pay(db, c.people.admin, id, 30);
    const late = await over(db, c.people.office, id, 150, 50, 0);
    expect(late.code).toBe("22023");
    expect(late.message).toMatch(/^What INV-\d+ owes has changed \(now £70\.00\): nothing was recorded\./);
    expect(await figures(db, id)).toMatchObject({ status: "partial", paid: 30, payments: 1 });
  }), 60_000);

  it("two people enter the same extra on a paid invoice: the second is refused, though the extra is the same figure", () => scene(async (db, c) => {
    const id = await issued(db, c);
    await pay(db, c.people.office, id, 100);
    expect((await over(db, c.people.office, id, 20, 20, 100)).code).toBeNull();
    const second = await over(db, c.people.admin, id, 20, 20, 100);
    expect(second.message).toMatch(/^INV-\d+ has had a payment recorded or reversed since this box was opened \(£120\.00 received so far\): nothing was recorded\./);
    expect(await figures(db, id)).toMatchObject({ paid: 120, payments: 2 });
  }), 60_000);

  it("can't be used for an ordinary payment, with the wrong extra, or without what was seen", () => scene(async (db, c) => {
    const id = await issued(db, c);
    for (const [amount, credit, seen] of [[100, 0, 0], [50, 0, 0], [50, -50, 0], [150, 49.99, 0], [150, 150, 0], [150, null, 0], [150, 50, null], [150, 50, 10]] as const)
      expect((await over(db, c.people.office, id, amount, credit, seen)).code, `${amount}/${credit}/${seen}`).toBe("22023");
    expect(await figures(db, id)).toMatchObject({ paid: 0, payments: 0, status: "issued" });
  }), 60_000);
});

describe("who and what is refused", () => {
  it("workshop, viewer, signed out, another company, an admin without the second step where it is required, and an office person without Invoices", () => scene(async (db, c) => {
    const id = await issued(db, c);
    const beta = await company(db);
    for (const role of ["workshop", "viewer"] as const) expect((await over(db, c.people[role], id, 150, 50, 0)).code, role).toBe("42501");
    expect((await over(db, "anon", id, 150, 50, 0)).code).toBe("42501");
    for (const role of ["admin", "office"] as const) expect((await over(db, beta.people[role], id, 150, 50, 0)).code, role).toBe("P0002");
    // Another company learns nothing from the refusal.
    expect((await over(db, beta.people.admin, id, 150, 50, 0)).message).toBe("Invoice not found");
    expect(await figures(db, id)).toMatchObject({ paid: 0, payments: 0 });
    // An office person whose Invoices section is switched off.
    await db.query("UPDATE public.organization_members SET hidden_sections='{invoices}' WHERE user_id=$1", [c.people.office.id]);
    expect((await over(db, c.people.office, id, 150, 50, 0)).code).toBe("42501");
    // Where the company requires the second step, an admin who hasn't done it.
    await db.query("SET LOCAL session_replication_role = replica");
    await db.query("UPDATE public.organizations SET require_admin_mfa=true WHERE id=$1", [c.org]);
    await db.query("SET LOCAL session_replication_role = origin");
    expect((await over(db, c.people.admin, id, 150, 50, 0, { aal: "aal1" })).message).toMatch(/authenticator code/);
    expect(await figures(db, id)).toMatchObject({ paid: 0, payments: 0 });
    expect((await over(db, c.people.admin, id, 150, 50, 0)).code).toBeNull();
  }), 60_000);

  it("the same field checks as an ordinary payment, plus sizes that can't be stored", () => scene(async (db, c) => {
    const id = await issued(db, c);
    const o = c.people.office;
    for (const [amount, credit] of [[null, 50], [0, 50], [-5, 50], [150.005, 50.005], ["NaN", "NaN"], ["Infinity", "Infinity"], ["100000000", "99999900"], ["99999999999", "99999999899"]] as const)
      expect((await over(db, o, id, amount, credit, 0)).code, String(amount)).toBe("22023");
    expect((await over(db, o, id, 150, 50, 0, { id: null })).message).toMatch(/request id is required/);
    expect((await over(db, o, id, 150, 50, 0, { on: "2099-01-01" })).message).toMatch(/future/);
    expect((await over(db, o, id, 150, 50, 0, { method: "barter" })).code).toBe("22023");
    expect((await over(db, o, id, 150, 50, 0, { ref: "x".repeat(101) })).code).toBe("22023");
    // What the app asks to find out whether p207 is there: always refused, with nothing written.
    expect((await as(db, o, "SELECT public.record_invoice_overpayment(null,null,null,null,null,null,null,null) AS r")).code).toBe("22023");
    expect(await figures(db, id)).toMatchObject({ paid: 0, payments: 0 });
  }), 60_000);

  it("draft, void, written off, credited, payment to confirm and an old 'marked paid' invoice", () => scene(async (db, c) => {
    const o = c.people.office;
    const draft = (await db.query("INSERT INTO public.invoices(organization_id,customer,subtotal,vat,total,status,amount_paid) VALUES($1,$2,100,0,100,'draft',0) RETURNING id", [c.org, CUSTOMER])).rows[0].id;
    expect((await over(db, o, draft, 150, 50, 0)).message).toMatch(/still a draft/);
    const voided = await issued(db, c);
    expect((await as(db, c.people.admin, "SELECT public.void_invoice($1,'Raised twice') AS r", [voided])).message).toBe("");
    expect((await over(db, o, voided, 150, 50, 0)).message).toMatch(/is void and can't take a payment/);
    const off = await issued(db, c);
    expect((await as(db, c.people.admin, "SELECT to_jsonb(public.write_off_invoice($1,'Ceased trading')) AS r", [off])).message).toBe("");
    expect((await over(db, o, off, 150, 50, 0)).message).toMatch(/is written_off and can't take a payment/);
    // Settled by another invoice's credit: status credited.
    const source = await issued(db, c);
    const target = await issued(db, c, 50);
    await over(db, o, source, 150, 50, 0);
    expect((await apply(db, o, source, target, 50)).data).toMatchObject({ to_status: "credited" });
    expect((await over(db, o, target, 20, 20, 0)).message).toMatch(/is credited and can't take a payment/);
    // Two states only an old import leaves behind, set as the owner.
    const claimed = await issued(db, c);
    await db.query("SELECT set_config('quoteflow.invoice_payment',$1,true)", [claimed]);
    await db.query("UPDATE public.invoices SET payment_unverified=true WHERE id=$1", [claimed]);
    expect((await over(db, o, claimed, 150, 50, 0)).message).toMatch(/imported payments still to be confirmed/);
    const marked = await issued(db, c);
    await db.query("SELECT set_config('quoteflow.invoice_payment',$1,true)", [marked]);
    await db.query("UPDATE public.invoices SET status='paid', paid_at='2025-01-01' WHERE id=$1", [marked]);
    await db.query("SELECT set_config('quoteflow.invoice_payment','',true)");
    expect((await over(db, o, marked, 20, 20, 0)).message).toMatch(/marked paid but what was received was never recorded/);
    for (const id of [draft, voided, off, target, claimed, marked]) expect(await figures(db, id)).toMatchObject({ paid: 0, payments: 0 });
  }), 60_000);
});

describe("everything else is as it was", () => {
  it("record_invoice_payment is the same text and still refuses more than the balance; rollback keeps payments and credit; re-apply works", () => withDb(async (db) => {
    const text = async (fn: string) => (await db.query("SELECT pg_get_functiondef($1::regprocedure) AS d", [fn])).rows[0].d as string;
    await db.query("BEGIN");
    try {
      const before = await text(PAY);
      expect((await db.query("SELECT to_regprocedure($1) AS f", [OVER])).rows[0].f).toBeNull();
      await db.query(PROPOSAL);
      const applied = await text(OVER);
      expect(await text(PAY)).toBe(before);
      const c = await company(db);
      const id = await issued(db, c);
      expect((await pay(db, c.people.office, id, 150)).message).toMatch(/^That is more than the balance due on INV-\d+ \(£100\.00 of £100\.00\): nothing was recorded/);
      await over(db, c.people.office, id, 150, 50, 0);
      expect((await pay(db, c.people.office, id, 1)).message).toMatch(/already paid in full/);

      await db.query(ROLLBACK);
      await db.query(ROLLBACK);
      expect((await db.query("SELECT to_regprocedure($1) AS f", [OVER])).rows[0].f).toBeNull();
      expect(await text(PAY)).toBe(before);
      expect(await creditOf(db, c.people.office)).toBe(50);
      const other = await issued(db, c);
      expect((await apply(db, c.people.office, id, other, 50)).code).toBeNull(); // the credit still works without p207

      await db.query(PROPOSAL);
      await db.query(PROPOSAL);
      expect(await text(OVER)).toBe(applied);
    } finally {
      await db.query("ROLLBACK");
    }
  }), 60_000);

  it("only signed-in people can call it, and it refuses to install without what it needs", () => withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query("SAVEPOINT s");
      await db.query("DROP FUNCTION public.customer_credit(text)");
      await expect(db.query(PROPOSAL)).rejects.toThrow(/p207 needs 032 and 034/);
      await db.query("ROLLBACK TO SAVEPOINT s");
      await db.query(PROPOSAL);
      expect((await db.query("SELECT prosecdef, proconfig::text AS config, has_function_privilege('anon',oid,'EXECUTE') AS anon, has_function_privilege('authenticated',oid,'EXECUTE') AS people FROM pg_proc WHERE oid=$1::regprocedure", [OVER])).rows)
        .toEqual([{ prosecdef: true, config: '{"search_path=pg_catalog, public, security_audit"}', anon: false, people: true }]);
    } finally {
      await db.query("ROLLBACK");
    }
  }), 60_000);
});
