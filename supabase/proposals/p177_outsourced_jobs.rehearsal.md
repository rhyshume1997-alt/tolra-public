# p177 rehearsal record (second scratch rehearsal, after the owner's 1 Dec changes)

## Status: SCRATCH RUN DONE, ALL PASS (144 of 144). Not applied to production or to any other hosted project.

- Project: Supabase scratch project zjibfowsuvudlizafgbs (tolra-scratch-07nov) ONLY. Production (quoteflow-prod qngvemzbdsvtydkbplpo) and vkpdrqkwxkokolphmkbh were never touched.
- Date: 1 December 2026. Approval scope: "migration allowed" for the proposal SQL and the scratch rehearsal only.
- Scratch calls for this rehearsal: 2 (call 1 = apply + full matrix + rollback refusals + rollback + re-apply + final rollback, one result set; call 2 = cleanup of every synthetic row). Earlier same-day run of the previous SQL: also 2 calls (119 of 119 PASS), superseded by this one because the SQL changed.
- What changed in the SQL since the first rehearsal (owner answers, 1 Dec): (1) new guarded function undo_outsource_job(job): admin or office, only while the record is to_be_sent, deletes that record (guard lets this one delete through for a to_be_sent row named by a transaction-local setting only the function sets), writes one audit row (ids and states only), never touches job_flow_events, refused with 55000 already_sent once sent out; (2) outsourcing_caller(roles) now takes the allowed roles (default admin, office) and receive_back_job passes admin, office and workshop (workshop may press Back in only; mark, send out, undo stay admin and office); (3) the rollback also drops undo_outsource_job and the new outsourcing_caller(TEXT[]) signature, and still refuses while any record or sent_out / back_in history row exists. 7 functions now (4 for the browser, 3 internal).
- Script text: call 1 was generated from the committed supabase/proposals/p177_outsourced_jobs.sql and .rollback.sql by the generator (kept outside the repository, in the author's scratchpad) and pasted verbatim. Method: every case runs in its own exception block (a failure is recorded, not fatal); sessions are simulated with SET LOCAL ROLE authenticated|anon and request.jwt.claims (sub, role, aal, session_id); synthetic ids 00000000-0000-4000-8000-0000000005xx, names `ZZ P177 ...`. Nothing outside those ids was touched (another agent may use the same scratch database for p176: the fingerprint compares only the six tables p177 reads or widens, and the table count is shown, not judged).

## Result of call 1: 144 rows, 144 PASS, 0 FAIL, 0 errors
Defects found in the p177 SQL or rollback: none. No SQL file was changed by this run.

Key evidence (detail column):
- PRE: tables=124, job_flow_events rows=41, kinds=complete,finish,pass_voided,put_back,reopen (the 081 list), db=postgres, p177 objects absent.
- APPLY: table + 1 policy + 7 functions + 5 triggers + the 8-kind check present; the fingerprint of job_flow_events, jobs, suppliers, purchase_orders, machine_runs, job_machines (columns, indexes, policies, triggers, grants, other constraints) was d80152ab2673718f7978ab14ff8c134d before and after; the kind check is validated and equals the old list plus sent_out and back_in.
- Workshop Back in (new): P25 workshop Back in on an in-progress job succeeds (complete); P26 its job-history row is named "ZZ Workshop A", no e-mail. Workshop mark (N01), send out (N02, N03b) and undo (N03) are all still refused 42501; viewer, anon, inactive member, read-only and elevated support sessions, and a support session at aal1 are still refused everywhere.
- Undo (new): U01 mark; refused for workshop, viewer, anon, elevated and read-only support (42501) and for the other company's admin (P0002); never-marked job 55000 wrong_state; unknown job P0002; already in progress or already back in 55000 already_sent with the record unchanged (U12); office undo succeeds ("not_outsourced"); afterwards no record and no job-history row (0|0); exactly one outsourcing.undo audit row holding job id and states only, no names (1|true|true); undo again is wrong_state; the job can be marked again and undone again by an admin; undo still clears a mistaken mark on a job finished meanwhile; office DELETE straight from the table is refused (no grant) and job 8's record is unaffected.
- Positive path: office and admin mark, send out (with and without due-back; today allowed) and Back in; stored rows carry supplier id, name snapshot, due date, who and when; 4 history rows for jobs 1 and 2 with named actors and no e-mail, detail holds ids and date only; outsourcing audit rows (35 for the company) hold ids and states only, 0 mention the supplier name; admin, office, workshop and viewer each read the record (1 row); a read-only support session reads it as it reads the job (1/1); PO prompt data finds job 10's received PO to the same supplier (1) and not job 9's PO to another supplier (0); the no-machine flag query flags only job 11 (1).
- Other refusals unchanged: other-company access P0002 / 0 rows; unknown, foreign, missing and blocked suppliers 22023; bad due-back 22023; wrong order, double actions, mark twice, finished and running jobs 55000 with their hints; direct INSERT / UPDATE / DELETE / TRUNCATE by browser roles and a direct sent_out insert 42501; helpers not executable by browser roles; owner UPDATEs that skip, reverse or edit a state hit the forward-only guard (42501 append_only); job_flow_events stays immutable (42501 record_immutable) and still refuses an unknown kind (23514); cross-company job (23514), second record per job (23505), in-progress without supplier (23514), deleting a used supplier (23503).
- Second-step cases M01-M05: unchanged and PASS (the requirement was switched on and off again with the replica role; false at the end).
- Structure S01-S08: row security on and one SELECT policy; authenticated SELECT only, anon and public nothing; the 4 functions SECURITY DEFINER with search_path pg_catalog, public, executable by authenticated and not anon (4|4|4|0); the 3 helpers executable by no browser role (3|3|0); 5 table triggers and no row-copy audit trigger; job_flow_events keeps its triggers enabled; jobs has no outsourcing column (25 triggers, unchanged).
- Rollback cycle: rollback with records present REFUSED (P0001, "9 outsourcing record(s) exist ... nothing was changed"); with the table emptied but history present REFUSED (P0001, "10 job history row(s) of kind sent_out or back_in exist"); after removing the synthetic history (12 rows, immutability trigger off for that one delete and back on = O) the rollback runs, 7 functions gone, the whole fingerprint equals the pre-state (c01006046916c01477c4a99af9217302 before and after, tables 124 and 124); a second rollback is a no-op; re-apply and a second apply are clean with the fingerprint equal to the first apply; the smoke after re-apply marks, sends out and receives back job 16; its record and 2 history rows were removed and the final rollback left the scratch as found.

Cases (result, then label):
- PASS  PRE project is scratch; p177 objects absent; job_flow_events rows / kinds before
- PASS  APPLY ran without error (file text minus its BEGIN/COMMIT, in one transaction)
- PASS  APPLY objects present: table, 1 policy, 7 functions, 5 triggers, 8-kind check
- PASS  APPLY changed nothing else: fingerprint of job_flow_events, jobs, suppliers, purchase_orders, machine_runs, job_machines (columns, indexes, policies, triggers, grants, other constraints) equal before and after
- PASS  APPLY kind check is validated against all existing rows and lists exactly the old kinds plus sent_out and back_in
- PASS  SETUP rows made: 2 orgs, 7 users, 4 jobs-of-note, suppliers 3, POs 2
- PASS  P01 office marks job 1
- PASS  P02 admin marks job 2
- PASS  P03 office sends job 1 out WITH a due-back date (today + 10)
- PASS  P04 admin sends job 2 out WITHOUT a due-back date
- PASS  P05 office marks and sends job 9 (left in progress for later cases)
- PASS  P06 office sends job 9 out
- PASS  P07 office marks job 10 (the PO job)
- PASS  P08 office sends job 10 out
- PASS  P09 office marks job 7
- PASS  P10 office sends job 7 out
- PASS  P11 office marks job 8 (stays to be sent)
- PASS  P12 office marks job 15 (support cases)
- PASS  P13 office Back in job 1
- PASS  P14 admin Back in job 2
- PASS  P15 stored rows: job 1 complete with supplier, name snapshot, due date and who/when; job 2 no due date
- PASS  P16 job history: sent_out and back_in rows for jobs 1 and 2 (4), named actors (no e-mail), detail holds ids and date only
- PASS  P17 audit: outsourcing.mark/send_out/back_in rows hold ids and states only (no supplier name)
- PASS  P18 admin reads job 1's outsourcing record (same people who read jobs)
- PASS  P19 office reads job 1's outsourcing record (same people who read jobs)
- PASS  P20 workshop reads job 1's outsourcing record (same people who read jobs)
- PASS  P21 viewer reads job 1's outsourcing record (same people who read jobs)
- PASS  P22 read-only support session reads it exactly as it reads the job (1 / 1)
- PASS  P23 purchase-order prompt data (office): job 10's received PO to the same supplier is found (1); job 9's received PO to another supplier is not (0)
- PASS  P24 no-machine flag query (office): of jobs 11 (no machine) and 12 (has a machine) and 1 (outsourced) only job 11 is flagged
- PASS  P25 workshop Back in on job 7 (owner decision: workshop may receive work back)
- PASS  P26 job 7's Back in history row is named for the workshop user, no e-mail
- PASS  U01 office marks job 17 (to be undone)
- PASS  U02 workshop undo refused
- PASS  U03 viewer undo refused
- PASS  U04 anon undo refused (no execute grant)
- PASS  U05 elevated support session undo refused
- PASS  U06 read-only support session undo refused
- PASS  U07 admin of company B undoes company A's record (not found, P0002)
- PASS  U08 undo of a job that was never marked (job 3)
- PASS  U09 undo of an unknown job
- PASS  U10 undo of a job already in progress (job 9) is refused
- PASS  U11 undo of a job already back in (job 1) is refused
- PASS  U12 record of job 9 still there and still in progress after the refusals
- PASS  U13 office undoes job 17 (to be sent -> not outsourced)
- PASS  U14 job 17 has no record and no job history row after the undo
- PASS  U15 audit: one outsourcing.undo row with ids and states only
- PASS  U16 undo again (nothing to undo)
- PASS  U17 the job can be marked again after an undo (admin)
- PASS  U18 admin undoes it again
- PASS  U19 undo on a job finished meanwhile still clears a mistaken mark: mark, finish (owner), undo
- PASS  U20 undo of that finished job
- PASS  U21 office DELETE of a to-be-sent record straight from the table (no grant)
- PASS  U22 job 8's record is unaffected (still to be sent)
- PASS  N01 workshop marks a job
- PASS  N02 workshop sends a to-be-sent job out
- PASS  N03 workshop undoes a to-be-sent mark (undo stays admin and office)
- PASS  N03b workshop sends a to-be-sent job out is still refused (repeat of N02 after the role change)
- PASS  N04 viewer marks
- PASS  N05 viewer sends out
- PASS  N06 viewer Back in
- PASS  N07 anon marks (no execute grant)
- PASS  N08 anon sends out
- PASS  N09 anon Back in
- PASS  N10 anon reads the table (no grant)
- PASS  N11 inactive member marks
- PASS  N12 inactive member reads the table (company unknown, 0 rows)
- PASS  N13 read-only support session marks
- PASS  N14 elevated (write) support session marks (support is refused by the function itself)
- PASS  N15 elevated support session sends out
- PASS  N16 elevated support session Back in
- PASS  N17 support session at aal1 (a platform owner needs aal2 to work in any company): marks
- PASS  N20 admin of company B marks company A's job (not found, P0002)
- PASS  N21 admin of company B sends company A's job out with B's supplier (not found)
- PASS  N22 admin of company B Back in on A's in-progress job (not found)
- PASS  N23 admin of company B reads A's record (0 rows)
- PASS  N24 office of A marks company B's job (not found)
- PASS  N30 send out with a supplier of another company
- PASS  N31 send out with an unknown supplier id
- PASS  N32 send out with no supplier
- PASS  N33 send out to a Blocked supplier
- PASS  N34 due-back date yesterday
- PASS  N35 due-back date more than 3 years ahead
- PASS  N36 due-back date today is allowed on job 8 (then job 8 is in progress)
- PASS  N40 send out a job that is not outsourced
- PASS  N41 double send: job 7 again
- PASS  N42 send out a job that is already back in (job 1)
- PASS  N43 Back in on a job that was never outsourced
- PASS  N44 Back in twice (job 1)
- PASS  N45 mark twice (job 1)
- PASS  N46 mark a job that is already in progress (job 9)
- PASS  N47 mark a finished job
- PASS  N48 mark a job running on a machine
- PASS  N49 Back in on an unknown job
- PASS  N50 mark an unknown job
- PASS  N60 office INSERT into the table
- PASS  N61 admin INSERT into the table
- PASS  N62 office UPDATE (skip a state)
- PASS  N63 admin UPDATE of the supplier name
- PASS  N64 admin DELETE
- PASS  N65 office TRUNCATE
- PASS  N66 office INSERT a sent_out event straight into job_flow_events
- PASS  N67 office calls the internal guard outsourcing_caller()
- PASS  N68 office calls the internal name helper
- PASS  N69 office calls the trigger function directly
- PASS  N70 owner UPDATE of a complete record's supplier name (forward-only guard)
- PASS  N71 owner moves a complete record back to in progress
- PASS  N72 owner skips a state (to be sent straight to complete)
- PASS  N73 owner changes a record's job
- PASS  N74 job_flow_events row cannot be updated (immutable), owner included
- PASS  N75 job_flow_events row cannot be deleted, owner included
- PASS  N76 job_flow_events still refuses an unknown kind (23514, check job_flow_events_kind_check)
- PASS  N77 a record cannot be made for a job of another company (owner, same-company trigger)
- PASS  N78 second record for the same job (owner, unique job)
- PASS  N79 record in progress without a supplier (owner, state check)
- PASS  N80 a supplier that outsourcing records use cannot be deleted (restrict)
- PASS  N81 mark job 14, then it is finished by the owner, then send out is refused (job_finished)
- PASS  N82 send out a finished job
- PASS  N83 Back in is still allowed on an in-progress job that was finished meanwhile: job 14 cannot (to be sent, wrong_state)
- PASS  M01 company requires the second step: admin token aal1 marks (refused, mfa_required)
- PASS  M02 same company: office (not an admin, not held to it) at aal1 marks job 13
- PASS  M03 same company: admin token aal2 sends job 13 out
- PASS  M04 same company: admin token aal1 Back in (refused, mfa_required)
- PASS  M05 2FA requirement switched back off
- PASS  S01 row security on, exactly one policy (select, authenticated), policy text = jobs' roles wrapped in SELECT
- PASS  S02 grants: authenticated SELECT only; anon nothing; no grant of INSERT/UPDATE/DELETE/TRUNCATE to any browser role
- PASS  S03 the four functions: SECURITY DEFINER, search_path pg_catalog, public, execute for authenticated and not for anon
- PASS  S04 the three helpers (caller guard, name helper, trigger function): SECURITY DEFINER, fixed search_path, no execute for any browser role
- PASS  S05 table triggers: same-company (job, supplier), support read-only, admin 2-step, forward-only guard; the row-copy audit trigger is NOT attached
- PASS  S06 job_flow_events keeps its immutability, no-truncate, same-company, support and 2-step triggers enabled
- PASS  S07 jobs table untouched: no outsourcing column, trigger count
- PASS  S08 the stored supplier name equals the supplier's name at send time (trimmed), and the supplier id is the company's own
- PASS  R01 rollback while outsourcing records exist is REFUSED and changes nothing
- PASS  R02 with the table empty but sent_out/back_in history rows present, the rollback is still REFUSED (those rows are immutable)
- PASS  R03 synthetic history rows removed as owner (immutability trigger off for that one delete, back on)
- PASS  R04 rollback on the clean state runs: table, 7 functions gone, kind check back to the 081 list
- PASS  R05 after the rollback the whole fingerprint (including the kind check) equals the pre-state, and the job_flow_events rows and kinds are as before
- PASS  R06 rollback again on the absent objects: no error, nothing to do
- PASS  R07 re-apply (the file text again): objects and 8-kind check back; fingerprint equals the first apply
- PASS  R08 apply twice in a row (idempotent): no error, same fingerprint
- PASS  R09 after the re-apply office marks job 16
- PASS  R10 after the re-apply office sends job 16 out and Back in
- PASS  R11 smoke record and its history rows removed as owner
- PASS  R12 final rollback: scratch left as found (fingerprint and job_flow_events rows equal the pre-state; table count shown, not judged, because another agent may add its own tables meanwhile)

## Result of call 2 (cleanup)
Removed as owner: purchase orders 2, job machine plans 1, machine runs 1, jobs 17, suppliers 3, machines 1, session companies 2, auth sessions 2, platform admin row 1, organization members 7, user profiles 7, auth users 7 (outsourcing records 0 and history rows 0 were already removed in call 1; the immutability trigger was switched off for the history delete and is enabled again, checked).
Remaining: jobs=0 suppliers=0 pos=0 history=0 members=0 profiles=0 users=0 sessions=0. The two synthetic ZZ companies (ZZ P177 A, ZZ P177 B) STAY, as expected: security_audit.audit_log is append-only and its foreign key (audit_log_organization_id_fkey) refuses their deletion; 232 audit rows for them remain (this and the earlier rehearsal; they include the outsourcing audit rows) and are kept on purpose.
Final state of scratch: public.job_outsourcing absent, the p177 functions absent, kind check has no sent_out (back to the 081 list), job_flow_events immutability trigger enabled (O), 124 tables in public, same as before the run.

## Supplementary only: local Postgres 16.15 runs
Before each scratch run the same matrix was run on a LOCAL Postgres 16.15 (not Supabase) with stand-in tables and the real bodies of the access helpers: 119 of 119 PASS for the first SQL, 144 of 144 PASS for this SQL. Not evidence about the real schema; superseded by the scratch results above.
