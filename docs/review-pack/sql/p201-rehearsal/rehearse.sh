#!/bin/bash
# p201 rehearsal on a THROWAWAY local PostgreSQL 16 (stub schema of the prerequisites; nothing hosted is touched).
D=/tmp/pgrs
P="psql -h /tmp -p 54777 -X -q -v ON_ERROR_STOP=1"
run() { su postgres -c "$P -d $1 -f $2" 2>&1; }
one() { echo "$2" | su postgres -c "$P -d $1 -At" 2>&1; }
su postgres -c "dropdb -h /tmp -p 54777 --if-exists r1 2>/dev/null; createdb -h /tmp -p 54777 r1"
echo "== 1. prerequisite guard refuses on a database without 108/138/p184/p186"
run r1 $D/p201_quote_followup.sql | grep -E "ERROR" | head -1
echo "== 2. stub prerequisites, apply, apply again (idempotent)"
run r1 $D/stub.sql && echo stub-ok
run r1 $D/p201_quote_followup.sql && echo apply-1-ok
run r1 $D/p201_quote_followup.sql && echo apply-2-ok
echo "== 3. behaviour"
run r1 $D/behave.sql
echo "== 4. concurrency: 8 parallel drafts for one quote"
Q=$(one r1 "select id from quotes where quote_ref='QC'")
O=$(one r1 "select organization_id from quotes where quote_ref='QC'")
rm -f /tmp/conc_*.out
for i in 1 2 3 4 5 6 7 8; do (echo "select quote_followup_create_draft('$O','$Q','a@b.test',null,'s','b',null)->>'created'" | su postgres -c "$P -d r1 -At" > /tmp/conc_$i.out 2>&1) & done; wait
echo "calls that created a draft: $(cat /tmp/conc_*.out | grep -c '^true') (expect 1); drafts: $(one r1 "select count(*) from email_history where related_to_id='$Q'") (expect 1); tracking rows: $(one r1 "select count(*) from quote_followup_sends where quote_id='$Q'") (expect 1)"
echo "== 5. permissions and company isolation (row level security)"
run r1 $D/rls.sql
echo "== 6. rollback refuses while a send outcome is unknown, changing nothing"
run r1 $D/unresolved.sql
run r1 $D/p201_quote_followup.rollback.sql 2>&1 | grep -E "ERROR" | head -1
echo "objects still there after the refusal: $(one r1 "select to_regclass('public.quote_followup_sends') is not null")"
echo "== 7. after settling: rollback retires drafts, keeps sent history, removes objects, restores constraints"
one r1 "update email_history set status='failed' where status='unknown'" >/dev/null
run r1 $D/p201_quote_followup.rollback.sql && echo rollback-ok
run r1 $D/after_rollback.sql
echo "== 8. re-apply after rollback"
run r1 $D/p201_quote_followup.sql && echo reapply-ok
