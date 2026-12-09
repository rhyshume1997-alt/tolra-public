# Production backup and restore-rehearsal procedure (PROPOSED. Nothing here has been run on production.)
Status words: VERIFIED = checked against Supabase's own docs (read 9 Dec 2026) or against code in this repo. UNPROVEN = not yet run by anyone.
Rules that never bend: backups are never uploaded to GitHub or any shared place; credentials are typed or exported by Rhys on his own machine and never pasted into chat, files in the repo, or logs; nothing is restored over production (scripts/restore-backup.sh refuses the protected refs); no manual dashboard backup button is assumed; no SQL runs on production.

## 1. What the official docs say (and what that means here)
1. VERIFIED (docs: Database Backups): daily physical backups are taken for Pro/Team/Enterprise; physical backups are restored from the dashboard, not downloadable. With PITR off (our state), "if you need to download a backup, take a manual logical backup using the Supabase CLI or pg_dump".
2. VERIFIED (same page): "Database backups do not include objects you store via the Storage API, as the database only includes metadata". So files need their own copy.
3. VERIFIED (same page): daily backups do not store passwords of custom roles. After any restore, custom login roles need their passwords reset. UNPROVEN whether production has any custom login role (Chrome can list roles read-only).
4. VERIFIED (CLI reference, supabase db dump): runs pg_dump in a container, "exclude Supabase managed schemas: auth, storage, and those created by extensions". The default dump has no data and no custom roles; `--data-only` and `--role-only` add them. Needs Docker.
5. VERIFIED (self-hosting restore guide, step 2 and 4): the three official commands are
   `supabase db dump --db-url "$DB_URL" -f roles.sql --role-only`
   `supabase db dump --db-url "$DB_URL" -f schema.sql`
   `supabase db dump --db-url "$DB_URL" -f data.sql --use-copy --data-only`
   and the restore is one psql `--single-transaction -v ON_ERROR_STOP=1` running roles.sql, schema.sql, `SET session_replication_role = replica`, data.sql.
6. Consequence of 4 (GAP FOUND): our own policies on storage.objects (38 policies across auth/storage on scratch) and our 3 triggers on auth.users live inside managed schemas, so the three official dumps DO NOT contain them. scripts/backup-run.sh does not capture them either (it uses the same CLI dump). A restored project would have files and users but none of the storage access rules and the auth.users triggers. Fix: scripts/backup-managed-schema-objects.sql (read-only; prints CREATE POLICY / trigger statements to replay after the restore). Counts on scratch: 38 policies, 3 triggers (all on auth.users). The statement generator was run on scratch read-only for counts and one sample line; PROVEN in the local drill (9 Dec 2026, local stack, real migrations, synthetic data): after the CLI-style restore the empty target had 0 policies on auth/storage; after replaying managed-schema-objects.sql it had 32, with an identical md5 over every policy definition, and our 3 triggers on auth.users matched. The script prints the RLS flags as comments only, because the postgres login does not own auth/storage tables (ALTER TABLE failed with 'must be owner of table audit_log_entries' in the first attempt). Hosted-scratch replay: UNPROVEN.

## 2. How the repo's scripts compare to the official method
- scripts/backup-run.sh VERIFIED against the docs for flags: roles `--role-only`; schema; data `--use-copy --data-only`. It adds (not in the docs): one exported REPEATABLE READ snapshot so schema, data, counts, fingerprints and the Storage manifest agree; encryption (gpg AES256) with a .sha256; Storage files through the Storage API with size and sha256; a retry if a file changes during the copy. It runs the CLI's own pg_dump script in a Supabase postgres container with `--snapshot`; if the CLI's dry-run output changes shape it stops ("unexpected dump script").
- scripts/restore-backup.sh matches the docs' restore (single transaction, replica role for data) and adds platform-role filtering, row counts, per-table fingerprints and per-file checksums. It restores only into a NEW empty project and refuses protected refs.
- Not in the repo (checked): .github/workflows/nightly-backup.yml and docs/RESTORE.md, so no scheduled off-site backup is proven to exist.
- New in this branch: scripts/backup-storage-objects.py (separate Storage-API-only object backup with a checksum manifest; self-tested against a fake API: nested folders, more than one page, wrong count fails, an object changing mid-copy fails, key never printed) and scripts/backup-managed-schema-objects.sql.

