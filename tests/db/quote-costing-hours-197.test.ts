/**
 * Proposal p197 (supabase/proposals/p197_quote_line_costing_hours.sql): costing hours on quote lines, proved on the disposable stack below PostgREST.
 * Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Everything runs inside ONE transaction that is rolled back: the proposal
 * is applied in it, a synthetic company (slug t-p197-...) with an admin is made in it, and nothing survives the test.
 * Proves: a quote is created through create_with_lines (the app's own path) with the hours on its lines and they are stored; the two columns are nullable and refuse a negative or over-10000 time; the grants and security mode of replace_draft_quote and
 * revise_quote are unchanged by the patch; replace_draft_quote keeps the hours it is given, keeps the stored ones when the line has no hours keys (an older open tab)
 * and the same description is at that position, and stores none for a changed description or an explicit null; revise_quote copies them into the new version; prices and totals are the same with and without hours; a second
 * apply changes nothing; the rollback puts both functions back (no setup_hours in their text) and drops the columns; a re-apply works.
 * Not proved here: the missing-anchor refusal (a rehearsal step), the app's switch book-from-costing:on (tests/unit), PostgREST error mapping,
 * hosted grants.
 * Must not change: this file proves; it never edits the proposal or rollback to make itself pass.
 * Status: written 7 Dec 2026 and NOT yet run (the disposable stack was not available when it was written): run it before p197 is applied.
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
const body = (file: string) => read(file).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const PROPOSAL = body("supabase/proposals/p197_quote_line_costing_hours.sql");
const ROLLBACK = body("supabase/proposals/p197_quote_line_costing_hours.rollback.sql");
const REPLACE = "public.replace_draft_quote(uuid,timestamptz,jsonb,jsonb)";
const REVISE = "public.revise_quote(uuid)";

type Person = { id: string; email: string; session: string };

/** A company with one admin who has a session, as costing-save-143's member() makes them. Runs as the connection's own (owner) role. */
async function company(db: Client) {
  const org = randomUUID();
  const p: Person = { id: randomUUID(), email: `admin.${org.slice(0, 8)}@example.test`, session: randomUUID() };
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,$2,$3,'active')", [org, "p197 test", `t-p197-${org.slice(0, 8)}`]);
  await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [p.id, p.email]);
  await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,'Synthetic admin','admin',$3,true,false)", [p.id, p.email, org]);
  await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active) VALUES($1,$2,'admin',true)", [p.id, org]);
  await db.query("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [p.session, p.id]);
  await db.query("INSERT INTO security_audit.session_company(session_id,user_id,organization_id) VALUES($1,$2,$3)", [p.session, p.id, org]);
  return { org, admin: p };
}

