# p188 PARTIAL, the 081 "other" row, and the proposed SQL order (evidence only; nothing here was run on production)

Date 2026-12-09. Production preflight read by Rhys/Chrome 16:2x. Local checks below ran on a throwaway PostgreSQL 16 (`/tmp` cluster, stub prerequisites, the REAL function text of 031, 033's own second-step injection loop, and the real p188 forward and rollback files).

## 1. p188 PARTIAL is a false positive in my check (proven)
- `reserve_mail_send` and `complete_mail_send` are created only by `supabase/migrations/031_inbound_mail.sql` (:140, :207). 033 (:641-660) patches both with `PERFORM assert_privileged_aal()`; it adds no `office` clause.
- The shipped check had two rows: "reserve_mail_send source contains 'office'" and "function complete_mail_send exists". The second is true after 031 alone, so p188 could never read `absent`.
- Reproduced (local): 031 + 033 check, no p188 -> `p188 | PARTIAL | 1 of 2 | reserve_mail_send allows office`. After p188 forward -> `installed 2 of 2`. After p188 rollback -> `PARTIAL 1 of 2` again.
- Definitions compared (pg_get_functiondef): original (031+033) vs after p188 forward then p188 rollback are IDENTICAL. Forward differs in exactly two places: `reserve_mail_send` gate becomes admin OR (kind reply/forward AND office AND NOT support session AND `inbox_flow_on(org)`); `complete_mail_send` gate becomes admin OR (row kind reply/forward AND office AND NOT support session). Signatures, SECURITY DEFINER, 033 check unchanged.
- Conclusion: production's p188 state is "original admin-only bodies" (p188 absent) UNLESS a body is something else; the corrected query below separates the cases.

## 2. Corrected check: `docs/release/p188_body_check.sql` (read-only, one SELECT)
Tested locally on five states: original -> `p188 absent`; p188 applied -> `p188 installed`; 031 without 033 check -> `p188 absent` (detail says the 033 check is MISSING; p188 would refuse); empty -> `PARTIAL (function missing)`; half state (complete from p188, reserve original) -> `PARTIAL`.

## 3. Does p188 depend on p183? No (proven)
- p188's header line 5 says "apply p183 and p184 first", but its guard (`p188_office_mail_reply.sql:28-40`) checks only 031, 033 and `public.inbox_flow_on` (p184).
- Applied locally with no p183 objects at all: succeeded. Without `inbox_flow_on`: refused, "p188 needs p184 ... nothing was changed". `release_preflight.sql` already says "p188 does not need p183". The header comment is stale text, not a dependency.

## 4. The 081 "other" row (partly unproven)
- Preflight row 20 compares `job_release_state` to 037's/081's md5 and `delivery_note_try_draft` to 059's/081's md5; anything else prints `other`.
- Migration 099 (`099_part_despatch_invoice_quantity.sql:681`) re-creates `delivery_note_try_draft` ("081's body, its job step changed") and its body contains `sales_order_line_id`; 059's and 081's bodies do not (grep count 0). So on a database with 099 applied the second half reads `other` by design.
- UNPROVEN: that this is the cause on production. I have not seen which half printed `other`. Read-only query to settle it (needs Rhys's approval, writes nothing):
```sql
SELECT p.proname,
       md5(regexp_replace(p.prosrc, '\s', '', 'g')) AS body_md5,
       p.prosrc ILIKE '%sales_order_line_id%'        AS has_099_marker,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='invoice_line_items' AND column_name='sales_order_line_id') AS has_099_column
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('job_release_state','delivery_note_try_draft')
ORDER BY 1;
```
Expected if 099 is applied: `delivery_note_try_draft` has_099_marker = true and has_099_column = true. If has_099_marker is false and md5 is neither 059's nor 081's, stop and inspect.

## 5. Proposed production SQL order (for the e-mail release; DEPENDS on rows I have not read)
Only for proposals the corrected check reads `absent` AND Rhys wants. I have only the first five rows (p167 installed; p183, p184, p186, p187 absent; p188 false PARTIAL = absent). Rows p191 onward: not read by me.

| Order | File | Feature | Needs first | Rollback | Rehearsal record |
|---|---|---|---|---|---|
| 1 | p184_inbox_threading.sql | Inbox threading, delivery status | 031, 106, 125, 127, 033/035/036 helpers, 084/107 | p184_inbox_threading.rollback.sql (refuses while p186/p188 installed) | p184_...rehearsal.md |
| 2 | p186_inbound_email_record_links.sql | Link e-mail to records | p184 | p186 rollback | p186 rehearsal |
| 3 | p187_inbound_email_attachments.sql | Attachments kept | 015, 031 (independent of p184) | p187 rollback | p187 rehearsal |
| 4 | p188_office_mail_reply.sql | Office reply/forward | 031, 033, p184 (NOT p183) | p188 rollback (restores the original bodies, proven identical locally) | p188 rehearsal |
| 5 | p199_email_send_provenance.sql | sent_via / sent_from | 106 | p199 rollback | p199 rehearsal |
| 6 | p200_business_inbox.sql | Hide/restore/rules | p184 | p200 rollback | p200 rehearsal |
| 7 (Rhys decides) | p201_quote_followup.sql | Quote follow-up drafts | 106, 108, 138 chase objects, p184 (`inbound_emails.kind`) | p201 rollback | docs/review-pack/sql/ |
One file at a time, each self-checks, backup first, nothing without Rhys's explicit yes. Not in scope: p167 (already installed), p183, p192, p194, p197, p198.

## 6. Compatibility with hotfix #833
- #833 changes application code only (sender isolation; recipient restriction); it touches no SQL and needs none.
- Every column these proposals add is nullable and additive (grep of `ADD COLUMN` in p184, p199, p200, p201); p188 changes only the gate inside two functions (admin path unchanged); signatures are unchanged. So the production-based hotfix code runs the same before and after any of these files, and rolling the app back to the hotfix after the SQL is applied is safe by this static reading. UNPROVEN by a test: I have not run the hotfix's browser suite against a database with the proposals applied.

## 7. Closed: p188 is ABSENT on production (2026-12-09, ChatGPT decision)
- Production ran `p188_body_check_v2.sql` once: both bodies "unknown". md5: complete_mail_send `57af4a40febed4717520351390290e68`, reserve_mail_send `84f3999faa87592d6c9ea39c4324960d`.
- Both are EXACT matches to the original bodies (031 + 033 second-step check) with every LF replaced by CRLF. Verified locally from repo files; a CRLF rebuild reproduces both raw hashes. Not proven: how the CRLF got there.
- The PARTIAL investigation is closed; no more production execution for it. The verification now recognises LF and CRLF:
  `docs/release/p188_body_check.sql` is the CR-neutral v3 (blob 6fa0bf44609228c3d6565e2c169c80d31149b781), and the two p188 rows of `supabase/verify/release_candidate_proposals_installed.sql` compare md5 of the body with CR removed against the p188 hashes (reserve `0617d663987c521a4ed53f946c8d96dd`, complete `23971db8ac4f648150cebf3849e90f28`). Local: LF original, CRLF original -> absent; p188 applied -> installed.
- p188 STAYS in the proposed release SQL list, in the same place: after p184 (order p184, p186, p187, p188, p199, p200, p196, p191, p193). It is still only proposed: nothing is approved to apply, and it needs the p184 flag-gated inbox state (it refuses without `inbox_flow_on`).
