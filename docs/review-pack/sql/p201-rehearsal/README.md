# p201 rehearsal (throwaway local PostgreSQL 16, NOT scratch, NOT production)

`stub.sql` builds a minimal stand-in for the prerequisites (106, 108, 138, p184, p186, the helper functions, roles and the audit log). `rehearse.sh` runs: the prerequisite guard on an empty database (refuses, changes nothing), apply, apply again (idempotent), 18 behaviour checks, 8 parallel drafts for one quote, row level security by role and company, rollback refusing while a send outcome is unknown, rollback after settling (retires outstanding drafts, keeps sent history, restores both CHECKs), and re-apply. Output: `rehearsal-output.log`.

Result: 18 pass, 0 fail; 1 draft from 8 concurrent calls; viewer and another company see 0 rows; authenticated and anon cannot write or call the function; rollback refusal changed nothing; re-apply works.

What this rehearsal found and fixed (so it was worth running): the template-key list rebuild had a type error (`array || 'text'`), and the rollback could not re-add a constraint that already existed. Both are fixed in the files in this folder's parent.

Limits, stated plainly: the schema is a stub of the real one, so it proves the logic and the guards, not that the real 106/108/138/p184/p186 shapes match. The same file set still has to be rehearsed on scratch (after ChatGPT's review and Rhys's yes) and again on a production backup restore before production. The time-zone behaviour is exercised in the TypeScript tests (`tests/unit/quote-followup-*.test.ts`); the SQL uses the saved schedule's zone for both dates.
