# p177 rehearsal record

## Status: SCRATCH RUN NOT YET DONE (needs Rhys's tap per call); LOCAL RUN DONE

Nothing was run on the scratch project (zjibfowsuvudlizafgbs) or anywhere hosted. The whole matrix below was run on a LOCAL Postgres 16.15 (not Supabase) in a database holding
stand-in tables (organizations, user_profiles, organization_members, jobs, suppliers, machine_runs, job_machines, purchase_orders, job_flow_events exactly as release 081 made it, with its
immutability trigger) and the REAL bodies of _session_membership, has_org_role, current_user_organization_id, my_session, is_api_role, mfa_ok, assert_privileged_aal,
support_readonly_guard, require_admin_mfa_guard, enforce_same_org_parent. Sessions are simulated with SET LOCAL ROLE authenticated|anon and request.jwt.claims (sub, role, aal, session_id).
Local run is not evidence about the real scratch schema (extra triggers, columns, Supabase auth tables): that is exactly what the scratch run is for.

Two prepared scripts (kept outside the repository, in the author's scratchpad; regenerate with the generator if lost): call 1 = apply + the full matrix + rollback refusals + rollback +
re-apply + final rollback, one result set with PASS/FAIL per case (every case in its own exception block; fixtures in their own blocks so a failure is recorded, not fatal); call 2 = remove every
synthetic row. Synthetic ids 00000000-0000-4000-8000-0000000005xx, names `ZZ P177 ...`. The audit log is append-only: audit rows and the two ZZ companies will remain.

## Local result: 119 rows, 119 PASS, 0 FAIL, 0 errors
Cases (label, then PASS):
- PRE project is scratch; p177 objects absent; job_flow_events rows / kinds before
- APPLY ran without error (file text minus its BEGIN/COMMIT, in one transaction)
- APPLY objects present: table, 1 policy, 6 functions, 5 triggers, 8-kind check
- APPLY changed nothing else: fingerprint of job_flow_events, jobs, suppliers, purchase_orders, machine_runs, job_machines (columns, indexes, policies, triggers, grants, other constraints) equal before and after
- APPLY kind check is validated against all existing rows and lists exactly the old kinds plus sent_out and back_in
- SETUP rows made: 2 orgs, 7 users, 4 jobs-of-note, suppliers 3, POs 2
- P01 office marks job 1
- P02 admin marks job 2
- P03 office sends job 1 out WITH a due-back date (today + 10)
- P04 admin sends job 2 out WITHOUT a due-back date
- P05 office marks and sends job 9 (left in progress for later cases)
- P06 office sends job 9 out
- P07 office marks job 10 (the PO job)
- P08 office sends job 10 out
- P09 office marks job 7
- P10 office sends job 7 out
- P11 office marks job 8 (stays to be sent)
- P12 office marks job 15 (support cases)
- P13 office Back in job 1
- P14 admin Back in job 2
- P15 stored rows: job 1 complete with supplier, name snapshot, due date and who/when; job 2 no due date
- P16 job history: sent_out and back_in rows for jobs 1 and 2 (4), named actors (no e-mail), detail holds ids and date only
- P17 audit: outsourcing.mark/send_out/back_in rows hold ids and states only (no supplier name)
- P18 admin reads job 1's outsourcing record (same people who read jobs)
- P19 office reads job 1's outsourcing record (same people who read jobs)
- P20 workshop reads job 1's outsourcing record (same people who read jobs)
- P21 viewer reads job 1's outsourcing record (same people who read jobs)
- P22 read-only support session reads it exactly as it reads the job (1 / 1)
- P23 purchase-order prompt data (office): job 10's received PO to the same supplier is found (1); job 9's received PO to another supplier is not (0)
- P24 no-machine flag query (office): of jobs 11 (no machine) and 12 (has a machine) and 1 (outsourced) only job 11 is flagged
- N01 workshop marks a job
- N02 workshop sends a to-be-sent job out
- N03 workshop Back in on an in-progress job
- N04 viewer marks
- N05 viewer sends out
- N06 viewer Back in
- N07 anon marks (no execute grant)
- N08 anon sends out
- N09 anon Back in
- N10 anon reads the table (no grant)
- N11 inactive member marks
- N12 inactive member reads the table (company unknown, 0 rows)
- N13 read-only support session marks
- N14 elevated (write) support session marks (support is refused by the function itself)
- N15 elevated support session sends out
- N16 elevated support session Back in
- N17 support session at aal1 (a platform owner needs aal2 to work in any company): marks
- N20 admin of company B marks company A's job (not found, P0002)
- N21 admin of company B sends company A's job out with B's supplier (not found)
- N22 admin of company B Back in on A's in-progress job (not found)
- N23 admin of company B reads A's record (0 rows)
- N24 office of A marks company B's job (not found)
- N30 send out with a supplier of another company
- N31 send out with an unknown supplier id
- N32 send out with no supplier
- N33 send out to a Blocked supplier
- N34 due-back date yesterday
- N35 due-back date more than 3 years ahead
- N36 due-back date today is allowed on job 8 (then job 8 is in progress)
- N40 send out a job that is not outsourced
- N41 double send: job 7 again
- N42 send out a job that is already back in (job 1)
- N43 Back in on a job that was never outsourced
- N44 Back in twice (job 1)
- N45 mark twice (job 1)
- N46 mark a job that is already in progress (job 9)
- N47 mark a finished job
- N48 mark a job running on a machine
- N49 Back in on an unknown job
- N50 mark an unknown job
- N60 office INSERT into the table
- N61 admin INSERT into the table
- N62 office UPDATE (skip a state)
- N63 admin UPDATE of the supplier name
- N64 admin DELETE
- N65 office TRUNCATE
- N66 office INSERT a sent_out event straight into job_flow_events
- N67 office calls the internal guard outsourcing_caller()
- N68 office calls the internal name helper
- N69 office calls the trigger function directly
- N70 owner UPDATE of a complete record's supplier name (forward-only guard)
- N71 owner moves a complete record back to in progress
- N72 owner skips a state (to be sent straight to complete)
- N73 owner changes a record's job
- N74 job_flow_events row cannot be updated (immutable), owner included
- N75 job_flow_events row cannot be deleted, owner included
- N76 job_flow_events still refuses an unknown kind (23514, check job_flow_events_kind_check)
- N77 a record cannot be made for a job of another company (owner, same-company trigger)
- N78 second record for the same job (owner, unique job)
- N79 record in progress without a supplier (owner, state check)
- N80 a supplier that outsourcing records use cannot be deleted (restrict)
- N81 mark job 14, then it is finished by the owner, then send out is refused (job_finished)
- N82 send out a finished job
- N83 Back in is still allowed on an in-progress job that was finished meanwhile: job 14 cannot (to be sent, wrong_state)
- M01 company requires the second step: admin token aal1 marks (refused, mfa_required)
- M02 same company: office (not an admin, not held to it) at aal1 marks job 13
- M03 same company: admin token aal2 sends job 13 out
- M04 same company: admin token aal1 Back in (refused, mfa_required)
- M05 2FA requirement switched back off
- S01 row security on, exactly one policy (select, authenticated), policy text = jobs' roles wrapped in SELECT
- S02 grants: authenticated SELECT only; anon nothing; no grant of INSERT/UPDATE/DELETE/TRUNCATE to any browser role
- S03 the three functions: SECURITY DEFINER, search_path pg_catalog, public, execute for authenticated and not for anon
- S04 the three helpers (caller guard, name helper, trigger function): SECURITY DEFINER, fixed search_path, no execute for any browser role
- S05 table triggers: same-company (job, supplier), support read-only, admin 2-step, forward-only guard; the row-copy audit trigger is NOT attached
- S06 job_flow_events keeps its immutability, no-truncate, same-company, support and 2-step triggers enabled
- S07 jobs table untouched: no outsourcing column, trigger count
- S08 the stored supplier name equals the supplier's name at send time (trimmed), and the supplier id is the company's own
- R01 rollback while outsourcing records exist is REFUSED and changes nothing
- R02 with the table empty but sent_out/back_in history rows present, the rollback is still REFUSED (those rows are immutable)
- R03 synthetic history rows removed as owner (immutability trigger off for that one delete, back on)
- R04 rollback on the clean state runs: table, 6 functions gone, kind check back to the 081 list
- R05 after the rollback the whole fingerprint (including the kind check) equals the pre-state, and the job_flow_events rows and kinds are as before
- R06 rollback again on the absent objects: no error, nothing to do
- R07 re-apply (the file text again): objects and 8-kind check back; fingerprint equals the first apply
- R08 apply twice in a row (idempotent): no error, same fingerprint
- R09 after the re-apply office marks job 16
- R10 after the re-apply office sends job 16 out and Back in
- R11 smoke record and its history rows removed as owner
- R12 final rollback: scratch left as found (fingerprint, table count and job_flow_events rows equal the pre-state)

## What the scratch run must show (acceptance)
All rows PASS in call 1; call 2 reports 0 remaining synthetic rows except the two companies, p177 objects absent, job_flow_events immutability trigger enabled, kind check back to the 081 list.
Known risks the local stand-ins cannot show: fixture inserts into real jobs / machine_runs / purchase_orders / suppliers (extra triggers), `SET LOCAL session_replication_role = replica` rights, deleting
synthetic job_flow_events rows needs the immutability trigger switched off for that one delete (done in a transaction, re-enabled and checked).