## 3. Exact commands, run by Rhys on his own computer (Docker, Supabase CLI 2.40.7, psql, gpg, python3)
Set the connection string without writing it to history, and a passphrase Rhys keeps himself:
```
read -rs DB_URL        # paste the production session-pooler connection string, press Enter (nothing is shown)
read -rs BACKUP_SERVICE_KEY ; export BACKUP_SERVICE_KEY   # production service role key
export BACKUP_SUPABASE_URL='https://qngvemzbdsvtydkbplpo.supabase.co'
read -rs BACKUP_PASSPHRASE ; export BACKUP_PASSPHRASE
STAMP=$(date -u +%Y-%m-%dT%H%MZ); OUT=~/tolra-backup-$STAMP; mkdir -p "$OUT/storage"; chmod 700 "$OUT"
```
A. Database, official three commands, then the managed-schema objects (read-only):
```
supabase db dump --db-url "$DB_URL" -f "$OUT/roles.sql"  --role-only
supabase db dump --db-url "$DB_URL" -f "$OUT/schema.sql"
supabase db dump --db-url "$DB_URL" -f "$OUT/data.sql"   --use-copy --data-only
psql "$DB_URL" -X -At -f scripts/backup-managed-schema-objects.sql > "$OUT/managed-schema-objects.sql"
psql "$DB_URL" -X -At -f scripts/backup-counts.sql       > "$OUT/counts.tsv"
psql "$DB_URL" -X -At -f scripts/backup-fingerprints.sql > "$OUT/fingerprints.tsv"
```
(Alternative that gives one consistent snapshot of all of this plus Storage: `BACKUP_DB_URL="$DB_URL" scripts/backup-run.sh "$OUT-single"`; then add managed-schema-objects.sql as above, because backup-run.sh does not include it.)
B. Storage objects, API only:
```
python3 scripts/backup-storage-objects.py "$OUT/storage" --expect-count <N from the read-only count Rhys approves>
```
C. Seal and check (checksums, encrypted, then the plain folder is deleted):
```
( cd "$OUT" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS )
tar -C "$(dirname "$OUT")" -czf "$OUT.tar.gz" "$(basename "$OUT")"
gpg --batch --pinentry-mode loopback --passphrase-fd 0 --symmetric --cipher-algo AES256 -o "$OUT.tar.gz.gpg" "$OUT.tar.gz" <<< "$BACKUP_PASSPHRASE"
sha256sum "$OUT.tar.gz.gpg" > "$OUT.tar.gz.gpg.sha256"
gpg --batch --pinentry-mode loopback --passphrase-fd 0 --decrypt "$OUT.tar.gz.gpg" <<< "$BACKUP_PASSPHRASE" | tar -tz | wc -l   # lists; must equal the file count
```
Then copy the .gpg and .sha256 to two places Rhys controls (e.g. an encrypted drive and a private cloud folder he owns). NOT GitHub. Delete the plain folder and tar.gz. Record: UTC start and end time, sizes, object count, sha256 of the .gpg. Unset the variables when done.
All steps only READ production (pg_dump reads, Storage GETs). Time to run: UNPROVEN until the rehearsal gives a number for scratch; production will be longer.

## 4. Isolated scratch restore rehearsal (proves the method is usable BEFORE the production backup is relied on)
Source: scratch project zjibfowsuvudlizafgbs (synthetic ZZ data). Target: a NEW empty Supabase project created for this test (or the local stack from scripts/backup-restore-drill.sh on Rhys's machine, which needs no hosted project). Production ref qngvemzbdsvtydkbplpo is in PROTECTED_REFS so the restore script refuses it.
1. Run section 3 against scratch (same commands, scratch connection string and key).
2. Restore: `RESTORE_DB_URL=... RESTORE_SUPABASE_URL=... RESTORE_SERVICE_KEY=... PROTECTED_REFS='qngvemzbdsvtydkbplpo' scripts/restore-backup.sh <backup>` (the script decrypts, restores roles+schema+data in one transaction, checks counts, fingerprints and every file checksum).
3. Replay managed-schema-objects.sql on the target, then compare: policies on auth/storage (expect 38 on scratch), our triggers (3), RLS flags. Then prove one access rule works: as a signed-in non-admin test user a read of another company's file is refused.
4. Write down: start/end times, backup size, restore time, any statement the restore had to skip (the script prints them), pass or fail per check.
PASS means: counts equal, fingerprints equal, every file checksum equal, 38/3 managed objects present, one access rule proved. Anything else is FAIL and is reported as it is.

## 5. Gates
- No production SQL until: the rehearsal PASSED, a fresh production backup (section 3) exists, was sealed, checksum-verified, and stored in two places, and Rhys says yes to the SQL step. p187 and p196 (and so p191, p193) need the Storage copy specifically.
- If this cannot be done tonight: keep the secure hotfix and defer the database release (ChatGPT's rule).
- Restore of production, if ever needed, is into a NEW project and a separate decision by Rhys; never in place.

## 6. Local drill evidence (scripts/backup-restore-drill.sh with the managed-schema step, 9 Dec 2026; local Supabase stack, real migrations, synthetic data; NOT hosted scratch, NOT production)
Whole run 54 s (seed, backup, restore into an empty second local project, checks). Backup 748 KB encrypted, 123 tables, 33 to 35 stored files. Row counts equal (123 tables); fingerprints equal (123 tables, 9 money totals); every stored file read back with an identical sha256; the restored drawing PDF and PNG opened byte-identical; the restored user signed in; auth v2.179.0 and storage 1.26.5 matched the target; managed-schema objects: 0 before replay, 32 policies (identical definitions) and 3 triggers after. The 54 s says nothing about production size or time. pg_dump warns about circular foreign keys on the data-only dump; the restore handles it (triggers off for the data load).

## 7. Hosted scratch replay through the Supabase tools (9 Dec 2026, scratch zjibfowsuvudlizafgbs only; Rhys approved; no CLI, no production)
One atomic DO block on scratch: record md5+count of every policy on auth/storage and every one of our triggers on auth/storage; generate the CREATE statements (same query as scripts/backup-managed-schema-objects.sql) and matching DROPs; DROP them all (checked: 0 policies left); replay the generated statements; compare; then RAISE EXCEPTION so everything is rolled back. Result line: generated 38 policies, 3 triggers; policies before md5 43728169e1932908407ad27640f705d8 n=38, after replay the same md5 n=38, equal; triggers before 71f3f50d17fed692793791d8d3205148 n=3, after the same, equal. Afterwards scratch read back as 38 policies and 3 triggers (rolled back, unchanged); storage.objects 13 (inbound-email-attachments 5, job-drawings 3, job-photos 2, org-logos 1, quote-attachments 2).
PROVEN: the generator's statements are valid and reproduce all 38 policies and 3 triggers exactly on the hosted scratch project, with the postgres role the tools use.
UNPROVEN (needs Rhys's computer): the CLI dump of scratch, a restore into a fresh project and its timing, the Storage-API script against real Storage, hosted checksum comparison of files, custom role passwords.
