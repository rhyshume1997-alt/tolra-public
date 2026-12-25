// Boundary: source pins for proposal p177 (outsourced jobs): guards, role rules, forward-only record, the one widened check, rollback refusals, the
// release registration, that finish / delivery note / invoice code is untouched, and that the page and client never write a table. Must not be loosened.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { finishCheck, finishPatch } from "@/lib/job-actions";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const sql = read("supabase/proposals/p177_outsourced_jobs.sql");
const back = read("supabase/proposals/p177_outsourced_jobs.rollback.sql");
/** The statements of a file without its comment lines (so a pin cannot be satisfied by a comment). */
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const body = code(sql);
const fn = (name: string) => {
  const start = body.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return body.slice(start, body.indexOf("$$;", body.indexOf("AS $$", start)) + 3);
};

describe("the table", () => {
  it("one row per job, state check, state fits its facts, plain-uuid actors, restrict on job and supplier", () => {
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.job_outsourcing");
    expect(body).toContain("CONSTRAINT job_outsourcing_one_per_job UNIQUE (job_id)");
    expect(body).toContain("CHECK (state IN ('to_be_sent', 'in_progress', 'complete'))");
    expect(body).toContain("job_id           UUID NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT");
    expect(body).toContain("supplier_id      UUID REFERENCES public.suppliers(id) ON DELETE RESTRICT");
    expect(body).toMatch(/marked_by\s+UUID NOT NULL,/);
    expect(body).not.toMatch(/(marked_by|sent_out_by|back_in_by)\s+UUID[^,\n]*REFERENCES/);
    expect(body).toContain("CONSTRAINT job_outsourcing_state_fits CHECK");
  });
  it("jobs itself is not altered: no ALTER of jobs, invoices, delivery notes, suppliers or purchase orders", () => {
    expect(body).not.toMatch(/ALTER TABLE public\.(jobs|invoices|delivery_notes|suppliers|purchase_orders|machine_bookings|machine_runs|job_machines|job_inspections)\b/);
    expect(body.match(/ALTER TABLE/g)?.length).toBe(3); // row security on the new table, and the one check on job_flow_events (its drop and its add, in one block)
    expect(body.match(/ALTER TABLE public\.job_flow_events (DROP CONSTRAINT %I|ADD CONSTRAINT job_flow_events_kind_check)/g)?.length).toBe(2);
    expect(body).toContain("ALTER TABLE public.job_outsourcing ENABLE ROW LEVEL SECURITY");
    expect(body).not.toMatch(/(UPDATE|INSERT INTO|DELETE FROM)\s+public\.(jobs|invoices|invoice_line_items|delivery_notes|delivery_note_items|job_inspections|suppliers|purchase_orders|machine_bookings)\b/);
  });
  it("row security: reads exactly as wide as jobs (four roles, own company, select wrapped); no write grant or policy", () => {
    expect(body).toContain("REVOKE ALL ON public.job_outsourcing FROM PUBLIC, anon, authenticated");
    expect(body).toContain("GRANT SELECT ON public.job_outsourcing TO authenticated");
    expect(body).toMatch(/CREATE POLICY "job_outsourcing rbac select" ON public\.job_outsourcing FOR SELECT TO authenticated\s+USING \(organization_id = \(SELECT public\.current_user_organization_id\(\)\) AND \(SELECT public\.has_org_role\(ARRAY\['admin', 'office', 'workshop', 'viewer'\]\)\)\)/);
    expect(body).not.toMatch(/CREATE POLICY[^;]*FOR (INSERT|UPDATE|DELETE|ALL)/);
    expect(body).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|TRUNCATE|ALL)/);
    expect(read("supabase/migrations/131_rls_select_wrap.sql")).toContain("ALTER POLICY \"jobs rbac select\" ON public.jobs\n  USING (((organization_id = (SELECT current_user_organization_id())) AND (SELECT has_org_role('{admin,office,workshop,viewer}'::text[]))));");
  });
  it("same-company triggers, support read-only and admin second step on the table; the row-copy audit trigger is deliberately absent", () => {
    for (const t of ["zz_same_org_job_id", "zz_same_org_supplier_id", "support_read_only", "admin_mfa", "job_outsourcing_guard"]) expect(body).toContain(`CREATE TRIGGER ${t}`);
    expect(body).not.toContain("log_row_change");
  });
  it("forward-only guard: only to_be_sent -> in_progress -> complete, nothing recorded is edited, browser sessions never delete", () => {
    const guard = fn("job_outsourcing_guard");
    expect(guard).toContain("OLD.state = 'to_be_sent' AND NEW.state = 'in_progress'");
    expect(guard).toContain("OLD.state = 'in_progress' AND NEW.state = 'complete'");
    expect(guard).toContain("NEW.job_id = OLD.job_id");
    expect(guard).toContain("NEW.supplier_name = OLD.supplier_name");
    expect(guard).toContain("IN ('anon', 'authenticated')");
    expect(guard).toContain("HINT = 'append_only'");
  });
});

