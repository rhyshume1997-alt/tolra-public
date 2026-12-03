// Boundary: source pins for proposal p180 (the Outsourced jobs company switch enforced in SQL): three functions gated, receive_back_job deliberately NOT,
// each gated body is p177's text plus exactly one block, the rollback restores p177's exact bodies, and the release registration. Must not be loosened.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { OUTSOURCED_JOBS_ON_MARKER } from "@/lib/jobs/outsourced-switch";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const p177 = read("supabase/proposals/p177_outsourced_jobs.sql");
const sql = read("supabase/proposals/p180_outsourced_jobs_switch_in_sql.sql");
const back = read("supabase/proposals/p180_outsourced_jobs_switch_in_sql.rollback.sql");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
/** A whole function statement (create, revoke, grant) as one file writes it. */
const block = (text: string, name: string) => {
  const start = text.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const grant = text.indexOf(`GRANT EXECUTE ON FUNCTION public.${name}`, start);
  return text.slice(start, text.indexOf("\n", grant) + 1);
};
const CHECK =
  "  IF NOT coalesce((SELECT 'outsourced-jobs:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN\n" +
  "    RAISE EXCEPTION 'Outsourced jobs is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';\n" +
  "  END IF;\n";
const gated = ["mark_job_outsourced", "send_out_job", "undo_outsource_job"];

describe("p180: the company switch in the database", () => {
  it("uses the exact marker the app uses", () => {
    expect(OUTSOURCED_JOBS_ON_MARKER).toBe("outsourced-jobs:on");
    expect(CHECK).toContain(`'${OUTSOURCED_JOBS_ON_MARKER}'`);
  });
  it.each(gated)("%s is p177's exact text with only the switch check added straight after BEGIN", (name) => {
    const old = block(p177, name);
    const now = block(sql, name);
    expect(now).toBe(old.replace("\nBEGIN\n", "\nBEGIN\n" + CHECK));
    expect(now.match(/switch_off/g)?.length).toBe(1);
    // after the caller guard (declared first), so a person who is not allowed gets the plain refusal
    expect(now.indexOf("outsourcing_caller()")).toBeLessThan(now.indexOf("switch_off"));
    expect(now).toContain("SECURITY DEFINER");
    expect(now).toContain("SET search_path = pg_catalog, public");
    expect(now).toContain(`REVOKE ALL ON FUNCTION public.${name}`);
    expect(now).toContain(`TO authenticated;`);
  });
  it("receive_back_job is deliberately not redefined or gated, so a job that is out can always come back", () => {
    expect(code(sql)).not.toContain("CREATE OR REPLACE FUNCTION public.receive_back_job(");
    expect(code(sql).match(/CREATE OR REPLACE FUNCTION/g)?.length).toBe(3);
    expect(block(p177, "receive_back_job")).not.toContain("switch_off");
    expect(code(sql)).toContain("receive_back_job must stay ungated");
  });
  it("changes nothing but function bodies: no table, policy, trigger, index or drop", () => {
    const c = code(sql);
    expect(c).not.toMatch(/\b(CREATE TABLE|ALTER TABLE|DROP |CREATE POLICY|CREATE TRIGGER|CREATE INDEX)/);
    expect(c).not.toMatch(/outsourcing_caller\(TEXT/);
    expect(c.match(/GRANT EXECUTE ON FUNCTION/g)?.length).toBe(3);
  });
  it("is one guarded transaction: needs p177, self-checks the three gates and the ungated receive", () => {
    expect(code(sql).trim().startsWith("BEGIN;")).toBe(true);
    expect(code(sql).trim().endsWith("COMMIT;")).toBe(true);
    expect(sql).toContain("p180 needs p177");
    expect(sql).toContain("p180 self-check failed");
  });
  it("the rollback restores p177's exact three bodies and refuses without p177", () => {
    for (const name of gated) expect(block(back, name)).toBe(block(p177, name));
    expect(code(back).match(/CREATE OR REPLACE FUNCTION/g)?.length).toBe(3);
    expect(code(back)).not.toContain("receive_back_job(");
    expect(back).toContain("p180 rollback needs p177");
    expect(back).toContain("p180 rollback self-check failed");
  });
  it("is registered in the release plan and the preflight like p176, p177 and p178", () => {
    const plan = read("supabase/release-plan.json");
    const pre = read("supabase/verify/release_preflight.sql");
    for (const f of ["p180_outsourced_jobs_switch_in_sql.sql", "p180_outsourced_jobs_switch_in_sql.rollback.sql"]) {
      expect(plan).toContain(`supabase/proposals/${f}`);
      expect(pre).toContain(`supabase/proposals/${f}`);
    }
  });
});
