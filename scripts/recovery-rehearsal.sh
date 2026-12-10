#!/usr/bin/env bash
# Backup -> restore into a disposable Supabase on THIS machine -> verify. Read-only on the source. Never writes to a hosted project.
# Run by the "recovery-rehearsal" job of .github/workflows/ci.yml (manual dispatch only) or locally with RECOVERY_MODE=local.
#
#   RECOVERY_MODE            scratch | production | local   (what the source is; each mode refuses any other project)
#   RECOVERY_DB_URL          source database, SESSION POOLER string (host *.pooler.supabase.com, port 5432); local: the test stack
#   RECOVERY_SUPABASE_URL    source API, https://<ref>.supabase.co (scratch/production use the fixed ref; local: http://127.0.0.1:54321)
#   RECOVERY_SERVICE_KEY     source service key (read-only use: Auth/Storage version lookup, Storage file downloads)
#   RECOVERY_PASSPHRASE      encrypts the backup file (AES-256); the person who owns the backup keeps a copy
#   RECOVERY_CONFIRM         production only: must be exactly BACKUP-PRODUCTION-READ-ONLY
#   RECOVERY_OUT             directory for the encrypted backup (default: a temp dir). Only the .gpg and its .sha256 are kept.
#
# Nothing here prints a connection string, key, passphrase, e-mail address or row value. The plain files live in a temp dir
# that is deleted on exit; the disposable target is stopped and its volumes removed on exit.
set -euo pipefail
cd "$(dirname "$0")/.."
SCRATCH_REF=zjibfowsuvudlizafgbs; PROD_REF=qngvemzbdsvtydkbplpo; LEGACY_REF=qtgqliczvyyrkibvxfqv
MODE="${RECOVERY_MODE:?RECOVERY_MODE must be scratch, production or local}"
for v in RECOVERY_DB_URL RECOVERY_SUPABASE_URL RECOVERY_SERVICE_KEY RECOVERY_PASSPHRASE; do
  [[ -n "${!v:-}" ]] || { echo "[FAIL] $v is not set (save it as a secret of the matching GitHub environment; see docs/release/BACKUP_AND_RESTORE_PROCEDURE.md section 8)" >&2; exit 1; }
done
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then   # keep every secret, and the password inside the connection string, out of the log
  for v in RECOVERY_DB_URL RECOVERY_SERVICE_KEY RECOVERY_PASSPHRASE; do echo "::add-mask::${!v}"; done
  pw="${RECOVERY_DB_URL#*://*:}"; pw="${pw%%@*}"; [[ -z "$pw" ]] || echo "::add-mask::$pw"
