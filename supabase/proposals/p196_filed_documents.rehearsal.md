# p196 rehearsal record (filed documents)

## Status: NOT YET REHEARSED. Plan only. Not applied to production or to any hosted project.

- Why not yet: a scratch rehearsal needs Rhys's "migration allowed" for this proposal and the scratch database only. Source pins: `tests/unit/filed-documents-sql-196.test.ts`.
- Contract proof (done, local only): the same runner as p191 (`node scripts/test-supplier-side-proposals.mjs`) applies p196 on a stub fixture with no storage schema (the bucket block is skipped there) and checks the table's rules and that the rollback refuses with rows, then removes everything and runs twice. Passed on PostgreSQL 16. The storage policies need the scratch rehearsal.
- Where: the scratch project only. Method: as p191's (own exception block per case, simulated sessions, synthetic ids `...0000000196xx`).

## Cases to run (each must PASS)
- A01 Apply runs without error. The table, 2 policies, 3 triggers, the bucket (private, 20 MB, 4 types) and 3 storage policies are present. The fingerprints of document_attachments, inbound_emails and storage.objects' other policies are unchanged.
- P01 Office uploads `<org>/supplier-bill/<x>.pdf` and inserts its row. Admin reads it. Workshop and viewer read 0 rows and can't download the object.
- P02 Upload into another company's folder, into an unknown kind folder (`<org>/drawings/`), or a row whose path doesn't match its kind folder: refused.
- P03 A row with uploaded_by of another user: refused. Anon: nothing.
- P04 UPDATE or DELETE of a row by authenticated: refused (no grant). Deleting a registered object: refused. Deleting an unregistered object: allowed (the clean-up path).
- P05 A read-only support session can't insert (support_read_only). An admin at aal1 with the second step required can't insert (admin_mfa).
- P06 Another company's email id: refused 23514 (same-company trigger).
- B01 Rollback with a row present is refused. With an object left in the bucket it is refused. After cleanup it runs, a second run is a no-op, and re-apply is clean.
