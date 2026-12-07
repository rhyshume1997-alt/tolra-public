/**
 * Proposal p188 (supabase/proposals/p188_office_mail_reply.sql): office may reserve and record a reply or forward of a stored e-mail,
 * proved on the disposable stack below PostgREST. Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Everything runs
 * inside ONE transaction that is rolled back: the proposal is applied in it, synthetic companies (slug t-p188-...) are made in it, nothing
 * survives.
 * Proves: p188 refuses without p184's inbox_flow_on; apply twice; office reserves and completes a reply and a forward while its company's
 * switch inbox-flow:on is on; office is refused a new e-mail ('send'), someone else's reservation and resolve_mail_send; workshop is
 * refused; admin keeps all three kinds; another company's office gets nothing of A's; with the switch off office is refused reserving a
 * reply or a forward, but can still complete one it reserved while it was on (never stranded as 'sending'), and the admin is not refused; the rollback twice (office refused again, admin
 * unaffected) and a re-apply.
 * p184 (inbox_flow_on) is not on main yet: INBOX_FLOW_ON below is its function text as on feat/inbox-threading-p184; read the file instead
 * once p184 lands.
 * Not proved here: Microsoft (the routes are unit-tested in tests/unit/m365-routes.test.ts); the support-session condition for office (the
 * synthetic support member is always an admin; the condition's text is pinned in tests/unit/office-mail-reply-sql-188.test.ts).
 * Must not change: this file proves; it never edits the proposal or rollback to make itself pass.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import { expect, it } from "vitest";

import { verifyBackendIdentity, withDb } from "../support/fixtures";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
/** A proposal without its own BEGIN / COMMIT, to run inside the test's transaction. */
const body = (file: string) => read(file).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const PROPOSAL = body("supabase/proposals/p188_office_mail_reply.sql");
const ROLLBACK = body("supabase/proposals/p188_office_mail_reply.rollback.sql");

// p184's function (supabase/proposals/p184_inbox_threading.sql, section 3), the prerequisite p188 checks for.
const INBOX_FLOW_ON = `
CREATE OR REPLACE FUNCTION public.inbox_flow_on(p_org UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce((SELECT 'inbox-flow:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = p_org), FALSE)
$$;
REVOKE ALL ON FUNCTION public.inbox_flow_on(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbox_flow_on(UUID) TO service_role;`;

/** Sets the company's inbox-flow:on switch, as the owner (no person's claims: the guard_nav trigger only checks a signed-in person). */
async function setSwitch(db: Client, org: string, on: boolean) {
  await db.query("SELECT set_config('request.jwt.claims','',true), set_config('request.jwt.claim.sub','',true)");
  await db.query(
    "INSERT INTO public.organization_settings(organization_id, hidden_nav) VALUES($1, $2::TEXT[]) ON CONFLICT (organization_id) DO UPDATE SET hidden_nav = EXCLUDED.hidden_nav",
    [org, on ? ["inbox-flow:on"] : []],
  );
}

type Person = { id: string; email: string; session: string };

async function company(db: Client, label: string) {
  const org = randomUUID();
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,$2,$3,'active')", [org, `p188 ${label}`, `t-p188-${label}-${org.slice(0, 8)}`]);
  return org;
}

async function member(db: Client, org: string, role: string): Promise<Person> {
  const p = { id: randomUUID(), email: `${role}-${randomUUID().slice(0, 8)}@example.test`, session: randomUUID() };
  await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [p.id, p.email]);
  await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,'Synthetic',$3,$4,true,false)", [p.id, p.email, role, org]);
  await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active) VALUES($1,$2,$3,true)", [p.id, org, role]);
  await db.query("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [p.session, p.id]);
  await db.query("INSERT INTO security_audit.session_company(session_id,user_id,organization_id,grant_id) VALUES($1,$2,$3,NULL)", [p.session, p.id, org]);
  return p;
}