describe("the functions", () => {
  const writers = ["mark_job_outsourced", "send_out_job", "receive_back_job", "undo_outsource_job"];
  it("every function is SECURITY DEFINER with search_path pg_catalog, public; the browser gets the four and nothing else", () => {
    expect(body.match(/SECURITY DEFINER/g)?.length).toBe(7);
    expect(body.match(/SET search_path = pg_catalog, public/g)?.length).toBe(7);
    for (const f of writers) {
      expect(body).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${f}\\([^)]*\\) FROM PUBLIC, anon;`));
      expect(body).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([^)]*\\) TO authenticated;`));
    }
    expect(body).toContain("REVOKE ALL ON FUNCTION public.outsourcing_caller(TEXT[]) FROM PUBLIC, anon, authenticated");
    expect(body).toContain("REVOKE ALL ON FUNCTION public.outsourcing_actor_name(UUID) FROM PUBLIC, anon, authenticated");
    expect(body).toContain("REVOKE ALL ON FUNCTION public.job_outsourcing_guard() FROM PUBLIC, anon, authenticated");
    expect(body.match(/GRANT EXECUTE ON FUNCTION/g)?.length).toBe(4);
  });
  it("the caller guard starts with the second step, needs a session company, admin or office by default (the roles come in as a parameter), not support, not read-only", () => {
    const caller = fn("outsourcing_caller");
    expect(caller.indexOf("PERFORM public.assert_privileged_aal();")).toBeGreaterThan(-1);
    expect(caller.indexOf("assert_privileged_aal")).toBeLessThan(caller.indexOf("my_session"));
    expect(caller).toContain("v_org     UUID := public.current_user_organization_id()");
    expect(caller).toContain("p_roles TEXT[] DEFAULT ARRAY['admin', 'office']");
    expect(caller).toContain("public.has_org_role(p_roles)");
    expect(caller).not.toMatch(/'workshop'|'viewer'/);
    expect(caller).toContain("(v_session ->> 'support')");
    expect(caller).toContain("(v_session ->> 'read_only')");
    expect(caller).toContain("auth.uid() IS NULL");
    expect(caller).toContain("ERRCODE = '42501'");
  });
  it.each(writers)("%s takes the company and the person from the session, through the guard, and never from the caller", (name) => {
    const f = fn(name);
    expect(f).toMatch(/v_org\s+UUID := public\.outsourcing_caller\((ARRAY\['admin', 'office', 'workshop'\])?\);/);
    expect(f).toMatch(/v_uid\s+UUID := auth\.uid\(\);/);
    expect(f).toMatch(/organization_id = v_org/);
    expect(f).not.toMatch(/p_org|p_user|p_actor/);
    expect(f).toContain("security_audit.audit_log");
    expect(f).toContain("'job_outsourcing_function'");
  });
  it("wrong moves are refused with a hint (55000 wrong_state, already_outsourced, job_finished, job_running)", () => {
    expect(fn("mark_job_outsourced")).toContain("HINT = 'already_outsourced'");
    expect(fn("mark_job_outsourced")).toContain("HINT = 'job_finished'");
    expect(fn("mark_job_outsourced")).toContain("HINT = 'job_running'");
    expect(fn("mark_job_outsourced")).toContain("r.ended_at IS NULL");
    expect(fn("send_out_job")).toContain("v_row.state IS DISTINCT FROM 'to_be_sent'");
    expect(fn("receive_back_job")).toContain("v_row.state IS DISTINCT FROM 'in_progress'");
    expect(body.match(/HINT = 'wrong_state'/g)?.length).toBe(3);
  });
  it("send out: the supplier must be this company's and not Blocked; the due-back date is today or later (UK) and within 3 years", () => {
    const f = fn("send_out_job");
    expect(f).toContain("s.id = p_supplier AND s.organization_id = v_org");
    expect(f).toContain("HINT = 'supplier_blocked'");
    expect(f).toContain("HINT = 'unknown_supplier'");
    expect(f).toContain("(now() AT TIME ZONE 'Europe/London')::DATE");
    expect(f).toContain("p_due_back < v_today OR p_due_back > v_today + 1095");
    expect(f).toContain("HINT = 'bad_due_back'");
  });
  it("send out and back in write the job's history with the new kinds and ids only; the audit rows hold ids, states and dates, never the supplier name", () => {
    expect(fn("send_out_job")).toContain("'sent_out'");
    expect(fn("receive_back_job")).toContain("'back_in'");
    expect(fn("send_out_job")).toContain("jsonb_build_object('supplier_id', v_row.supplier_id, 'due_back', v_row.due_back)");
    const audits = writers.map((w) => { const f = fn(w); const at = f.indexOf("INSERT INTO security_audit.audit_log"); return f.slice(at, f.indexOf("RETURN jsonb_build_object", at)); });
    for (const a of audits) {
      expect(a).not.toMatch(/supplier_name/);
      expect(a).not.toMatch(/to_jsonb\(/);
    }
  });
  it("actor names come from the profile's full name and never an e-mail address", () => {
    const helper = fn("outsourcing_actor_name");
    expect(helper).toContain("position('@' IN n) > 0 THEN NULL");
    expect(helper).toContain("p.full_name");
    expect(helper).not.toContain("p.email");
  });
});

