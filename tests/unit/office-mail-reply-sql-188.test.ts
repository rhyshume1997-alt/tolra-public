/**
 * Proposal p188's text (supabase/proposals/p188_office_mail_reply.sql and its rollback): office only for reply and forward, never in a
 * support session, 033's second-step check kept, resolve untouched, and the files registered. The behaviour itself is proved on the
 * database in tests/db/office-mail-reply-188.test.ts. Pure text: no database.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
const sql = read("supabase/proposals/p188_office_mail_reply.sql");
const rollback = read("supabase/proposals/p188_office_mail_reply.rollback.sql");
const original = read("supabase/migrations/031_inbound_mail.sql");

describe("p188 proposal", () => {
  it("is one transaction that refuses without 031 and 033", () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toContain("RAISE EXCEPTION 'p188 needs 031 and 033 applied first; nothing was changed'");
    expect(sql).toMatch(/position\('assert_privileged_aal' IN pg_get_functiondef\('public\.reserve_mail_send/);
  });

  it("refuses without p184's inbox_flow_on, and its self-check wants the switch in reserve_mail_send and not in complete_mail_send", () => {
    expect(sql).toContain("IF to_regprocedure('public.inbox_flow_on(uuid)') IS NULL THEN");
    expect(sql).toContain("RAISE EXCEPTION 'p188 needs p184 (public.inbox_flow_on) applied first; nothing was changed'");
    expect(sql).toContain("IF (position('public.inbox_flow_on(' IN d) > 0) IS DISTINCT FROM (f LIKE 'public.reserve_mail_send%') THEN");
    const note = read("supabase/proposals/p188_office_mail_reply.rehearsal.md");
    expect(note).toContain("**p183 and p184 first**");
    expect(read("supabase/release-plan.json")).toContain("requires 031, 033 and p184 (apply p184 first; p188 does not need p183)");
  });

  it("changes the two functions only, each keeping the second-step check first", () => {
    expect(sql.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(2);
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.reserve_mail_send(");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.complete_mail_send(");
    expect(sql).not.toMatch(/FUNCTION public\.resolve_mail_send\(/);
    expect(sql.match(/\nBEGIN\n {2}PERFORM public\.assert_privileged_aal\(\);\n/g)).toHaveLength(2);
    // The only grant lines are 031's own, restated unchanged; no policy is touched and nothing is dropped.
    const grants = (text: string) => text.split("\n").filter((line) => /^(GRANT|REVOKE) /.test(line) && /(reserve|complete)_mail_send/.test(line));
    expect(grants(sql)).toEqual(grants(original));
    expect(sql.split("\n").filter((line) => /^(GRANT|REVOKE|DROP|CREATE POLICY|ALTER POLICY) /.test(line))).toEqual(grants(original));
  });

  it("lets office in for reply and forward only, never in a support session", () => {
    expect(sql).toContain("OR (p_kind IN ('reply', 'forward') AND public.has_org_role(ARRAY['office'])");
    expect(sql).toContain("OR (v_row.kind IN ('reply', 'forward') AND public.has_org_role(ARRAY['office'])");
    // Never in a support session. Reserving also needs the company's switch inbox-flow:on (p184's inbox_flow_on; Neon/ChatGPT on #769);
    // completing a row the person reserved does not (ChatGPT on #769: a switch turned off mid-send must not strand a sent e-mail).
    expect(sql.match(/AND NOT coalesce\(\(public\.my_session\(\) ->> 'support'\)::BOOLEAN, FALSE\)\n {11}AND public\.inbox_flow_on\(v_org\)\)\) THEN/g)).toHaveLength(1);
    expect(sql).toContain("AND public.inbox_flow_on(v_org))) THEN");
    expect(sql).not.toContain("inbox_flow_on(v_row.organization_id)");
    expect(sql.match(/AND NOT coalesce\(\(public\.my_session\(\) ->> 'support'\)::BOOLEAN, FALSE\)\)\) THEN/g)).toHaveLength(1);
    expect(sql).toContain("-- p188: office records the outcome of its own reply or forward");
    // The admin branch has no switch: "public.has_org_role(ARRAY['admin'])" stands alone before the office OR.
    expect(sql.match(/ {7}public\.has_org_role\(ARRAY\['admin'\]\)\n {7}OR \(/g)).toHaveLength(2);
    expect(sql).not.toMatch(/'send', 'reply', 'forward'\) AND public\.has_org_role\(ARRAY\['office'\]/);
  });

  it("keeps the rest of 031's text: the limit, the key and the lock", () => {
    for (const line of ["PERFORM pg_advisory_xact_lock(hashtextextended('mail-send:' || v_org::TEXT, 0));", "WHERE user_id = v_user AND created_at > now() - INTERVAL '1 hour' AND id IS DISTINCT FROM v_prior.id) >= 20 THEN", "WHERE id = p_id AND organization_id = public.current_user_organization_id() AND user_id = auth.uid() AND status = 'sending'"]) {
      expect(original).toContain(line);
      expect(sql).toContain(line);
    }
  });
});

describe("p188 rollback", () => {
  it("restores 031's admin-only functions with the second-step check, in one transaction", () => {
    expect(rollback.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(rollback.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(rollback).not.toContain("ARRAY['office']");
    expect(rollback.match(/\nBEGIN\n {2}PERFORM public\.assert_privileged_aal\(\);\n/g)).toHaveLength(2);
    expect(rollback).toContain("IF v_org IS NULL OR v_user IS NULL OR NOT public.has_org_role(ARRAY['admin']) THEN");
    expect(rollback).toContain("IF NOT FOUND OR NOT public.has_org_role(ARRAY['admin']) THEN");
  });

  it("its self-check covers both functions: no office, and the second-step check present in each (Neon #769)", () => {
    const check = rollback.slice(rollback.indexOf("DO $check$"));
    expect(check).toContain("pg_get_functiondef('public.complete_mail_send(uuid,text)'::regprocedure)) = 0");
    expect(check.match(/assert_privileged_aal' IN pg_get_functiondef/g)).toHaveLength(2);
  });
});

it("is registered as a proposal, not a release, with its rehearsal record", () => {
  const plan = read("supabase/release-plan.json");
  const preflight = read("supabase/verify/release_preflight.sql");
  for (const file of ["supabase/proposals/p188_office_mail_reply.sql", "supabase/proposals/p188_office_mail_reply.rollback.sql"]) {
    expect(plan).toContain(`"source": "${file}"`);
    expect(preflight).toContain(`('${file}', `);
  }
  expect(read("supabase/proposals/p188_office_mail_reply.rehearsal.md")).toContain("NOT YET REHEARSED");
});
