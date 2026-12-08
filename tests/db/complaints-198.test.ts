/**
 * Proposal p198 (supabase/proposals/p198_complaints.sql): customer complaints and returns, proved on the disposable stack below PostgREST.
 * Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Everything runs inside ONE transaction that is rolled back: the
 * proposal is applied in it, synthetic companies (slug t-p198-...) and people are made in it, and nothing survives the test. A person's request
 * runs as role authenticated with their claims inside a savepoint, as PostgREST runs it.
 * Proves: the guard refuses without 117 (inside a savepoint that is rolled back); switch off refuses create_complaint (42501 switch_off);
 * with the switch on: office creates a complaint through the RPC linked to its own customer, job, invoice and delivery note, with a quantity
 * and return wanted; the same request id returns the same complaint and a reused one with another description is refused; another
 * company's job or delivery note and a negative quantity are refused; "New complaint from this email" stores the inbox e-mail's id, asked
 * twice gives one complaint, and another company's e-mail is refused; nobody inserts, updates or deletes the table directly; workshop and
 * viewer can't read it or call the functions; update_complaint changes the links, quantity and return wanted; Raise NCR needs a job, makes
 * one quality Problem, links it with who and when, moves the status to investigating, and returns the same id when asked again (new or same
 * request id); closing needs a note and sets when and who; a closed complaint can't change status or links; office can't reopen, admin can;
 * complaint file rows only in their own folder and kept while the complaint is closed; 067's delivery-note file rows still work; the rollback twice and a re-apply.
 * Not proved here: Storage uploads (rehearsal step 2), PostgREST error mapping, hosted grants.
 * Must not change: this file proves; it never edits the proposal or rollback to make itself pass.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import { expect, it } from "vitest";

import { verifyBackendIdentity, withDb } from "../support/fixtures";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
/** A proposal without its own BEGIN / COMMIT, to run inside the test's transaction. */
const body = (file: string) => read(file).replace(/^BEGIN;\r?$/m, "").replace(/^COMMIT;\r?$/m, "");
const PROPOSAL = body("supabase/proposals/p198_complaints.sql");
const ROLLBACK = body("supabase/proposals/p198_complaints.rollback.sql");

type Person = { id: string; email: string; session: string; org: string };
type Outcome<T> = { ok: true; value: T } | { ok: false; code?: string; hint?: string; message: string };

let seq = 0;

async function setSwitch(db: Client, org: string, on: boolean) {
  // Written past the settings guards (this proof is about p198, not about who may change the menu).
  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(`INSERT INTO public.organization_settings (organization_id, hidden_nav) VALUES ($1, $2::text[])
                  ON CONFLICT (organization_id) DO UPDATE SET hidden_nav = EXCLUDED.hidden_nav`, [org, on ? ["complaints:on"] : []]);
  await db.query("SET LOCAL session_replication_role = origin");
}

async function company(db: Client, label: string, on: boolean) {
  const org = randomUUID();
  await db.query("INSERT INTO public.organizations (id, name, slug, status) VALUES ($1, $2, $3, 'active')", [org, `p198 ${label}`, `t-p198-${label}-${org.slice(0, 8)}`]);
  await setSwitch(db, org, on);
  return org;
}

async function person(db: Client, org: string, role: "admin" | "office" | "workshop" | "viewer"): Promise<Person> {
  seq += 1;
  const p = { id: randomUUID(), email: `p198-${role}-${seq}-${org.slice(0, 8)}@example.test`, session: randomUUID(), org };
  await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [p.id, p.email]);
  await db.query("INSERT INTO public.user_profiles (id, email, full_name, role, organization_id, active, must_change_password) VALUES ($1, $2, $3, $4, $5, true, false)",
    [p.id, p.email, `Synthetic ${role}`, role, org]);
  await db.query("INSERT INTO public.organization_members (user_id, organization_id, role, active) VALUES ($1, $2, $3, true)", [p.id, org, role]);
  await db.query("INSERT INTO auth.sessions (id, user_id) VALUES ($1, $2)", [p.session, p.id]);
  await db.query("INSERT INTO security_audit.session_company (session_id, user_id, organization_id) VALUES ($1, $2, $3)", [p.session, p.id, org]);
  return p;
}