fi
fail() { echo "[FAIL] $*" >&2; exit 1; }
only_ref() {   # $1 = the one project ref this mode may touch
  [[ "$RECOVERY_SUPABASE_URL" == "https://$1.supabase.co" ]] || fail "the API address is not the $MODE project"
  [[ "$RECOVERY_DB_URL" == *"postgres.$1:"* && "$RECOVERY_DB_URL" == *".pooler.supabase.com:5432/"* ]] || fail "the database string is not the $MODE project's session pooler (port 5432)"
  for other in $SCRATCH_REF $PROD_REF $LEGACY_REF; do
    [[ "$other" == "$1" ]] && continue
    [[ "$RECOVERY_DB_URL$RECOVERY_SUPABASE_URL" != *"$other"* ]] || fail "a value names a different project than $MODE"
  done
}
case "$MODE" in
  scratch)    only_ref "$SCRATCH_REF" ;;
  production) only_ref "$PROD_REF"
              [[ "${RECOVERY_CONFIRM:-}" == "BACKUP-PRODUCTION-READ-ONLY" ]] || fail "production needs RECOVERY_CONFIRM=BACKUP-PRODUCTION-READ-ONLY" ;;
  local)      [[ "$RECOVERY_SUPABASE_URL" == http://127.0.0.1:* && "$RECOVERY_DB_URL" == postgresql://*@127.0.0.1:* ]] || fail "local mode needs the local test stack" ;;
  *)          fail "RECOVERY_MODE must be scratch, production or local" ;;
esac
SUPABASE="${SUPABASE_BIN:-supabase}"
EXCLUDE="studio,realtime,edge-runtime,logflare,vector,imgproxy,supavisor,postgres-meta"
WORK="$(mktemp -d)"; TARGET="$WORK/target"; OUT="${RECOVERY_OUT:-$WORK/out}"; mkdir -p "$TARGET/supabase" "$OUT"
T0=$(date +%s); ROWS=()
note() { local line="$*"; echo "$line"; ROWS+=("$line"); }
summary() { [[ -z "${GITHUB_STEP_SUMMARY:-}" ]] || { echo "### Recovery rehearsal ($MODE)"; printf '%s\n' "${ROWS[@]}" | sed 's/^/- /'; } >> "$GITHUB_STEP_SUMMARY"; }
cleanup() { (cd "$TARGET" && "$SUPABASE" stop --no-backup > /dev/null 2>&1) || true; rm -rf "$WORK/src" "$TARGET" "$WORK/plain"; summary; }
trap cleanup EXIT
now() { date +%s; }

# 1. BACKUP (read-only). One snapshot: roles, schema, data (supabase db dump), counts, fingerprints, Auth/Storage versions, every stored file with sha256.
S=$(now)
echo "[backup] $MODE source, encrypted on this machine"
BACKUP_DB_URL="$RECOVERY_DB_URL" BACKUP_PASSPHRASE="$RECOVERY_PASSPHRASE" BACKUP_SUPABASE_URL="$RECOVERY_SUPABASE_URL" \
  BACKUP_SERVICE_KEY="$RECOVERY_SERVICE_KEY" scripts/backup-run.sh "$OUT"
FILE="$(ls "$OUT"/tolra-backup-*.tar.gz.gpg | tail -1)"
note "backup: $(( $(now) - S )) s, $(du -h "$FILE" | cut -f1) encrypted, sha256 $(sha256sum "$FILE" | cut -c1-16)..."
mkdir -p "$WORK/plain"
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 --decrypt "$FILE" <<< "$RECOVERY_PASSPHRASE" | tar -C "$WORK/plain" -xz
BK="$(find "$WORK/plain" -mindepth 1 -maxdepth 1 -type d -name 'tolra-backup-*' | head -1)"
[[ -n "$BK" ]] || fail "the backup does not decrypt to a Tolra backup"

# 2. Independent Storage listing and download through the Storage API only (a second reading, not the one inside the backup).
S=$(now)
mkdir -p "$WORK/src"
BACKUP_SUPABASE_URL="$RECOVERY_SUPABASE_URL" BACKUP_SERVICE_KEY="$RECOVERY_SERVICE_KEY" python3 scripts/backup-storage-objects.py "$WORK/src" > "$WORK/storage-script.log" 2>&1 \
  || { tail -5 "$WORK/storage-script.log" >&2; fail "the Storage-API backup script failed"; }
SCRIPT_OBJECTS="$(wc -l < "$WORK/src/manifest.tsv")"
note "storage script: $SCRIPT_OBJECTS objects listed and downloaded in $(( $(now) - S )) s"

# Backup-only (Rhys waived the restore rehearsal): stop here. The backup is taken and encrypted, and the independent Storage download is compared
# with the backup's own file list. No restore target is started and nothing else runs.
if [[ "${RECOVERY_BACKUP_ONLY:-}" == "true" ]]; then
  cut -f1,2,4 "$BK/storage/files.tsv" | sort > "$WORK/files.backup"; cut -f1,2,4 "$WORK/src/manifest.tsv" | sort > "$WORK/files.script"
  diff -q "$WORK/files.backup" "$WORK/files.script" > /dev/null || fail "the Storage-API script and the backup disagree on the stored files (bucket, path, sha256)"
  note "storage: $(wc -l < "$WORK/files.backup") stored files; the independent Storage-API download and the backup's copy have identical bucket, path and sha256 for every file"
  note "BACKUP ONLY: restore was not run (waived, so restore is untested). Plain files are deleted on exit; only the encrypted backup remains."
  echo "[backup only ok: $MODE]"; exit 0
fi

# 3. Disposable target: an EMPTY Supabase on this machine, on the Auth and Storage versions the backup recorded.
S=$(now)
sed -e 's/^project_id = .*/project_id = "tolra-recovery-target"/' -e 's/= 543\([0-9][0-9]\)$/= 553\1/' supabase/config.toml > "$TARGET/supabase/config.toml"   # ports 553xx: never collides with a local stack on 543xx
mkdir -p "$TARGET/supabase/.temp"
printf '%s' "v$(cat "$BK/auth-version" | tr -d 'v')" > "$TARGET/supabase/.temp/gotrue-version"
printf '%s' "v$(cat "$BK/storage-version" | tr -d 'v')" > "$TARGET/supabase/.temp/storage-version"
(cd "$TARGET" && "$SUPABASE" start -x "$EXCLUDE" > /dev/null)
eval "$(cd "$TARGET" && "$SUPABASE" status -o env 2>/dev/null | sed 's/^/TARGET_/')"
[[ "$TARGET_API_URL" == http://127.0.0.1:* && "$TARGET_DB_URL" == postgresql://*@127.0.0.1:* ]] || fail "unexpected target address"
for svc in auth storage; do
  want="$(tr -d 'v[:space:]' < "$BK/$svc-version")"
  if [[ $svc == auth ]]; then live="$(curl -fsS "$TARGET_API_URL/auth/v1/health" -H "apikey: $TARGET_ANON_KEY" | jq -r .version)"
  else live="$(curl -fsS "$TARGET_API_URL/storage/v1/version" -H "apikey: $TARGET_SERVICE_ROLE_KEY" -H "Authorization: Bearer $TARGET_SERVICE_ROLE_KEY" | tr -d '[:space:]')"; fi
  [[ "$want" == "${live#v}" ]] || fail "the target runs $svc ${live} but the backup recorded $want (version pin not applied)"
done
note "target: empty disposable Supabase on the backup's Auth $(cat "$BK/auth-version") and Storage $(cat "$BK/storage-version"), up in $(( $(now) - S )) s"

# 4. RESTORE: roles + schema + data in one transaction, then row counts, per-table fingerprints, and every stored file uploaded and downloaded back with its sha256.
S=$(now)
RESTORE_DB_URL="$TARGET_DB_URL" BACKUP_PASSPHRASE="$RECOVERY_PASSPHRASE" PROTECTED_REFS="$PROD_REF $LEGACY_REF $SCRATCH_REF" \
  RESTORE_SUPABASE_URL="$TARGET_API_URL" RESTORE_SERVICE_KEY="$TARGET_SERVICE_ROLE_KEY" REQUIRE_FINGERPRINTS=1 scripts/restore-backup.sh "$FILE" > "$WORK/restore.log" 2>&1 \
  || { tail -12 "$WORK/restore.log" >&2; fail "restore failed"; }
grep -E '^\[(ok|restore|counts|fingerprints|files|data|roles)' "$WORK/restore.log" | sed 's/^/    /' || true
note "restore: $(( $(now) - S )) s; row counts, per-table fingerprints and every file checksum equal (restore-backup.sh checks all three)"

# 5. Our policies and triggers inside auth/storage are NOT in the CLI dump: generate from the source, replay on the target, compare.
psql "$RECOVERY_DB_URL" -X -At -f scripts/backup-managed-schema-objects.sql > "$WORK/managed.sql"
psql "$TARGET_DB_URL" -X -q -v ON_ERROR_STOP=1 -f "$WORK/managed.sql" > /dev/null
q="select md5(coalesce(string_agg(policyname||tablename||cmd||permissive||coalesce(qual,'')||coalesce(with_check,''), '|' order by schemaname,tablename,policyname),'')), count(*) from pg_policies where schemaname in ('auth','storage')"
t="select md5(coalesce(string_agg(c.relname||t.tgname||p.proname, '|' order by c.relname,t.tgname),'')), count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace join pg_proc p on p.oid=t.tgfoid where not t.tgisinternal and n.nspname in ('auth','storage')"
sp="$(psql "$RECOVERY_DB_URL" -X -At -c "$q")"; tp="$(psql "$TARGET_DB_URL" -X -At -c "$q")"
st="$(psql "$RECOVERY_DB_URL" -X -At -c "$t")"; tt="$(psql "$TARGET_DB_URL" -X -At -c "$t")"
[[ "$sp" == "$tp" ]] || fail "policies on auth/storage differ after replay (source ${sp#*|}, target ${tp#*|})"
[[ "$st" == "$tt" ]] || fail "triggers on auth/storage differ after replay (source ${st#*|}, target ${tt#*|})"
note "managed schema: ${sp#*|} policies and ${st#*|} triggers on auth/storage replayed, identical fingerprint to the source"

# 6. Permissions: table grants, RLS flags, public policies, triggers, functions (body CR-neutral), schema privileges and app-role attributes, source vs restored.
psql "$RECOVERY_DB_URL" -X -At -F $'\t' -f scripts/recovery-verify.sql > "$WORK/perm.src"
psql "$TARGET_DB_URL" -X -At -F $'\t' -f scripts/recovery-verify.sql > "$WORK/perm.dst"
if ! diff -u "$WORK/perm.src" "$WORK/perm.dst" > "$WORK/perm.diff"; then
  echo "differences (name, md5, count):" >&2; grep -E '^[-+][a-z]' "$WORK/perm.diff" >&2
  # Which functions differ, and in which part (names and short hashes only, never a body or value).
  fq="select p.oid::regprocedure::text, p.prosecdef::text, md5(coalesce(coalesce(p.proacl, acldefault('f'::"char", p.proowner))::text,'')), md5(coalesce(p.proconfig::text,'')), md5(coalesce((select string_agg(l, E'\\n' order by n) from unnest(string_to_array(replace(p.prosrc, E'\\r', ''), E'\\n')) with ordinality t(l, n) where l !~ '^--'),'')), md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1"
  psql "$RECOVERY_DB_URL" -X -At -F $'\t' -c "$fq" > "$WORK/fn.src"; psql "$TARGET_DB_URL" -X -At -F $'\t' -c "$fq" > "$WORK/fn.dst"
  echo "functions that differ (signature: parts that differ; hashes are short): up to 25 of $(diff "$WORK/fn.src" "$WORK/fn.dst" | grep -c '^<')" >&2
  for f in "_session_membership()" "accept_quote(uuid,text,date,uuid[])" "actor_stamp()"; do   # ACL strings are role names and letters only
    for side in "$RECOVERY_DB_URL" "$TARGET_DB_URL"; do psql "$side" -X -At -c "select '  acl of $f: ' || coalesce(proacl::text,'NULL') from pg_proc where oid = '$f'::regprocedure" >&2; done
  done
  awk -F'\t' 'NR==FNR{s[$1]=$0; next} ($1 in s){split(s[$1],a,"\t"); d=""; if(a[2]!=$2)d=d" secdef"; if(a[3]!=$3)d=d" acl("substr(a[3],1,6)"/"substr($3,1,6)")"; if(a[4]!=$4)d=d" config"; if(a[5]!=$5)d=d" body-cr-neutral"; if(a[6]!=$6 && a[5]==$5)d=d" body-only-CR"; if(d!="")print $1":"d; next} {print $1": missing on the restored copy"}' "$WORK/fn.src" "$WORK/fn.dst" | head -25 >&2
  # Tables: which table and which part (ACL text with role names only, RLS flags). Function bodies: a short diff of the differing function (source code is in the repo).
  tq="select c.relname, c.relkind::text, coalesce(coalesce(c.relacl, acldefault((case c.relkind when 'S' then 's' else 'r' end)::"char", c.relowner))::text,'NULL'), c.relrowsecurity::text, c.relforcerowsecurity::text from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p','v','m','S') order by 1"
  psql "$RECOVERY_DB_URL" -X -At -F $'\t' -c "$tq" > "$WORK/tb.src"; psql "$TARGET_DB_URL" -X -At -F $'\t' -c "$tq" > "$WORK/tb.dst"
  echo "tables that differ (source line < / restored line >), up to 12:" >&2
  diff "$WORK/tb.src" "$WORK/tb.dst" | grep '^[<>]' | cut -c1-260 | head -12 >&2 || true
  while IFS= read -r f; do
    [[ -n "$f" ]] || continue
    echo "body of $f, source < / restored >:" >&2
    diff <(psql "$RECOVERY_DB_URL" -X -At -c "select replace(prosrc, E'\\r','') from pg_proc where oid='$f'::regprocedure") <(psql "$TARGET_DB_URL" -X -At -c "select replace(prosrc, E'\\r','') from pg_proc where oid='$f'::regprocedure") | head -16 | cut -c1-200 >&2 || true
  done < <(awk -F'\t' 'NR==FNR{s[$1]=$5; next} ($1 in s) && s[$1]!=$5{print $1}' "$WORK/fn.src" "$WORK/fn.dst" | head -2)
  fail "permissions, policies, triggers or functions differ between the source and the restored copy"; fi
dropped="$(psql "$RECOVERY_DB_URL" -X -At -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and replace(p.prosrc, E'\\r', '') ~ '(^|\n)--'")"
note "dump limitation: supabase db dump deletes lines that start with -- (comments); $dropped public function(s) had such a line inside the body, compared without them"
note "permissions: $(wc -l < "$WORK/perm.src") fingerprints equal (table grants and RLS flags, column grants, $(awk -F'\t' '$1=="public_policies"{print $3}' "$WORK/perm.src") public policies, $(awk -F'\t' '$1=="public_triggers"{print $3}' "$WORK/perm.src") triggers, $(awk -F'\t' '$1=="public_functions"{print $3}' "$WORK/perm.src") functions, schema privileges, app roles, role settings)"

# 7. Storage: independent API listing == the backup's own file list (bucket, path, size, sha256); and the restored target holds the same bytes.
cut -f1,2,4 "$BK/storage/files.tsv" | sort > "$WORK/files.backup"
cut -f1,2,4 "$WORK/src/manifest.tsv" | sort > "$WORK/files.script"
if ! diff -q "$WORK/files.backup" "$WORK/files.script" > /dev/null; then fail "the Storage-API script and the backup disagree on the stored files (bucket, path, sha256)"; fi
note "storage: $(wc -l < "$WORK/files.backup") stored files; the independent Storage-API download and the backup's copy have identical bucket, path and sha256 for every file; restore re-downloaded each from the target with matching sha256"

# 8. The restored copy works as an app backend: RLS on, a restored login signs in, company isolation over the API, signed-out sees nothing, a signed-out session token is refused.
VERIFY_DB_URL="$TARGET_DB_URL" VERIFY_API_URL="$TARGET_API_URL" VERIFY_ANON_KEY="$TARGET_ANON_KEY" VERIFY_SERVICE_KEY="$TARGET_SERVICE_ROLE_KEY" scripts/restore-verify.sh > "$WORK/verify.log" 2>&1 \
  || { cat "$WORK/verify.log" >&2
       # Local mode only (synthetic data): the restored Auth service's own last lines. Never on scratch or production: the repository's logs are public.
       if [[ "$MODE" == local ]]; then docker logs supabase_auth_tolra-recovery-target --tail 12 2>&1 | cut -c1-400 >&2 || true; fi
       fail "the restored copy failed the isolation and sign-in checks"; }
while read -r l; do note "isolation: ${l#\[ok\] }"; done < <(grep '^\[ok\]' "$WORK/verify.log")
note "total: $(( $(now) - T0 )) s. Disposable target stopped and deleted; plain files deleted; only the encrypted backup remains in the output directory."
echo "[recovery rehearsal ok: $MODE]"