/** Runs `fn` as the signed-in admin (role authenticated, claims set, aal2), then goes back to the owner role. */
async function asAdmin<T>(db: Client, p: Person, fn: () => Promise<T>): Promise<T> {
  await db.query("SET LOCAL ROLE authenticated");
  await db.query("SELECT set_config('request.jwt.claims',$1,true), set_config('request.jwt.claim.sub',$2,true)",
    [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
  try { return await fn(); } finally { await db.query("RESET ROLE"); }
}

async function refusal(db: Client, sql: string, params: unknown[] = []) {
  await db.query("SAVEPOINT p197_try");
  try {
    await db.query(sql, params);
    await db.query("RELEASE SAVEPOINT p197_try");
    return null;
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p197_try");
    return (err as { code?: string }).code ?? "error";
  }
}

const defOf = async (db: Client, fn: string) => (await db.query<{ d: string }>("SELECT pg_get_functiondef($1::regprocedure) AS d", [fn])).rows[0].d;
const shape = async (db: Client, fn: string) => (await db.query(
  "SELECT proacl::text AS acl, prosecdef, proconfig::text AS config, pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid = $1::regprocedure", [fn])).rows[0];

it("p197: costing hours on quote lines, kept by replace and revise, and the rollback", async () => {
  await verifyBackendIdentity();
  await withDb(async (db) => {
    await db.query("BEGIN");
    try {
      // Before: grants and security mode of the two functions, their exact text, and no columns.
      const before = { replace: await shape(db, REPLACE), revise: await shape(db, REVISE) };
      const originalText = { replace: await defOf(db, REPLACE), revise: await defOf(db, REVISE) };
      expect((await db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND table_name='quote_line_items' AND column_name IN ('setup_hours','cycle_hours')")).rows[0].n).toBe(0);

      await db.query(PROPOSAL);
      expect((await db.query("SELECT column_name, is_nullable, data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='quote_line_items' AND column_name IN ('setup_hours','cycle_hours') ORDER BY column_name")).rows)
        .toEqual([{ column_name: "cycle_hours", is_nullable: "YES", data_type: "numeric" }, { column_name: "setup_hours", is_nullable: "YES", data_type: "numeric" }]);
      expect(await shape(db, REPLACE)).toEqual(before.replace);
      expect(await shape(db, REVISE)).toEqual(before.revise);
      expect(await defOf(db, REPLACE)).toContain("setup_hours");
      expect(await defOf(db, REVISE)).toContain("setup_hours");

      const { org, admin } = await company(db);
      // The app's own creation path: create_with_lines writes any line column, so the hours go in with the line.
      const header = { customer: "Acme Test Customer Ltd", description: "p197", total_value: 607.2, vat_enabled: false, status: "draft", quote_ref: `QUO-P197-${org.slice(0, 6)}` };
      const created = [{ position: 0, description: "Bush 40mm", quantity: 10, unit_price: 60.72, vat_pct: 0, vat_exempt: true, source: "costing_calculator", setup_hours: 1, cycle_hours: 0.2 }];
      const quote = await asAdmin(db, admin, async () => (await db.query<{ id: string }>("SELECT public.create_with_lines('quotes',$1::jsonb,'quote_line_items','quote_id',$2::jsonb) AS id", [JSON.stringify(header), JSON.stringify(created)])).rows[0].id);
      expect((await db.query("SELECT setup_hours::float AS s, cycle_hours::float AS c FROM public.quote_line_items WHERE quote_id=$1", [quote])).rows).toEqual([{ s: 1, c: 0.2 }]);

      // The times are limited to 0 to 10000 and may be left empty.
      const line = (setup: unknown, cycle: unknown) => ["INSERT INTO public.quote_line_items(organization_id,quote_id,position,description,quantity,unit_price,vat_pct,vat_exempt,source,setup_hours,cycle_hours) VALUES($1,$2,9,'x',1,1,0,true,'manual',$3,$4)", [org, quote, setup, cycle]] as [string, unknown[]];
      expect(await refusal(db, ...line(-1, 0.1))).toBe("23514");
      expect(await refusal(db, ...line(1, 10001))).toBe("23514");
      expect(await refusal(db, ...line(null, null))).toBeNull();
      await db.query("DELETE FROM public.quote_line_items WHERE quote_id=$1 AND position=9", [quote]);

      const lines = (withHours: boolean | "null", description = "Bush 40mm") => JSON.stringify([{ description, quantity: 10, unit_price: 60.72, vat_pct: 0, vat_exempt: true, source: "costing_calculator", ...(withHours === true ? { setup_hours: 1, cycle_hours: 0.2 } : withHours === "null" ? { setup_hours: null, cycle_hours: null } : {}) }]);
      const updatedAt = async () => (await db.query<{ u: string }>("SELECT updated_at::text AS u FROM public.quotes WHERE id=$1", [quote])).rows[0].u;
      const hours = async (q: string) => (await db.query("SELECT setup_hours::float AS s, cycle_hours::float AS c, unit_price::float AS p, quantity::float AS n FROM public.quote_line_items WHERE quote_id=$1 ORDER BY position", [q])).rows;
      const replace = (withHours: boolean | "null", description?: string) => asAdmin(db, admin, async () => (await updatedAt().then((u) =>
        db.query("SELECT public.replace_draft_quote($1,$2::timestamptz,$3::jsonb,$4::jsonb)", [quote, u, JSON.stringify({ total_value: 607.2 }), lines(withHours, description)]))));

      // A draft correction that hands the hours back keeps them. One from an older tab (no hours keys in the line) keeps the stored hours of the
      // same position and description; a changed description at that position, or an explicit null, stores none. Prices are the same throughout.
      await replace(true);
      expect(await hours(quote)).toEqual([{ s: 1, c: 0.2, p: 60.72, n: 10 }]);
      await replace(false);
      expect(await hours(quote)).toEqual([{ s: 1, c: 0.2, p: 60.72, n: 10 }]);
      await replace(false, "Bush 50mm");
      expect(await hours(quote)).toEqual([{ s: null, c: null, p: 60.72, n: 10 }]);
      await replace(true);
      await replace("null");
      expect(await hours(quote)).toEqual([{ s: null, c: null, p: 60.72, n: 10 }]);
      await replace(true);

      // A new version copies the hours; the price and quantity are the same.
      await db.query("UPDATE public.quotes SET status='sent' WHERE id=$1", [quote]);
      const revised = await asAdmin(db, admin, async () => (await db.query("SELECT public.revise_quote($1) AS r", [quote])).rows[0].r as { quote_id: string });
      expect(await hours(revised.quote_id)).toEqual([{ s: 1, c: 0.2, p: 60.72, n: 10 }]);

      // A second apply changes nothing (same text, same shape, hours still kept).
      const textBefore = { replace: await defOf(db, REPLACE), revise: await defOf(db, REVISE) };
      await db.query(PROPOSAL);
      expect({ replace: await defOf(db, REPLACE), revise: await defOf(db, REVISE) }).toEqual(textBefore);
      expect(await shape(db, REPLACE)).toEqual(before.replace);

      // Rollback (twice): both functions are back to their old text and the columns are gone; replace still works.
      await db.query(ROLLBACK);
      await db.query(ROLLBACK);
      expect(await defOf(db, REPLACE)).toBe(originalText.replace);
      expect(await defOf(db, REVISE)).toBe(originalText.revise);
      expect(await shape(db, REPLACE)).toEqual(before.replace);
      expect(await shape(db, REVISE)).toEqual(before.revise);
      expect((await db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND table_name='quote_line_items' AND column_name IN ('setup_hours','cycle_hours')")).rows[0].n).toBe(0);
      await db.query("UPDATE public.quotes SET status='draft' WHERE id=$1", [quote]);
      await replace(false);
      expect((await db.query("SELECT quantity::float AS n, unit_price::float AS p FROM public.quote_line_items WHERE quote_id=$1", [quote])).rows).toEqual([{ n: 10, p: 60.72 }]);

      // A re-apply after the rollback works.
      await db.query(PROPOSAL);
      expect(await defOf(db, REPLACE)).toContain("setup_hours");
    } finally {
      await db.query("ROLLBACK");
    }
  });
}, 120_000);