/** One request by a person: role authenticated with their claims, inside a savepoint (released on success, rolled back on refusal). */
async function as<T>(db: Client, p: Person, fn: () => Promise<T>, aal: "aal1" | "aal2" = "aal2"): Promise<Outcome<T>> {
  await db.query("SAVEPOINT p198_as");
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal, email: p.email, session_id: p.session }), p.id]);
    await db.query("SET LOCAL ROLE authenticated");
    const value = await fn();
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p198_as");
    return { ok: true, value };
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p198_as");
    await db.query("RESET ROLE");
    const e = err as { code?: string; hint?: string; message?: string };
    return { ok: false, code: e.code, hint: e.hint, message: e.message ?? "" };
  }
}

const rows = async (db: Client, sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as Record<string, unknown>[];

it("p198: complaints through the RPCs, the switch, request ids, close and reopen, Raise NCR, complaint files and the rollback", async () => {
  await verifyBackendIdentity();
  await withDb(async (db) => {
    await db.query("BEGIN");
    try {
      // The guard: without 117 nothing is changed (a savepoint that is rolled back, so 117 comes back).
      await db.query("SAVEPOINT p198_guard");
      await db.query("DROP FUNCTION public.report_job_problem(uuid, text, text, uuid)");
      await expect(db.query(PROPOSAL)).rejects.toThrow(/nothing was changed/);
      await db.query("ROLLBACK TO SAVEPOINT p198_guard");
      expect((await rows(db, "SELECT to_regclass('public.complaints') AS t"))[0].t).toBeNull();

      await db.query(PROPOSAL);
      await db.query(PROPOSAL); // idempotent

      const A = await company(db, "a", true);
      const B = await company(db, "b", true);
      const OFF = await company(db, "off", false);
      const office = await person(db, A, "office");
      const admin = await person(db, A, "admin");
      const workshop = await person(db, A, "workshop");
      const viewer = await person(db, A, "viewer");
      const offOffice = await person(db, OFF, "office");
      const officeB = await person(db, B, "office");
      const adminB = await person(db, B, "admin");

      const one = async (sql: string, params: unknown[]) => (await rows(db, sql, params))[0].id as string;
      const customer = await one("INSERT INTO public.customers (organization_id, name, email) VALUES ($1, 'Acme Test Customer Ltd', 'buyer@acme.example') RETURNING id", [A]);
      const job = await one("INSERT INTO public.jobs (organization_id, job_no, customer) VALUES ($1, 'J-P198-A', 'Acme Test Customer Ltd') RETURNING id", [A]);
      const jobB = await one("INSERT INTO public.jobs (organization_id, job_no, customer) VALUES ($1, 'J-P198-B', 'Other Ltd') RETURNING id", [B]);
      const invoice = await one("INSERT INTO public.invoices (organization_id, invoice_ref, customer, total, amount_paid, credited_amount, refunded_amount, status) VALUES ($1, 'INV-P198', 'Acme Test Customer Ltd', 120, 0, 0, 0, 'issued') RETURNING id", [A]);
      const note = await one("INSERT INTO public.delivery_notes (organization_id, dn_number, customer) VALUES ($1, 'DN-P198', 'Acme Test Customer Ltd') RETURNING id", [A]);
      const noteB = await one("INSERT INTO public.delivery_notes (organization_id, dn_number, customer) VALUES ($1, 'DN-P198-B', 'Other Ltd') RETURNING id", [B]);
      const mailIn = (org: string) => one("INSERT INTO public.inbound_emails (organization_id, graph_message_id, from_address, subject, received_at) VALUES ($1, $2, 'buyer@acme.example', 'Wrong size', now()) RETURNING id", [org, `p198-${randomUUID()}`]);
      const mail = await mailIn(A);
      const mailB = await mailIn(B);

      type Made = { complaint_id: string; repeat: boolean };
      const create = (p: Person, v: Record<string, unknown>) => as(db, p, async () => (await rows(db,
        `SELECT public.create_complaint($1::text, $2::text, $3::text, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8::numeric, $9::boolean, $10::uuid, $11::uuid) AS r`,
        [v.kind ?? "complaint", v.description ?? "Parts 2 mm short", v.customer_email ?? null, v.customer ?? null, v.job ?? null, v.invoice ?? null,
         v.delivery_note ?? null, v.qty ?? null, v.return_wanted ?? null, v.inbound_email ?? null, v.request_id ?? randomUUID()]))[0].r as Made);
      const call = (p: Person, sql: string, params: unknown[]) => as(db, p, async () => (await rows(db, sql, params))[0]?.r);
      const row = async (id: string) => (await rows(db, "SELECT * FROM public.complaints WHERE id = $1", [id]))[0];

      // Switch off: refused before anything is stored.
      expect(await create(offOffice, {})).toMatchObject({ ok: false, code: "42501", hint: "switch_off" });

      // Switch on: office creates a linked complaint; the company and creator come from the session, the e-mail is lower-cased.
      const r1 = randomUUID();
      const made = await create(office, { customer_email: " Buyer@Acme.example ", customer, job, invoice, delivery_note: note, qty: 3, return_wanted: true, request_id: r1 });
      expect(made).toMatchObject({ ok: true, value: { repeat: false } });
      const id = made.ok ? made.value.complaint_id : "";
      expect(await row(id)).toMatchObject({ organization_id: A, status: "open", customer_email: "buyer@acme.example", created_by: office.id,
        customer_id: customer, job_id: job, invoice_id: invoice, delivery_note_id: note, qty_affected: "3.000", return_wanted: true, request_id: r1 });

      // A double click: the same request id is the same complaint; a used request id with another description is refused.
      expect(await create(office, { request_id: r1 })).toEqual({ ok: true, value: { complaint_id: id, repeat: true } });
      expect(await create(office, { request_id: r1, description: "Something else" })).toMatchObject({ ok: false, code: "22023", hint: "request_reused" });
      expect((await rows(db, "SELECT count(*)::int AS n FROM public.complaints WHERE organization_id = $1", [A]))[0].n).toBe(1);

      // Links: another company's job or delivery note, and a negative quantity, are refused.
      expect(await create(office, { job: jobB })).toMatchObject({ ok: false, code: "22023", hint: "bad_job" });
      expect(await create(office, { delivery_note: noteB })).toMatchObject({ ok: false, code: "22023", hint: "bad_delivery_note" });
      expect(await create(office, { qty: -1 })).toMatchObject({ ok: false, code: "22023", hint: "bad_qty" });

      // "New complaint from this email": the inbox e-mail's id is stored; asked again (a new request id) it is the same complaint.
      const fromMail = await create(office, { description: "Wrong size", inbound_email: mail });
      expect(fromMail).toMatchObject({ ok: true, value: { repeat: false } });
      const mailComplaint = fromMail.ok ? fromMail.value.complaint_id : "";
      expect((await row(mailComplaint)).inbound_email_id).toBe(mail);
      expect(await create(office, { description: "Wrong size", inbound_email: mail })).toEqual({ ok: true, value: { complaint_id: mailComplaint, repeat: true } });
      expect(await create(office, { inbound_email: mailB })).toMatchObject({ ok: false, code: "22023", hint: "bad_email" });
      expect((await rows(db, "SELECT count(*)::int AS n FROM public.complaints WHERE inbound_email_id = $1", [mail]))[0].n).toBe(1);

      // No direct writes for anyone; workshop and viewer neither read nor call the functions.
      expect(await as(db, office, () => db.query("INSERT INTO public.complaints (organization_id, description, request_id) VALUES ($1, 'x', $2)", [A, randomUUID()])))
        .toMatchObject({ ok: false, code: "42501" });
      expect(await as(db, office, () => db.query("UPDATE public.complaints SET status = 'resolved' WHERE id = $1", [id]))).toMatchObject({ ok: false, code: "42501" });
      expect(await as(db, office, () => db.query("DELETE FROM public.complaints WHERE id = $1", [id]))).toMatchObject({ ok: false, code: "42501" });
      expect(await as(db, workshop, async () => (await rows(db, "SELECT id FROM public.complaints")).length)).toEqual({ ok: true, value: 0 });
      expect(await as(db, viewer, async () => (await rows(db, "SELECT id FROM public.complaints")).length)).toEqual({ ok: true, value: 0 });
      expect(await create(workshop, {})).toMatchObject({ ok: false, code: "42501" });
      expect(await call(viewer, "SELECT public.raise_complaint_ncr($1, $2) AS r", [id, randomUUID()])).toMatchObject({ ok: false, code: "42501" });

      // Raise NCR: needs a job; makes one quality Problem on it, linked back with who and when, status investigating; asked again, the same id.
      const noJob = await create(office, { description: "No job yet" });
      const noJobId = noJob.ok ? noJob.value.complaint_id : "";
      expect(await call(office, "SELECT public.raise_complaint_ncr($1, $2) AS r", [noJobId, randomUUID()])).toMatchObject({ ok: false, code: "22023", hint: "needs_job" });
      const k1 = randomUUID();
      const first = await call(office, "SELECT public.raise_complaint_ncr($1, $2) AS r", [id, k1]);
      expect(first.ok).toBe(true);
      const problem = first.ok ? (first.value as string) : "";
      expect(await call(office, "SELECT public.raise_complaint_ncr($1, $2) AS r", [id, randomUUID()])).toEqual({ ok: true, value: problem });
      expect(await call(office, "SELECT public.raise_complaint_ncr($1, $2) AS r", [id, k1])).toEqual({ ok: true, value: problem });
      expect(await rows(db, "SELECT job_id, reason, note FROM public.job_problems WHERE job_id = $1", [job]))
        .toEqual([{ job_id: job, reason: "quality", note: "Customer complaint (return wanted): Parts 2 mm short" }]);
      const raised = await row(id);
      expect(raised).toMatchObject({ ncr_problem_id: problem, ncr_raised_by: office.id, status: "investigating" });
      expect(raised.ncr_raised_at).not.toBeNull();

      // Update: the links, quantity and return wanted (the NCR stays).
      expect((await call(office, "SELECT public.update_complaint($1, $2, $3, $4, $5, $6, $7) AS r", [id, customer, job, invoice, null, 5, false])).ok).toBe(true);
      expect(await row(id)).toMatchObject({ delivery_note_id: null, qty_affected: "5.000", return_wanted: false, ncr_problem_id: problem });
      expect(await call(office, "SELECT public.update_complaint($1, $2, $3, $4, $5, $6, $7) AS r", [id, null, null, null, noteB, null, null]))
        .toMatchObject({ ok: false, code: "22023", hint: "bad_delivery_note" });

      // Status: closing isn't a plain status; resolved is.
      expect(await call(office, "SELECT public.set_complaint_status($1, 'closed') AS r", [id])).toMatchObject({ ok: false, code: "22023", hint: "bad_status" });
      expect((await call(office, "SELECT public.set_complaint_status($1, 'resolved') AS r", [id])).ok).toBe(true);

      // Close: needs a note, sets when and who; again it says repeat; then no status or link changes.
      expect(await call(office, "SELECT public.close_complaint($1, 'ok') AS r", [id])).toMatchObject({ ok: false, code: "22023", hint: "bad_note" });
      expect(await call(office, "SELECT public.close_complaint($1, 'Replaced 3 parts, credit note raised') AS r", [id])).toEqual({ ok: true, value: { complaint_id: id, repeat: false } });
      const closed = await row(id);
      expect(closed).toMatchObject({ status: "closed", closed_by: office.id, close_note: "Replaced 3 parts, credit note raised" });
      expect(closed.closed_at).not.toBeNull();
      expect(await call(office, "SELECT public.close_complaint($1, 'Again') AS r", [id])).toEqual({ ok: true, value: { complaint_id: id, repeat: true } });
      expect(await call(office, "SELECT public.set_complaint_status($1, 'open') AS r", [id])).toMatchObject({ ok: false, code: "55000", hint: "wrong_state" });
      expect(await call(office, "SELECT public.update_complaint($1, $2, $3, $4, $5, $6, $7) AS r", [id, customer, job, invoice, null, 1, false]))
        .toMatchObject({ ok: false, code: "55000", hint: "wrong_state" });

      // Reopen: office can't; admin can, back to investigating (an NCR exists) or open (none), with the closing details cleared.
      expect(await call(office, "SELECT public.reopen_complaint($1) AS r", [id])).toMatchObject({ ok: false, code: "42501", hint: "admin_only" });
      expect((await call(admin, "SELECT public.reopen_complaint($1) AS r", [id])).ok).toBe(true);
      expect(await row(id)).toMatchObject({ status: "investigating", closed_at: null, closed_by: null, close_note: null });
      expect((await call(office, "SELECT public.close_complaint($1, 'Customer withdrew it') AS r", [noJobId])).ok).toBe(true);
      expect((await call(admin, "SELECT public.reopen_complaint($1) AS r", [noJobId])).ok).toBe(true);
      expect((await row(noJobId)).status).toBe("open");

      // Another company: its people see none of A's complaints and every function says "not found" for them; their links to A's records are refused.
      expect(await as(db, officeB, async () => (await rows(db, "SELECT id FROM public.complaints")).length)).toEqual({ ok: true, value: 0 });
      expect(await call(officeB, "SELECT public.update_complaint($1, $2, $3, $4, $5, $6, $7) AS r", [id, null, null, null, null, 1, false])).toMatchObject({ ok: false, code: "P0002" });
      expect(await call(officeB, "SELECT public.set_complaint_status($1, 'resolved') AS r", [noJobId])).toMatchObject({ ok: false, code: "P0002" });
      expect(await call(officeB, "SELECT public.close_complaint($1, 'Closed by someone else') AS r", [noJobId])).toMatchObject({ ok: false, code: "P0002" });
      expect(await call(adminB, "SELECT public.reopen_complaint($1) AS r", [noJobId])).toMatchObject({ ok: false, code: "P0002" });
      expect(await call(officeB, "SELECT public.raise_complaint_ncr($1, $2) AS r", [id, randomUUID()])).toMatchObject({ ok: false, code: "P0002" });
      expect(await create(officeB, { customer })).toMatchObject({ ok: false, code: "22023", hint: "bad_customer" });
      expect(await create(officeB, { job })).toMatchObject({ ok: false, code: "22023", hint: "bad_job" });
      expect(await create(officeB, { invoice })).toMatchObject({ ok: false, code: "22023", hint: "bad_invoice" });
      expect(await create(officeB, { delivery_note: note })).toMatchObject({ ok: false, code: "22023", hint: "bad_delivery_note" });
      expect(await create(officeB, { inbound_email: mail })).toMatchObject({ ok: false, code: "22023", hint: "bad_email" });
      // A's request id is only A's: B using it makes B's own complaint (the key is per company) and never returns A's.
      const sameKey = await create(officeB, { request_id: r1 });
      expect(sameKey).toMatchObject({ ok: true, value: { repeat: false } });
      expect(sameKey.ok && sameKey.value.complaint_id).not.toBe(id);
      expect((await row(id)).organization_id).toBe(A);
      // Nothing about A's complaints changed.
      expect(await row(noJobId)).toMatchObject({ status: "open", organization_id: A });

      // A support session (the platform owner inside A) is read-only until elevated: every write is refused; once elevated it is still a
      // platform session, not a member, so the writes work only as far as an admin's would.
      const supportUser = { id: randomUUID(), email: `p198-support-${A.slice(0, 8)}@example.test`, session: randomUUID(), org: A };
      await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [supportUser.id, supportUser.email]);
      await db.query("INSERT INTO public.user_profiles (id, email, full_name, role, organization_id, active, must_change_password) VALUES ($1, $2, 'Support', 'admin', $3, true, false)", [supportUser.id, supportUser.email, A]);
      await db.query(`INSERT INTO public.organization_members (user_id, organization_id, role, active, support, expires_at, support_grant)
                      VALUES ($1, $2, 'admin', true, true, now() + interval '2 hours', gen_random_uuid())`, [supportUser.id, A]);
      await db.query("INSERT INTO security_audit.platform_admins (user_id) VALUES ($1)", [supportUser.id]);
      await db.query("INSERT INTO auth.sessions (id, user_id) VALUES ($1, $2)", [supportUser.session, supportUser.id]);
      await db.query(`INSERT INTO security_audit.session_company (session_id, user_id, organization_id, grant_id, elevated_until)
                      VALUES ($1, $2, $3, (SELECT support_grant FROM public.organization_members WHERE user_id = $2 AND organization_id = $3), NULL)`,
        [supportUser.session, supportUser.id, A]);
      expect(await as(db, supportUser, async () => (await rows(db, "SELECT public.session_read_only() AS ro"))[0].ro)).toEqual({ ok: true, value: true });
      expect(await create(supportUser, {})).toMatchObject({ ok: false, code: "42501", hint: "support_read_only" });
      expect(await call(supportUser, "SELECT public.set_complaint_status($1, 'resolved') AS r", [noJobId])).toMatchObject({ ok: false, code: "42501", hint: "support_read_only" });
      expect(await call(supportUser, "SELECT public.close_complaint($1, 'Support closing it') AS r", [noJobId])).toMatchObject({ ok: false, code: "42501", hint: "support_read_only" });
      expect(await call(supportUser, "SELECT public.reopen_complaint($1) AS r", [noJobId])).toMatchObject({ ok: false, code: "42501", hint: "support_read_only" });
      expect(await call(supportUser, "SELECT public.raise_complaint_ncr($1, $2) AS r", [id, randomUUID()])).toMatchObject({ ok: false, code: "42501", hint: "support_read_only" });
      expect(await row(noJobId)).toMatchObject({ status: "open" });

      // The second step: a company that requires it refuses an admin on a first-step token (aal1) at every function; office is not an admin.
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query("UPDATE public.organizations SET require_admin_mfa = TRUE WHERE id = $1", [A]);
      await db.query("SET LOCAL session_replication_role = origin");
      const aal1 = <T>(p: Person, fn: () => Promise<T>) => as(db, p, fn, "aal1");
      const asAal1 = (p: Person, sql: string, params: unknown[]) => aal1(p, async () => (await rows(db, sql, params))[0]?.r);
      expect(await asAal1(admin, "SELECT public.set_complaint_status($1, 'resolved') AS r", [noJobId])).toMatchObject({ ok: false, code: "42501", hint: "mfa_required" });
      expect(await asAal1(admin, "SELECT public.close_complaint($1, 'Closing without the second step') AS r", [noJobId])).toMatchObject({ ok: false, code: "42501", hint: "mfa_required" });
      expect(await asAal1(admin, "SELECT public.reopen_complaint($1) AS r", [noJobId])).toMatchObject({ ok: false, code: "42501", hint: "mfa_required" });
      expect(await asAal1(admin, "SELECT public.raise_complaint_ncr($1, $2) AS r", [id, randomUUID()])).toMatchObject({ ok: false, code: "42501", hint: "mfa_required" });
      expect(await aal1(admin, async () => (await rows(db, "SELECT public.create_complaint('complaint', 'No second step', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, $1::uuid) AS r", [randomUUID()]))[0].r))
        .toMatchObject({ ok: false, code: "42501", hint: "mfa_required" });
      expect(await row(noJobId)).toMatchObject({ status: "open" });
      // With the second step done the admin works as before, and office is unaffected (the rule is for admins).
      expect(await call(admin, "SELECT public.set_complaint_status($1, 'investigating') AS r", [noJobId])).toMatchObject({ ok: true });
      expect(await asAal1(office, "SELECT public.set_complaint_status($1, 'open') AS r", [noJobId])).toMatchObject({ ok: true });
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query("UPDATE public.organizations SET require_admin_mfa = FALSE WHERE id = $1", [A]);
      await db.query("SET LOCAL session_replication_role = origin");

      // Complaint files: in their own folder only; 067's delivery-note files still work.
      const file = (complaintId: string, folderId: string) => as(db, office, () => db.query(
        "INSERT INTO public.document_attachments (organization_id, complaint_id, file_name, storage_path, mime_type, size_bytes) VALUES ($1, $2, 'photo.jpg', $3, 'image/jpeg', 10)",
        [A, complaintId, `${A}/complaints/${folderId}/1-photo.jpg`]));
      expect((await file(id, id)).ok).toBe(true);
      expect(await file(id, noJobId)).toMatchObject({ ok: false, code: "23514" });
      expect(await as(db, office, async () => (await rows(db, "SELECT id FROM public.document_attachments WHERE complaint_id = $1", [id])).length)).toEqual({ ok: true, value: 1 });
      // Once closed, its files are kept (the delete policy matches no row); after an admin reopens it they can be removed again.
      const removeFiles = () => as(db, office, async () => (await db.query("DELETE FROM public.document_attachments WHERE complaint_id = $1", [id])).rowCount);
      expect((await call(office, "SELECT public.close_complaint($1, 'Settled with a credit note') AS r", [id])).ok).toBe(true);
      expect(await removeFiles()).toEqual({ ok: true, value: 0 });
      // The before-delete trigger is the second line (a delete racing a close passes the policy's snapshot): even past row security, a closed
      // complaint's file row can't be removed, and an open one's can.
      await db.query("SAVEPOINT p198_closed_file");
      await expect(db.query("DELETE FROM public.document_attachments WHERE complaint_id = $1", [id])).rejects.toMatchObject({ code: "55000", hint: "complaint_closed" });
      await db.query("ROLLBACK TO SAVEPOINT p198_closed_file");
      expect((await rows(db, "SELECT count(*)::int AS n FROM public.document_attachments WHERE complaint_id = $1", [id]))[0].n).toBe(1);
      expect((await call(admin, "SELECT public.reopen_complaint($1) AS r", [id])).ok).toBe(true);
      expect(await removeFiles()).toEqual({ ok: true, value: 1 });
      expect((await as(db, office, () => db.query(
        "INSERT INTO public.document_attachments (organization_id, delivery_note_id, file_name, storage_path, mime_type, size_bytes) VALUES ($1, $2, 'cert.pdf', $3, 'application/pdf', 10)",
        [A, note, `${A}/delivery-notes/${note}/1-cert.pdf`]))).ok).toBe(true);

      // Rollback twice, then a re-apply. A closed complaint's file is still there for the rollback's own DELETE to remove (the test never removes it
      // first): the rollback drops the closed-complaint trigger before that DELETE.
      expect((await file(id, id)).ok).toBe(true);
      expect((await call(office, "SELECT public.close_complaint($1, 'Settled before the rollback') AS r", [id])).ok).toBe(true);
      expect((await rows(db, "SELECT count(*)::int AS n FROM public.document_attachments WHERE complaint_id = $1", [id]))[0].n).toBe(1);
      expect((await rows(db, "SELECT status FROM public.complaints WHERE id = $1", [id]))[0].status).toBe("closed");
      await db.query(ROLLBACK);
      expect((await rows(db, "SELECT count(*)::int AS n FROM public.document_attachments WHERE storage_path LIKE '%/complaints/%'"))[0].n).toBe(0);
      await db.query(ROLLBACK);
      expect((await rows(db, "SELECT to_regclass('public.complaints') AS t"))[0].t).toBeNull();
      expect((await rows(db, "SELECT count(*)::int AS n FROM public.document_attachments WHERE delivery_note_id = $1", [note]))[0].n).toBe(1);
      await db.query(PROPOSAL);
      expect((await rows(db, "SELECT to_regclass('public.complaints') AS t"))[0].t).not.toBeNull();
    } finally {
      await db.query("ROLLBACK");
    }
  });
}, 120_000);