describe("the one widened check on job_flow_events", () => {
  it("replaces the kind check with the same list plus sent_out and back_in, and nothing else of that table", () => {
    expect(body).toContain("CHECK (kind IN ('finish', 'reopen', 'put_back', 'complete', 'pass_voided', 'early_release', 'sent_out', 'back_in'))");
    expect(body).toContain("ADD CONSTRAINT job_flow_events_kind_check");
    expect(body).toMatch(/pg_get_constraintdef\(c\.oid\) LIKE '%kind%' AND pg_get_constraintdef\(c\.oid\) LIKE '%pass_voided%'/);
    expect(body).not.toMatch(/(CREATE|DROP|ALTER) (TRIGGER|POLICY|INDEX)[^;]*job_flow_events/);
    expect(body).not.toMatch(/GRANT[^;]*job_flow_events/);
  });
  it("the old list is exactly 081's (so every existing row stays valid)", () => {
    expect(read("supabase/migrations/081_job_flow_release.sql")).toContain("CHECK (kind IN ('finish', 'reopen', 'put_back', 'complete', 'pass_voided', 'early_release'))");
  });
  it("no migration, proposal or release function reads job_flow_events by a kind that p177 adds, so no existing reader is affected", () => {
    const hits: string[] = [];
    for (const dir of ["supabase/migrations", "supabase/proposals", "supabase/release"]) {
      for (const file of readdirSync(path.join(root, dir)).filter((f) => f.endsWith(".sql") && !f.startsWith("p177_") && !f.startsWith("p180_"))) {
        const text = read(`${dir}/${file}`);
        if (/job_outsourcing/.test(text) || (/job_flow_events/.test(text) && /'sent_out'|'back_in'/.test(text))) hits.push(`${dir}/${file}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

describe("who may do what (owner decisions 1 Dec recorded): workshop may only press Back in", () => {
  it("the role list of the guard decides it: admin and office by default, workshop added for receive_back_job only", () => {
    expect(body.match(/outsourcing_caller\(ARRAY\['admin', 'office', 'workshop'\]\)/g)?.length).toBe(1);
    expect(fn("receive_back_job")).toContain("outsourcing_caller(ARRAY['admin', 'office', 'workshop'])");
    for (const f of ["mark_job_outsourced", "send_out_job", "undo_outsource_job"]) expect(fn(f)).toContain("public.outsourcing_caller();");
    expect(sql).toContain("Workshop may take work BACK IN");
    expect(sql).toContain("but may NOT mark as outsourced, send out, undo or add suppliers");
  });
});

describe("undo a mistaken mark (owner decision 1 Dec)", () => {
  const f = () => fn("undo_outsource_job");
  it("only while to_be_sent: anything else is refused 55000 already_sent; no record is wrong_state; unknown job is P0002", () => {
    expect(f()).toContain("v_row.state IS DISTINCT FROM 'to_be_sent'");
    expect(f()).toContain("HINT = 'already_sent'");
    expect(f()).toContain("HINT = 'wrong_state'");
    expect(f()).toContain("ERRCODE = 'P0002'");
  });
  it("deletes only that to_be_sent record, by id, never touches job_flow_events or the job, and audits ids and states only", () => {
    expect(f()).toContain("DELETE FROM public.job_outsourcing WHERE id = v_row.id;");
    expect(f()).not.toMatch(/job_flow_events|UPDATE public\.jobs|INSERT INTO public\./);
    expect(f()).toContain("'outsourcing.undo'");
    expect(f()).toContain("jsonb_build_object('job_id', v_row.job_id, 'state', 'not_outsourced', 'previous_state', v_row.state)");
    expect(f()).not.toMatch(/supplier_name|to_jsonb\(/);
  });
  it("the guard lets that one delete through only for a to_be_sent row named by the function's transaction-local setting", () => {
    const guard = fn("job_outsourcing_guard");
    expect(guard).toContain("NOT (OLD.state = 'to_be_sent' AND coalesce(current_setting('p177.undo_row', TRUE), '') = OLD.id::TEXT)");
    expect(f()).toContain("set_config('p177.undo_row', v_row.id::TEXT, TRUE)");
    expect(f()).toContain("set_config('p177.undo_row', '', TRUE)");
  });
});

describe("rollback", () => {
  const b = code(back);
  it("refuses while any record or any sent_out / back_in history row exists, and never deletes a record", () => {
    expect(b).toContain("IF EXISTS (SELECT 1 FROM public.job_outsourcing) THEN");
    expect(b).toContain("kind IN ('sent_out', 'back_in')");
    expect(b.match(/RAISE EXCEPTION 'p177 rollback:/g)?.length).toBe(2);
    expect(b).not.toMatch(/DELETE FROM|TRUNCATE|UPDATE public/);
  });
  it("drops only p177's eight objects and restores the 081 list; safe to run when absent and twice", () => {
    for (const o of ["FUNCTION IF EXISTS public.mark_job_outsourced(UUID)", "FUNCTION IF EXISTS public.send_out_job(UUID, UUID, DATE)", "FUNCTION IF EXISTS public.receive_back_job(UUID)", "FUNCTION IF EXISTS public.undo_outsource_job(UUID)", "TABLE IF EXISTS public.job_outsourcing",
      "FUNCTION IF EXISTS public.job_outsourcing_guard()", "FUNCTION IF EXISTS public.outsourcing_actor_name(UUID)", "FUNCTION IF EXISTS public.outsourcing_caller(TEXT[])"]) expect(b).toContain(`DROP ${o};`);
    expect(b).toContain("CHECK (kind IN ('finish', 'reopen', 'put_back', 'complete', 'pass_voided', 'early_release'))");
    expect(b).toContain("IF to_regclass('public.job_outsourcing') IS NOT NULL THEN");
    expect(b).toContain("v_def NOT LIKE '%sent_out%'");
  });
});

describe("registered exactly like p172 and p175", () => {
  it("release plan lists the proposal and its rollback as not-yet-numbered, rehearsed on scratch only", () => {
    const plan = JSON.parse(read("supabase/release-plan.json")) as { other_proposals: { source: string; disposition: string }[] };
    const mine = plan.other_proposals.filter((p) => p.source.includes("p177_outsourced_jobs"));
    expect(mine.map((p) => p.source)).toEqual(["supabase/proposals/p177_outsourced_jobs.sql", "supabase/proposals/p177_outsourced_jobs.rollback.sql"]);
    expect(mine[0].disposition).toMatch(/not yet a numbered phase/);
    expect(mine[0].disposition).toMatch(/rehearsed on the scratch database only/);
    expect(mine[1].disposition).toMatch(/rollback only for p177; never forward release input; refuses while/);
  });
  it("the preflight list names both files", () => {
    const preflight = read("supabase/verify/release_preflight.sql");
    expect(preflight).toContain("('supabase/proposals/p177_outsourced_jobs.sql',");
    expect(preflight).toContain("('supabase/proposals/p177_outsourced_jobs.rollback.sql', 'rollback only for p177; never forward release input')");
  });
  it("the rehearsal record is there", () => {
    expect(statSync(path.join(root, "supabase/proposals/p177_outsourced_jobs.rehearsal.md")).size).toBeGreaterThan(1000);
  });
});

describe("finish -> delivery note -> draft invoice is untouched (FLOW-CHECK-REPORT facts)", () => {
  it("no existing function, trigger or release file mentions outsourcing, and p177 never touches them", () => {
    const touching = ["finish_job", "job_finish_draft_invoice", "delivery_note_try_draft", "create_delivery_note", "create_job_delivery_note", "invoices_job_release_gate", "delivery_notes_release_gate", "jobs_flow_log"];
    for (const name of touching) expect(body, name).not.toContain(name);
    for (const f of ["supabase/migrations/061_auto_book_next_free.sql", "supabase/proposals/p158_machine_run_integrity.sql", "supabase/migrations/081_job_flow_release.sql", "supabase/migrations/099_job_finish_draft_invoice.sql"]) {
      try { expect(read(f)).not.toMatch(/outsourc/i); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
  });
  it("an outsourced job is finished like any job: a job with no machine that never started can be finished from the board (finish stays one click)", () => {
    const job = { job_no: "J-1", started_at: undefined, finished_at: undefined, inspected_at: undefined, stage: "material" } as never;
    expect(finishCheck(job, { viewer: false })).toMatchObject({ shown: true, enabled: true });
    expect(finishPatch(job, "2026-12-03T10:00:00Z")).toEqual({ started_at: "2026-12-03T10:00:00Z", finished_at: "2026-12-03T10:00:00Z", stage: "inspection" });
  });
});

describe("the client", () => {
  it("never writes a table: reads, and the three functions", () => {
    for (const f of ["lib/jobs/outsourced-store.ts", "lib/jobs/outsourced-suppliers.ts", "lib/jobs/use-outsourced-jobs.ts", "components/jobs/outsourced-jobs.tsx", "components/jobs/outsourced-dialogs.tsx", "components/jobs/supplier-picker.tsx"]) {
      expect(read(f), f).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    }
    const store = read("lib/jobs/outsourced-store.ts");
    for (const name of ["mark_job_outsourced", "send_out_job", "receive_back_job"]) expect(store).toContain(`"${name}"`);
    expect(store).not.toMatch(/p_org|p_user/);
  });
  it("the unavailable test is the verified list only (not the broader missing-column test)", () => {
    const state = read("lib/jobs/outsourced-state.ts");
    expect(state).toContain('["42P01", "PGRST205", "42883", "PGRST202"]');
    expect(state).not.toContain("missingDbObject");
    expect(read("lib/jobs/outsourced-store.ts")).not.toContain("missingDbObject");
  });
  it("the Jobs page only mounts: an import, the hook, the provider, the chip, the buttons, the panel and two one-line rules; it names no table or function", () => {
    const page = read("app/(dashboard)/jobs/page.tsx");
    expect(page).not.toMatch(/job_outsourcing|mark_job_outsourced|send_out_job|receive_back_job/);
    expect(page).toContain('from "@/components/jobs/outsourced-jobs"');
    expect(page.match(/outsourced\.|Outsourced[A-Z]\w*|useOutsourcedJobs/g)?.length).toBeLessThanOrEqual(16);
    expect(statSync(path.join(root, "app/(dashboard)/jobs/page.tsx")).size).toBeLessThanOrEqual(143_123);
  });
  it("Play is hidden for an outsourced job (it needs no machine) and the status text it replaces is blank", () => {
    const page = read("app/(dashboard)/jobs/page.tsx");
    expect(page).toContain("(id) => canAct && !outsourced.has(id)");
    expect(read("lib/jobs/board-play.ts")).toContain("const state = offered ? full : { ...full, button: null };");
    expect(page).toContain('outsourced.replacesStatus(job.id) ? ""');
  });
  it("the switch is behind the Job reports card, admin only, off by default; the Settings page is not touched", () => {
    const card = read("components/jobs/jobs-reports-settings-card.tsx");
    expect(card).toContain('{ label: "Outsourced jobs", on: outsourcedJobsEnabled(settings.hiddenNav), changeFor: outsourcedJobsSwitchChange }');
    expect(card).toContain('if (activeRole !== "admin") return null;');
    expect(read("lib/jobs/use-outsourced-jobs.ts")).toContain("outsourcedJobsEnabled(settings.hiddenNav)");
  });
});