/** Runs `sql` as the person (role authenticated with their claims), inside a savepoint: rows, or the SQLSTATE. */
async function as(db: Client, p: Person, sql: string, params: unknown[] = []): Promise<{ rows: Record<string, unknown>[] } | { code: string }> {
  await db.query("SAVEPOINT p188_as");
  try {
    await db.query("SELECT set_config('request.jwt.claims',$1,true), set_config('request.jwt.claim.sub',$2,true)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
    await db.query("SET LOCAL ROLE authenticated");
    const { rows } = await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p188_as");
    return { rows };
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p188_as");
    await db.query("RESET ROLE");
    return { code: (err as { code?: string }).code ?? "error" };
  }
}

const RESERVE = "SELECT public.reserve_mail_send($1, $2, ARRAY['buyer@acme.example'], 'Re: RFQ', 'Synthetic.', NULL) AS r";
const COMPLETE = "SELECT public.complete_mail_send($1, 'accepted')";
const key = () => randomBytes(32).toString("hex");
const sendId = (result: { rows: Record<string, unknown>[] } | { code: string }) => {
  if (!("rows" in result)) throw new Error(`refused: ${result.code}`);
  return (result.rows[0].r as { send_id: string }).send_id;
};

it("p188: office replies and forwards; new e-mails, resolving and other people's sends stay refused; rollback", async () => {
  await verifyBackendIdentity();
  await withDb(async (db) => {
    await db.query("BEGIN");
    try {
      const A = await company(db, "a");
      const B = await company(db, "b");
      const adminA = await member(db, A, "admin");
      const officeA = await member(db, A, "office");
      const workshopA = await member(db, A, "workshop");
      const officeB = await member(db, B, "office");
      const C = await company(db, "c");
      const adminC = await member(db, C, "admin");
      const officeC = await member(db, C, "office");
      await setSwitch(db, A, true);
      await setSwitch(db, B, true);
      await setSwitch(db, C, false);

      // Without p184's inbox_flow_on, p188 refuses and changes nothing.
      await db.query("DROP FUNCTION IF EXISTS public.inbox_flow_on(UUID)");
      await db.query("SAVEPOINT p188_needs");
      await expect(db.query(PROPOSAL)).rejects.toThrow(/p188 needs p184 \(public\.inbox_flow_on\) applied first/);
      await db.query("ROLLBACK TO SAVEPOINT p188_needs");
      await db.query(INBOX_FLOW_ON);

      // Before p188: office is refused even a reply (031 is admin only).
      expect(await as(db, officeA, RESERVE, ["reply", key()])).toEqual({ code: "42501" });

      await db.query(PROPOSAL);
      await db.query(PROPOSAL); // idempotent

      // Office: a reply and a forward, reserved and recorded as accepted.
      for (const kind of ["reply", "forward"]) {
        const id = sendId(await as(db, officeA, RESERVE, [kind, key()]));
        expect(await as(db, officeA, COMPLETE, [id])).toMatchObject({ rows: [{}] });
        const { rows } = await db.query("SELECT l.status, l.kind, l.organization_id, h.status AS history FROM security_audit.mail_send_ledger l JOIN public.email_history h ON h.id = l.history_id WHERE l.id = $1", [id]);
        expect(rows[0]).toEqual({ status: "accepted", kind, organization_id: A, history: "sent_via_system" });
      }
      // ... but never a new e-mail.
      expect(await as(db, officeA, RESERVE, ["send", key()])).toEqual({ code: "42501" });
      // Workshop: nothing.
      for (const kind of ["reply", "forward", "send"]) expect(await as(db, workshopA, RESERVE, [kind, key()])).toEqual({ code: "42501" });

      // Office can't record the outcome of the admin's reservation, and can't settle an unknown send.
      const adminSend = sendId(await as(db, adminA, RESERVE, ["reply", key()]));
      expect(await as(db, officeA, COMPLETE, [adminSend])).toEqual({ code: "42501" });
      expect(await as(db, officeB, COMPLETE, [adminSend])).toEqual({ code: "42501" });
      expect(await as(db, officeA, "SELECT public.resolve_mail_send($1, 'sent')", [adminSend])).toEqual({ code: "42501" });
      // Admin: all three kinds, as before.
      for (const kind of ["send", "reply", "forward"]) expect("rows" in (await as(db, adminA, RESERVE, [kind, key()]))).toBe(true);

      // B's office reserves in B only: the row is B's.
      const bSend = sendId(await as(db, officeB, RESERVE, ["reply", key()]));
      expect((await db.query("SELECT organization_id FROM security_audit.mail_send_ledger WHERE id = $1", [bSend])).rows[0].organization_id).toBe(B);

      // The switch off (company C): office gets no reply or forward; the admin is unaffected.
      for (const kind of ["reply", "forward"]) expect(await as(db, officeC, RESERVE, [kind, key()])).toEqual({ code: "42501" });
      expect("rows" in (await as(db, adminC, RESERVE, ["reply", key()]))).toBe(true);
      // Switched off after office reserved: the person who reserved it can still complete it (it must not be stranded as 'sending'), but
      // reserving anything new is refused, and someone else's row is still not theirs to complete.
      const beforeOff = sendId(await as(db, officeA, RESERVE, ["reply", key()]));
      await setSwitch(db, A, false);
      expect(await as(db, officeA, COMPLETE, [beforeOff])).not.toHaveProperty("code");
      expect((await db.query("SELECT status FROM security_audit.mail_send_ledger WHERE id = $1", [beforeOff])).rows[0].status).toBe("accepted");
      expect(await as(db, officeA, RESERVE, ["forward", key()])).toEqual({ code: "42501" });
      expect("rows" in (await as(db, adminA, RESERVE, ["reply", key()]))).toBe(true);
      await setSwitch(db, A, true);

      // Rollback twice: office refused again, admin unaffected; re-apply works.
      await db.query(ROLLBACK);
      await db.query(ROLLBACK);
      expect(await as(db, officeA, RESERVE, ["reply", key()])).toEqual({ code: "42501" });
      expect("rows" in (await as(db, adminA, RESERVE, ["reply", key()]))).toBe(true);
      const def = (await db.query("SELECT pg_get_functiondef('public.reserve_mail_send(text,text,text[],text,text,uuid)'::regprocedure) AS d")).rows[0].d as string;
      expect(def).toContain("PERFORM public.assert_privileged_aal()");
      await db.query(PROPOSAL);
      expect("rows" in (await as(db, officeA, RESERVE, ["forward", key()]))).toBe(true);
    } finally {
      await db.query("ROLLBACK");
    }
  });
});
