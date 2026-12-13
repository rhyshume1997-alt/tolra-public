#!/usr/bin/env bash
# Go-live SQL rehearsal on a DISPOSABLE database only (CI job "golive-rehearsal", manual dispatch).
# Inputs: TEST_DATABASE_URL (the disposable Supabase from `npm run test:backend`: supabase/migrations 000-144 applied).
# Does: (1) brings it to production's pre-state with the post-144 releases up to 165, (2) static checks on every go-live file
# (paired rollback, 5s lock_timeout, $needs$ guard, rehearsal note), (3) applies 167 -> p183 -> p184 -> p186 -> p187 -> p188 -> p191 -> p192
# -> p196 -> p193 -> p194 -> p197 -> p198 one by one, stopping on the first failure and running THAT file's rollback,
# (4) rolls everything back in reverse order, (5) applies it all again.
# Must not: touch any hosted database. It refuses any URL that is not 127.0.0.1 / localhost.
set -uo pipefail

url="${TEST_DATABASE_URL:?TEST_DATABASE_URL is not set}"
case "$url" in postgresql://*@127.0.0.1:*|postgresql://*@localhost:*) ;; *) echo "REFUSED: not a local disposable database"; exit 2;; esac
psqlx() { psql "$url" -X -q -v ON_ERROR_STOP=1 "$@"; }

ORDER=(167 p183_rollouts_new_design p184_inbox_threading p186_inbound_email_record_links p187_inbound_email_attachments p188_office_mail_reply \
       p191_goods_in p192_material_certs p196_filed_documents p193_supplier_bills p194_supplier_quotes p197_quote_line_costing_hours p198_complaints)
RESULTS=()

fwd_file() { if [[ "$1" == 167 ]]; then echo supabase/release/167_roadmap_rollouts.release.sql; else echo "supabase/proposals/$1.sql"; fi; }
rb_file()  { if [[ "$1" == 167 ]]; then echo supabase/release/167_roadmap_rollouts.rollback.sql; else echo "supabase/proposals/$1.rollback.sql"; fi; }

echo "== 1. pre-state: post-144 releases up to 165 (what production already has)"
for n in 145 146 147 148 149 150 151 152 153 154 156 157 158 159 160 163 164 165; do
  f=$(ls supabase/release/${n}_*.release.sql | head -1)
  echo "-- apply $f"
  psqlx -f "$f" || { echo "PRE-STATE FAILED at $f"; exit 1; }
done

echo "== 2. static checks"
bad=0
for id in "${ORDER[@]}"; do
  [[ "$id" == 167 ]] && continue
  f=$(fwd_file "$id"); r=$(rb_file "$id"); n="supabase/proposals/$id.rehearsal.md"
  [[ -f "$f" && -f "$r" && -f "$n" ]] || { echo "MISSING file for $id (sql/rollback/rehearsal note)"; bad=1; continue; }
  grep -q "lock_timeout *= *'5s'" "$f" || { echo "$id: no 5s lock_timeout"; bad=1; }
  grep -q -E '(needs|guard)\$' "$f" || { echo "$id: no \$needs\$ guard"; bad=1; }
  echo "ok  $id"
done
[[ $bad == 0 ]] || { echo "STATIC CHECKS FAILED (reported, continuing so the apply result is also seen)"; STATIC_BAD=1; }

apply_all() {
  for id in "${ORDER[@]}"; do
    f=$(fwd_file "$id"); echo "== apply $id"
    if ! psqlx -f "$f"; then
      echo "FAILED at $id: running its rollback, then stopping"
      psqlx -f "$(rb_file "$id")" || echo "(its rollback also failed or refused)"
      RESULTS+=("$id: FAILED"); return 1
    fi
    RESULTS+=("$id: applied")
  done
}
rollback_all() {
  for ((i=${#ORDER[@]}-1; i>=0; i--)); do
    id="${ORDER[i]}"; echo "== rollback $id"
    psqlx -f "$(rb_file "$id")" || { RESULTS+=("$id: ROLLBACK FAILED"); return 1; }
    RESULTS+=("$id: rolled back")
  done
}

echo "== 3. apply in order"; apply_all || { printf '%s\n' "${RESULTS[@]}"; exit 1; }
echo "== 3b. verify 167"; [[ -f supabase/verify/roadmap_rollouts_167.sql ]] && psql "$url" -X -v ON_ERROR_STOP=1 -f supabase/verify/roadmap_rollouts_167.sql | tail -5
echo "== 4. roll back in reverse"; rollback_all || { printf '%s\n' "${RESULTS[@]}"; exit 1; }
echo "== 5. apply again after rollback"; RESULTS+=("--- second pass ---"); apply_all || { printf '%s\n' "${RESULTS[@]}"; exit 1; }

printf '%s\n' "${RESULTS[@]}"
[[ "${STATIC_BAD:-0}" == 0 ]] || { echo "FINISHED: SQL applied and rolled back, but static checks reported problems above"; exit 1; }
echo "GOLIVE REHEARSAL PASSED on a disposable database (not production)"
