/**
 * Proposal p198 (supabase/proposals/p198_complaints.sql): customer complaints and returns, proved on the disposable stack below PostgREST.
 * Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Everything runs inside ONE transaction that is rolled back: the
 * proposal is applied in it, synthetic companies (slug t-p198-...) and people are made in it, and nothing survives the test. A person's request
 * runs as role authenticated with their claims inside a savepoint, as PostgREST runs it.
 * Proves: the guard refuses without 117 (inside a savepoint that is rolled back); switch off refuses an office user's insert (42501 switch_off);
 * with the switch on: office adds a complaint linked to its own customer, job and invoice; another company's job is refused; workshop and viewer
 * can't read or add; nobody deletes; the company and source e-mail can't change; one e-mail makes one complaint; Raise NCR needs a job, makes one
 * quality Problem, links it, moves the status to investigating, and returns the same id when asked again; complaint file rows only in their own
 * folder; 067's delivery-note file rows still work; the rollback twice and a re-apply.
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
async function as<T>(db: Client, p: Person, fn: () => Promise<T>): Promise<Outcome<T>> {
  await db.query("SAVEPOINT p198_as");
  try {
    await db.query("SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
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

it("p198: complaints, the switch, Raise NCR, complaint files and the rollback", async () => {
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
      const workshop = await person(db, A, "workshop");
      const viewer = await person(db, A, "viewer");
      const offOffice = await person(db, OFF, "office");

      const customer = (await rows(db, "INSERT INTO public.customers (organization_id, name, email) VALUES ($1, 'Acme Test Customer Ltd', 'buyer@acme.example') RETURNING id", [A]))[0].id as string;
      const job = (await rows(db, "INSERT INTO public.jobs (organization_id, job_no, customer) VALUES ($1, 'J-P198-A', 'Acme Test Customer Ltd') RETURNING id", [A]))[0].id as string;
      const jobB = (await rows(db, "INSERT INTO public.jobs (organization_id, job_no, customer) VALUES ($1, 'J-P198-B', 'Other Ltd') RETURNING id", [B]))[0].id as string;
      const invoice = (await rows(db, "INSERT INTO public.invoices (organization_id, invoice_ref, customer, total, amount_paid, credited_amount, refunded_amount, status) VALUES ($1, 'INV-P198', 'Acme Test Customer Ltd', 120, 0, 0, 0, 'issued') RETURNING id", [A]))[0].id as string;
      const mail = (await rows(db, "INSERT INTO public.inbound_emails (organization_id, graph_message_id, from_address, subject, received_at) VALUES ($1, $2, 'buyer@acme.example', 'Wrong size', now()) RETURNING id", [A, `p198-${randomUUID()}`]))[0].id as string;

      const add = (p: Person, values: Record<string, unknown>) => as(db, p, async () => (await rows(db,
        `INSERT INTO public.complaints (kind, description, customer_email, customer_id, job_id, invoice_id, source_email_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, organization_id, status, customer_email, created_by`,
        [values.kind ?? "complaint", values.description ?? "Parts 2 mm short", values.customer_email ?? null, values.customer_id ?? null,
         values.job_id ?? null, values.invoice_id ?? null, values.source_email_id ?? null]))[0]);

      // Switch off: refused before anything is stored.
      expect(await add(offOffice, {})).toMatchObject({ ok: false, code: "42501", hint: "switch_off" });

      // Switch on: office adds a linked complaint; the company and creator come from the session, the e-mail is lower-cased.
      const made = await add(office, { customer_email: " Buyer@Acme.example ", customer_id: customer, job_id: job, invoice_id: invoice, source_email_id: mail });
      expect(made.ok).toBe(true);
      const complaint = made.ok ? made.value : {};
      expect(complaint).toMatchObject({ organization_id: A, status: "open", customer_email: "buyer@acme.example", created_by: office.id });
      const id = complaint.id as string;

      // Another company's job is refused; one inbox e-mail makes one complaint.
      expect(await add(office, { job_id: jobB })).toMatchObject({ ok: false, code: "23514" });
      expect(await add(office, { source_email_id: mail })).toMatchObject({ ok: false, code: "23505" });

      // Workshop and viewer neither read nor add; nobody deletes; the company and source e-mail never change.
      expect(await as(db, workshop, async () => (await rows(db, "SELECT id FROM public.complaints")).length)).toEqual({ ok: true, value: 0 });
      expect(await as(db, viewer, async () => (await rows(db, "SELECT id FROM public.complaints")).length)).toEqual({ ok: true, value: 0 });
      expect(await add(workshop, {})).toMatchObject({ ok: false, code: "42501" });
      expect(await as(db, office, () => db.query("DELETE FROM public.complaints WHERE id = $1", [id]))).toMatchObject({ ok: false, code: "42501" });
      expect(await as(db, office, () => db.query("UPDATE public.complaints SET source_email_id = NULL WHERE id = $1", [id]))).toMatchObject({ ok: false, code: "42501" });

      // Raise NCR: needs a job; makes one quality Problem on it, linked back, status investigating; asked again, the same id.
      const noJob = await add(office, { description: "No job yet" });
      const noJobId = noJob.ok ? (noJob.value.id as string) : "";
      expect(await as(db, office, () => db.query("SELECT public.raise_complaint_ncr($1, $2)", [noJobId, randomUUID()]))).toMatchObject({ ok: false, code: "22023" });
      const raise = (key: string) => as(db, office, async () => (await rows(db, "SELECT public.raise_complaint_ncr($1, $2) AS p", [id, key]))[0].p as string);
      const first = await raise(randomUUID());
      expect(first.ok).toBe(true);
      const problem = first.ok ? first.value : "";
      expect(await raise(randomUUID())).toEqual({ ok: true, value: problem });
      expect((await rows(db, "SELECT job_id, reason, note FROM public.job_problems WHERE id = $1", [problem]))[0])
        .toEqual({ job_id: job, reason: "quality", note: "Customer complaint: Parts 2 mm short" });
      expect((await rows(db, "SELECT ncr_problem_id, status FROM public.complaints WHERE id = $1", [id]))[0]).toEqual({ ncr_problem_id: problem, status: "investigating" });
      expect(await as(db, office, () => db.query("UPDATE public.complaints SET ncr_problem_id = NULL WHERE id = $1", [id]))).toMatchObject({ ok: false, code: "42501" });

      // Closing stamps closed_at; reopening clears it.
      await as(db, office, () => db.query("UPDATE public.complaints SET status = 'closed' WHERE id = $1", [id]));
      expect((await rows(db, "SELECT closed_at IS NOT NULL AS c FROM public.complaints WHERE id = $1", [id]))[0].c).toBe(true);
      await as(db, office, () => db.query("UPDATE public.complaints SET status = 'open' WHERE id = $1", [id]));
      expect((await rows(db, "SELECT closed_at IS NOT NULL AS c FROM public.complaints WHERE id = $1", [id]))[0].c).toBe(false);

      // Complaint files: in their own folder only; 067's delivery-note files still work.
      const file = (complaintId: string, folderId: string) => as(db, office, () => db.query(
        "INSERT INTO public.document_attachments (organization_id, complaint_id, file_name, storage_path, mime_type, size_bytes) VALUES ($1, $2, 'photo.jpg', $3, 'image/jpeg', 10)",
        [A, complaintId, `${A}/complaints/${folderId}/1-photo.jpg`]));
      expect((await file(id, id)).ok).toBe(true);
      expect(await file(id, noJobId)).toMatchObject({ ok: false, code: "23514" });
      expect(await as(db, office, async () => (await rows(db, "SELECT id FROM public.document_attachments WHERE complaint_id = $1", [id])).length)).toEqual({ ok: true, value: 1 });
      const note = (await rows(db, "INSERT INTO public.delivery_notes (organization_id, dn_number, customer) VALUES ($1, 'DN-P198', 'Acme Test Customer Ltd') RETURNING id", [A]))[0].id as string;
      expect((await as(db, office, () => db.query(
        "INSERT INTO public.document_attachments (organization_id, delivery_note_id, file_name, storage_path, mime_type, size_bytes) VALUES ($1, $2, 'cert.pdf', $3, 'application/pdf', 10)",
        [A, note, `${A}/delivery-notes/${note}/1-cert.pdf`]))).ok).toBe(true);

      // Rollback twice, then a re-apply.
      await db.query(ROLLBACK);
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
