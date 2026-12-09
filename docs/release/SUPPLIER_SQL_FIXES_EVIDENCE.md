# Supplier SQL fixes: evidence (p193 credit-note no_po flag, p196 rollback dependency guard, doc corrections)

Disposable PostgreSQL 16 only (port 54777, databases fix1..fix10), stub fixture with the REAL text of the prerequisite helper functions (harness: /tmp/sup-fix, from /tmp/sup-review). No hosted database, no production, no email, nothing pushed. Branch claude/supplier-sql-fixes on d6d95657. Not the scratch-project rehearsal.

## Changed files: git blob hashes (git hash-object), BEFORE (d6d95657) and AFTER
```
lib/supplier-bills/match.ts BEFORE b1fc618f6d129e0a807365ab54ac534060d2af30 AFTER 41c63de5161cc7c52dffce7c06ba98f3b086eb72
supabase/proposals/p193_supplier_bills.rehearsal.md BEFORE 8c2dc16b85ce0516f0392727d94e2fb23022f5f1 AFTER 19b361b250bd11b790da8302ccdd64a5793976b5
supabase/proposals/p193_supplier_bills.rollback.sql BEFORE 48cc94a90426822c3869e719f8e3d44a8e9c6f66 AFTER 0391ed73567eb87b51556a8dffbeb00b5725e710
supabase/proposals/p193_supplier_bills.sql BEFORE 6bd4323f66b1114991042b37b219606021e01c0e AFTER f44c9ac8e0b1abc741b0148c1ab2151caba20b4f
supabase/proposals/p196_filed_documents.rehearsal.md BEFORE 34030377b26a16ebf8b9e0c471c41f02ce105e23 AFTER a92ee0ea289befcaabd0f18f79e542439aa37377
supabase/proposals/p196_filed_documents.rollback.sql BEFORE f3926a7911859c69a3db7dc57321f93e0b31cf62 AFTER 16fc83bddf8dce35975f1a5d5b88f07d4ff67105
tests/postgres/supplier-side.test.mjs BEFORE 2a197cddf9a0c4bd9bc9d0f98ef240bd2b80ae6b AFTER 8b892a7e3825bedacc617d9deed25cfb615937c4
tests/unit/supplier-bills-sql-193.test.ts BEFORE 1aa4b01768c78a1c222dff3ef8efd3f1944d1e2c AFTER c89adaeca202ef4a14f39933082e063ab7f94246
tests/unit/supplier-bills.test.ts BEFORE aad88a36c12e873f5b81f6f848a80b47b92f8423 AFTER bd874a7fa3c8da6c49c8063b39ca5afbebffeb53
```

## 1. The fix (p193 supplier_bill_flags)
Added before the bill branch: `IF p_kind = 'credit' AND p_po IS NULL AND p_credits IS NULL THEN v_flags := v_flags || 'no_po'`. Signatures unchanged. approve_supplier_bill already treats no_po as blocking (needs_reason). The TypeScript mirror lib/supplier-bills/match.ts and its tests changed the same way (the TS tests could not be run here: no node_modules; UNPROVEN).

## 2. Behaviour tests (t_credit.sql, fresh DB with p196, p191, p193 applied and the p196 and p191 harness cases run first): 23 PASS, 0 FAIL
```
==== no_po for unreferenced supplier credit notes
PASS Z0 book 6 Bar on PO-A6  => OK {"lines": 1, "grn_no": "GRN-0007", "repeat": false, "po_status": "partial_received", "goods_receipt_id": "c1cde982-a6cb-4bd8-8c8d-2ad027a45ee1"}
PASS A1 credit note with NO PO and NO bill: entered with flag no_po  => OK {"flags": ["no_po"], "repeat": false, "status": "entered", "supplier_bill_id": "fa78f250-298b-46e5-9dbc-9544111a6819"}
PASS A1b stored match_flags on the row  => OK {no_po}
PASS A2 approve with NO reason (NULL) REFUSED needs_reason  => ERR 22023 needs_reason | This bill does not match (no_po): say why it should be approved anyway
PASS A2b approve with blank reason REFUSED needs_reason  => ERR 22023 needs_reason | This bill does not match (no_po): say why it should be approved anyway
PASS A2c admin also refused with no reason  => ERR 22023 needs_reason | This bill does not match (no_po): say why it should be approved anyway
PASS A2d reason of 2 chars refused bad_reason  => ERR 22023 bad_reason | The reason must be 3 to 500 characters
PASS A2e still entered after refusals  => OK entered
PASS A2f workshop cannot approve even with a reason  => ERR 42501  | Not permitted
PASS B1 approve WITH explicit reason: approved, approved_anyway true, flags no_po  => OK {"flags": ["no_po"], "status": "approved", "approved_anyway": true, "supplier_bill_id": "fa78f250-298b-46e5-9dbc-9544111a6819"}
-- the bill row (the reason is stored here, append-only):
ROW status=approved approved_flags={no_po} approve_reason=Goodwill credit agreed by phone with supplier approved_by=true approved_at=true
-- the audit row (full):
AUDIT supplier_bill.enter entity=supplier_bills new_data={"kind": "credit", "flags": ["no_po"], "lines": 0, "status": "entered", "credits_bill_id": null, "inbound_email_id": null, "purchase_order_id": null} metadata={"source": "supplier_bills_function"} actor=a2000000-0000-4000-8000-000000000002
AUDIT supplier_bill.approve entity=supplier_bills new_data={"kind": "credit", "flags": ["no_po"], "status": "approved", "approved_anyway": true, "purchase_order_id": null, "without_line_match": false} metadata={"source": "supplier_bills_function"} actor=a2000000-0000-4000-8000-000000000002
AUDIT-LEAK-CHECK rows=2 leaking(amounts/ref/name/reason text)=0
AUDIT-KEYS approved_anyway,credits_bill_id,flags,inbound_email_id,kind,lines,purchase_order_id,status,without_line_match
PASS B2 audit says approved_anyway=true and flags no_po  => true ["no_po"]
PASS B3 approved credit cannot be edited (append_only)  => ERR 42501 append_only | A supplier bill only moves forward (entered, approved or rejected, voi
PASS C0 bill with PO, 6 Bar @4.00  => OK {"flags": [], "repeat": false, "status": "entered", "supplier_bill_id": "004d7c1b-74f6-42ee-bed3-e8e6fcd6201a"}
PASS C0b approve bill with no reason (unchanged)  => OK {"flags": [], "status": "approved", "approved_anyway": false, "supplier_bill_id": "004d7c1b-74f6-42ee-bed3-e8e6fcd6201a"}
PASS C1 credit linked to the ORIGINAL BILL only (no PO typed): no flag  => OK {"flags": [], "repeat": false, "status": "entered", "supplier_bill_id": "0c9940ba-76b2-41c8-a00f-d6dc1c2ca698"}
PASS C1b approve it with NO reason: works as before  => OK {"flags": [], "status": "approved", "approved_anyway": false, "supplier_bill_id": "0c9940ba-76b2-41c8-a00f-d6dc1c2ca698"}
PASS C2 credit linked to the PO only (no bill): no flag  => OK {"flags": [], "repeat": false, "status": "entered", "supplier_bill_id": "9dc4b3be-9d96-47db-adaf-76d3e9f91d0d"}
PASS C2b approve it with NO reason: works as before  => OK {"flags": [], "status": "approved", "approved_anyway": false, "supplier_bill_id": "9dc4b3be-9d96-47db-adaf-76d3e9f91d0d"}
PASS C3 credit linked to BOTH PO and bill: no flag  => OK {"flags": [], "repeat": false, "status": "entered", "supplier_bill_id": "6f6456b6-5956-4ead-9992-65a535caa711"}
PASS C4 a credit that really over-credits is still flagged over_credited (no regression)  => OK {"flags": ["over_credited"], "repeat": false, "status": "entered", "supplier_bill_id": "6bfee465-d7aa-4cee-a670-6a49e75ce0ca"}
PASS D1 bill with no PO still no_po  => OK {"flags": ["no_po"], "repeat": false, "status": "entered", "supplier_bill_id": "c40a3299-eaf1-40d0-b5b6-bb5a9882d86e"}
PASS D2 no-PO bill approve with no reason refused  => ERR 22023 needs_reason | This bill does not match (no_po): say why it should be approved anyway
PASS D3 matching bill with PO: no flags  => OK {"flags": [], "repeat": false, "status": "entered", "supplier_bill_id": "6088a7ef-07f3-4ae4-8e27-677d6f376e9d"}
FLAGS-BY-BILL CN-FREE kind=credit flags={no_po}
FLAGS-BY-BILL INV-L1 kind=bill flags={}
FLAGS-BY-BILL CN-BILL kind=credit flags={}
FLAGS-BY-BILL CN-PO kind=credit flags={}
FLAGS-BY-BILL CN-BOTH kind=credit flags={}
FLAGS-BY-BILL CN-OVER kind=credit flags={over_credited}
FLAGS-BY-BILL INV-NOPO kind=bill flags={no_po}
FLAGS-BY-BILL INV-OK2 kind=bill flags={}
```

### 2d/2c differential: supplier_bill_flags old function v new, same data (matrix_fixold.txt v matrix_fixnew.txt)
```
M01 bill no po          {no_po}
M02 bill po matching    {no_receipt}
M03 credit po only      {over_credited}
M04 credit bill only    {}
M05 credit po+bill      {over_credited}
M06 credit bill(no-PO bill) only {}
M07 credit NEITHER no lines {no_po}
M08 credit NEITHER with unlinked line {no_po}
M09 credit po only over-credit {over_credited}
M10 credit bill only over-credit {over_credited}
M11 credit NEITHER total_differs {no_po,total_differs}
M12 bill po price off   {no_receipt,price_differs}
M13 bill po no lines    {no_line_match}
--- diff old new (only the three credit-with-nothing rows differ):
7,8c7,8
< M07 credit NEITHER no lines {}
< M08 credit NEITHER with unlinked line {}
---
> M07 credit NEITHER no lines {no_po}
> M08 credit NEITHER with unlinked line {no_po}
11c11
< M11 credit NEITHER total_differs {total_differs}
---
> M11 credit NEITHER total_differs {no_po,total_differs}
```

### Earlier harness cases re-run on the revised files (p196 39 PASS; p191 32 PASS + 1 known stub-only FAIL G09; p193 46 PASS, identical case list to the earlier run)
```
t_p196: PASS=39 FAIL=0
t_p191: PASS=32 FAIL=1
FAIL G09 direct UPDATE of purchase_orders.status by office: no grant/RLS write  => OK 
t_p193: PASS=46 FAIL=0
```
G09 (direct UPDATE of purchase_orders.status by office returns OK) fails on the stub only: the stub grants UPDATE on purchase_orders; it was recorded in the earlier harness too and is not a property of the proposals.

### Cross-company and role checks on the unreferenced credit (t_xco.sql): 14 PASS
```
PASS X0 office A enters a 2nd unreferenced credit  => OK {"flags": ["no_po"], "repeat": false, "status": "entered", "supplier_bill_id": "c0d955ed-f12e-42f7-9ccb-bc8135e185c8"}
PASS X1 company B admin approve (with reason) of A credit: P0002  => ERR P0002  | Supplier bill not found
PASS X2 company B office reject A credit: P0002  => ERR P0002  | Supplier bill not found
PASS X3 company B void A credit: P0002  => ERR P0002  | Supplier bill not found
PASS X4 company B void_with_credits A bill: P0002  => ERR P0002  | Supplier bill not found
PASS X5 company B reads 0 bills and 0 lines  => OK 0 0
PASS X6 company B credit naming A bill: refused bad_credit_link  => ERR 22023 bad_credit_link | A credit note can only name a live bill from the same supplier, on the
PASS X7 company B credit with NO PO/bill in B is its own: B has switch? (B enters own unreferenced credit)  => OK {"flags": ["no_po"], "repeat": false, "status": "entered", "supplier_bill_id": "9879bf36-b994-442c-9b41-aa00a1d1e800
PASS X8 viewer A approve with reason refused  => ERR 42501  | Not permitted
PASS X9 anon approve: no EXECUTE  => ERR 42501  | permission denied for function approve_supplier_bill
PASS X10 read-only support session approve refused  => ERR 42501  | Not permitted
PASS X11 workshop enter refused  => ERR 42501  | Not permitted
PASS X12 CN-FREE2 still entered (nothing above changed it)  => OK entered
PASS X13 internal flags fn not callable by authenticated  => ERR 42501  | permission denied for function supplier_bill_flags
```

## 3. p196 rollback dependency guard and 5. lifecycle on empty DBs
```
== baseline (stub only)
inventory[fix5] lines=57 md5=e489d23128c1
== apply p196, p191, p193
   [p196_filed_documents.sql on fix5] exit=0 
   [p191_goods_in.sql on fix5] exit=0 
   [p193_supplier_bills.sql on fix5] exit=0 
inventory[fix5] lines=215 md5=96742a1a9c65
== apply each a second time
   [p196_filed_documents.sql on fix5] exit=0 
   [p191_goods_in.sql on fix5] exit=0 
   [p193_supplier_bills.sql on fix5] exit=0 
inventory[fix5] lines=215 md5=96742a1a9c65
IDENTICAL after second apply (full inventory incl. function source md5, ACLs, triggers, policies, constraints, indexes)
== (item 3) p196 rollback with p193 installed and EMPTY (must refuse, change nothing)
   [p196_filed_documents.rollback.sql on fix5] exit=3 ERROR:  p196 rollback: p193 (supplier bills) is still installed and its supplier_bills table points at filed_documents; roll back p193 first (p193_supplier_bills.rollback.sql), then p191, then run this. Nothing was changed
inventory[fix5] lines=215 md5=96742a1a9c65
UNCHANGED: inventory identical before/after refused p196 rollback
   full message:
psql:/tmp/sup-fix/prop/p196_filed_documents.rollback.sql:53: ERROR:  p196 rollback: p193 (supplier bills) is still installed and its supplier_bills table points at filed_documents; roll back p193 first (p193_supplier_bills.rollback.sql), then p191, then run this. Nothing was changed
HINT:  rollback_p193_first
CONTEXT:  PL/pgSQL function inline_code_block line 12 at RAISE
== p196 rollback with only p191 (no p193) is allowed? check order: p193 rollback first
   [p193_supplier_bills.rollback.sql on fix5] exit=0 
inventory[fix5] lines=138 md5=202d0cb53ebd
== p196 rollback with p191 still installed (p191 does not reference filed_documents)
   (skipped in main order; tested below on fix5b)
   [p191_goods_in.rollback.sql on fix5] exit=0 
== p196 rollback now
   [p196_filed_documents.rollback.sql on fix5] exit=0 
inventory[fix5] lines=58 md5=70acca22a791
cmp: EOF on inv_base.txt after byte 4567, line 57
== second runs are no-ops
   [p193_supplier_bills.rollback.sql on fix5] exit=0 
   [p191_goods_in.rollback.sql on fix5] exit=0 
   [p196_filed_documents.rollback.sql on fix5] exit=0 
inventory[fix5] lines=58 md5=70acca22a791
cmp: EOF on inv_base.txt after byte 4567, line 57
== re-apply after rollback
   [p196_filed_documents.sql on fix5] exit=0 
   [p191_goods_in.sql on fix5] exit=0 
   [p193_supplier_bills.sql on fix5] exit=0 
inventory[fix5] lines=215 md5=96742a1a9c65
re-apply identical to first apply
```
The one line difference from the stub baseline after the full rollback is the empty filed-documents bucket, by design (p196 never deletes the bucket).
```
diff inv_base inv_after_all_rollbacks:
57a58
> BUCKET filed-documents
```

### p194 installed (stand-in jobs table) and a stand-in table with a foreign key to filed_documents (a p195 would be one)
```
   [p194_supplier_quotes.sql on fix5d] exit=0
   p196 rollback -> ERROR:  p196 rollback: p194 (supplier quotes) is still installed and its supplier_quotes table points at filed_documents; roll back p194 first (p194_supplier_quotes.rollback.sql), then run this. Nothing was changed
   HINT:  rollback_p194_first
   p194 case: UNCHANGED (inventory identical, 148 lines md5=758c351e9970)
   [p194_supplier_quotes.rollback.sql on fix5d] exit=0 ; then [p196_filed_documents.rollback.sql on fix5d] exit=0
   stand-in table zz_p195_like -> [p196_filed_documents.rollback.sql on fix5e] exit=3 ERROR:  p196 rollback: other table(s) still point at filed_documents (zz_p195_like): roll back the release that added them first (p193, p194 or p195). Nothing was changed ; inventory UNCHANGED
   p191 only (no p193), p196 rollback: exit=0
```
No p195 file exists in supabase/proposals (listing checked); no other file in p191 to p199 references filed_documents (grep: only p193 and p194 foreign keys and their functions).

## 5. Refusals with data present, then clean removal (s5b.sh; data from the earlier harness cases)
```
t_p196: PASS=39 FAIL=0
t_p191: PASS=32 FAIL=1
FAIL G09 direct UPDATE of purchase_orders.status by office: no grant/RLS write  => OK 
t_p193: PASS=46 FAIL=0
inventory[fix6] lines=215 md5=96742a1a9c65
== data present: bills + goods receipts + filed docs. rollbacks in order:
-- p196 rollback first (wrong order; bills exist) :
   [p196_filed_documents.rollback.sql on fix6] exit=3 ERROR:  p196 rollback: p193 (supplier bills) is still installed and its supplier_bills table points at filed_documents; roll back p193 first (p193_supplier_bills.rollback.sql), then p191, then run this. Nothing was changed
-- p193 rollback (bills exist):
   [p193_supplier_bills.rollback.sql on fix6] exit=3 ERROR:  p193 rollback: 6 supplier bill(s) or credit note(s) exist; this file never deletes records, so nothing was changed
-- p191 rollback while p193 still installed (goods receipts exist):
   [p191_goods_in.rollback.sql on fix6] exit=3 ERROR:  p191 rollback: p193 (supplier bills) is applied; roll back p193 first. Nothing was changed.
inventory[fix6] lines=215 md5=96742a1a9c65
UNCHANGED after 3 refused rollbacks
-- remove bills (superuser TRUNCATE, test only) then p193 rollback:
   [p193_supplier_bills.rollback.sql on fix6] exit=0 
-- p191 rollback (goods receipts exist):
   [p191_goods_in.rollback.sql on fix6] exit=3 ERROR:  p191 rollback: 7 goods receipt(s) exist; they exist nowhere else and this file never deletes records, so nothing was changed
-- receipts removed; p191 rollback:
   [p191_goods_in.rollback.sql on fix6] exit=0 
-- p196 rollback (filed document rows exist):
   [p196_filed_documents.rollback.sql on fix6] exit=3 ERROR:  p196 rollback: 3 filed document(s) exist; this file never deletes records, so nothing was changed
-- rows removed, objects in bucket remain:
   [p196_filed_documents.rollback.sql on fix6] exit=3 ERROR:  p196 rollback: the filed-documents bucket still holds files, so nothing was changed
-- empty; p196 rollback:
   [p196_filed_documents.rollback.sql on fix6] exit=0 
inventory[fix6] lines=58 md5=70acca22a791
57a58
> BUCKET filed-documents
```
(The superuser TRUNCATE and DELETE lines are test clean-up only; the rollback files never delete records.)

## 5. Concurrency and locking (2 to 3 simultaneous psql sessions, lock_timeout 10 s in the sessions)
### (i) two concurrent approvals of the same bill
```
== (i) two concurrent approvals of the SAME unreferenced credit note (no_po, reason given), 10 trials
trial 1: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
trial 2: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
trial 3: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
trial 4: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
trial 5: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
trial 6: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
trial 7: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
trial 8: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
trial 9: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
trial 10: approved_ok=1 refused_wrong_state=1 approve_audit_rows=1 final=approved
RESULT (i): exactly-one-winner trials=10, anomalies=0
sample session outputs of the last trial:
 {"sub":"a2000000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal1","email":"x@example.test"}
 S1 {"flags": ["no_po"], "status": "approved", "approved_anyway": true, "supplier_bill_id": "58060804-dd0f-416b-881f-52e33d149c3b"}
 {"sub":"a2000000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal1","email":"x@example.test"}
ERROR:  Only an entered bill can be approved
ERROR:  current transaction is aborted, commands ignored until end of transaction block
ERROR:  current transaction is aborted, commands ignored until end of transaction block
```
### (ii) concurrent goods receipts
```
== (ii) concurrent goods receipts get distinct numbers: 3 sessions at once, 5 rounds (+ 2 partial receipts on the same PO)
round 1: numbers=[GRN-0007 GRN-0008 GRN-0009 ] distinct=3 errors=0
round 2: numbers=[GRN-0010 GRN-0011 GRN-0012 ] distinct=3 errors=0
round 3: numbers=[GRN-0013 GRN-0014 GRN-0015 ] distinct=3 errors=0
round 4: numbers=[GRN-0016 GRN-0017 GRN-0018 ] distinct=3 errors=0
round 5: numbers=[GRN-0019 GRN-0020 GRN-0021 ] distinct=3 errors=0
-- two partial receipts on the SAME PO at once (qty 2 and qty 3), 3 rounds
same-PO round 1: numbers=[GRN-0022 GRN-0023 ] total_received=5.000 (expect 5) errors=0
same-PO round 2: numbers=[GRN-0024 GRN-0025 ] total_received=5.000 (expect 5) errors=0
same-PO round 3: numbers=[GRN-0026 GRN-0027 ] total_received=5.000 (expect 5) errors=0
-- uniqueness over the whole table:
grn_no rows=27 distinct=27
```
### (iii) rollback while another session holds an open transaction
```
== (iii-a) p193 rollback while another session has an UNCOMMITTED bill (txn held open 9s > lock_timeout 5s)
before: bills=0 receipts=6 filed_docs=2
S2 p193 rollback started (S1 txn open):
ERROR:  canceling statement due to lock timeout
   exit=3
   S2 waited 5.0s
 S1 entered {"flags": ["no_po"], "repeat": false, "status": "entered", "supplier_bill_id": "74c93e64-bba9-4548-ae3c-8addef3041c6"}
after S1 commit: bills=1 receipts=6 filed_docs=2
p193 objects still present: true approve fn=true
-- rollback again after S1 committed:
ERROR:  p193 rollback: 1 supplier bill(s) or credit note(s) exist; this file never deletes records, so nothing was changed
   exit=3
after: bills=1 receipts=6 filed_docs=2

== (iii-b) same, but S1 holds its open txn only 3s (< lock_timeout): rollback should WAIT, then see the committed bill and refuse
ERROR:  p193 rollback: 1 supplier bill(s) or credit note(s) exist; this file never deletes records, so nothing was changed
   exit=3
   S2 waited 2.0s
after: bills=1 receipts=6 filed_docs=2
p193 table still present: true

== (iii-c) p191 rollback (p193 absent) while another session has an UNCOMMITTED goods receipt, held 9s
before: receipts=0
ERROR:  canceling statement due to lock timeout
   exit=3
   S2 waited 5.0s
 S1 received {"lines": 1, "grn_no": "GRN-0001", "repeat": false, "po_status": "received", "goods_receipt_id": "50637d27-
after: receipts=1 table present=true
-- rollback again (receipt committed):
ERROR:  p191 rollback: 1 goods receipt(s) exist; they exist nowhere else and this file never deletes records, so nothing was changed
   exit=3

== (iii-d) p196 rollback while another session has an UNCOMMITTED filed document row, held 9s
before: filed=0
ERROR:  canceling statement due to lock timeout
   exit=3
   S2 waited 5.1s
after: filed=1 table present=true

== (iii-e) reverse: rollback holds its locks (test copy sleeps 4s before COMMIT); a session tries to enter a bill meanwhile
1
ERROR:  type "public.supplier_bills" does not exist
ERROR:  current transaction is aborted, commands ignored until end of transaction block
ERROR:  current transaction is aborted, commands ignored until end of transaction block
   S1 (enter during rollback) waited 2.6s
   exit=0
after: p193 table present=f
```
Result: the rollbacks take ACCESS EXCLUSIVE locks before counting. With another session's uncommitted bill, receipt or filed document they WAIT, and after the 5 s lock_timeout in the rollback file they fail with 'canceling statement due to lock timeout'; nothing is dropped and the row survives. If the other session commits within the 5 s, the rollback proceeds, counts the row and refuses. A session that tries to insert while a rollback holds its locks waits, then fails cleanly (the table is gone); no data existed, none was lost.
### (iv) approve v void on the same bill (20 + 20 + 30 trials)
```
pobill#18 start=V: approve_ok=0 void_ok=1 final=void approve_audit=0 void_audit=1 deadlocks=0 other_errors=0
pobill#19 start=A: approve_ok=1 void_ok=1 final=void approve_audit=1 void_audit=1 deadlocks=0 other_errors=0
pobill#20 start=V: approve_ok=0 void_ok=1 final=void approve_audit=0 void_audit=1 deadlocks=0 other_errors=0
RESULT (iv): consistent=40 anomalies=0 deadlocks=0 (approve won then void: 20; void first, approve refused: 20)
== (iv) approve vs void racing on the same bill: 20 unreferenced credit notes (approve with reason), alternating which starts first
credit#1 start=A: approve_ok=1 void_ok=1 final=void approve_audit=1 void_audit=1 deadlocks=0 other_errors=0
credit#2 start=V: approve_ok=0 void_ok=1 final=void approve_audit=0 void_audit=1 deadlocks=0 other_errors=0
credit#3 start=A: approve_ok=1 void_ok=1 final=void approve_audit=1 void_audit=1 deadlocks=0 other_errors=0
== (iv-c) tight race: no held transaction, both sessions launched at the same instant, 30 unreferenced credit notes
RESULT (iv-c): consistent=30 anomalies=0 (approve-then-void 14, void-then-approve-refused 16)
-- whole-table invariants after all races: approved-without-approve-audit / audit-without-row:
bills=70 void=70 approved=0 entered=0
void audit rows=70
```
Full per-trial lines for iv and iv-b are in oc_iv.txt (kept in /tmp/sup-fix); every one of the 40 shows final=void, void_audit=1, deadlocks=0, other_errors=0.
### (v) approve a bill v void the goods receipt it relies on (20 trials)
```
== (v) approve a PO bill vs void the goods receipt it relies on, tight race, 20 trials
trial 1: bill=entered grn_voided=t deadlocks=0 | ERROR:  This bill does not match (no_receipt): say why it should be approved anyway;
trial 2: bill=entered grn_voided=t deadlocks=0 | ERROR:  This bill does not match (no_receipt): say why it should be approved anyway;
trial 3: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 4: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 5: bill=entered grn_voided=t deadlocks=0 | ERROR:  This bill does not match (no_receipt): say why it should be approved anyway;
trial 6: bill=entered grn_voided=t deadlocks=0 | ERROR:  This bill does not match (no_receipt): say why it should be approved anyway;
trial 7: bill=entered grn_voided=t deadlocks=0 | ERROR:  This bill does not match (no_receipt): say why it should be approved anyway;
trial 8: bill=entered grn_voided=t deadlocks=0 | ERROR:  This bill does not match (no_receipt): say why it should be approved anyway;
trial 9: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 10: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 11: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 12: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 13: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 14: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 15: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 16: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 17: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 18: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 19: bill=approved grn_voided=f deadlocks=0 | ERROR:  Bills have been approved against these goods. Void or credit those bills first, then void the goods re;
trial 20: bill=entered grn_voided=t deadlocks=0 | ERROR:  This bill does not match (no_receipt): say why it should be approved anyway;
RESULT (v): safe=20 unsafe(approved on a voided receipt or deadlock)=0
```

## 4. Documentation drift (verified from the files)
```
p193 CREATE OR REPLACE FUNCTION count: 10 (guard x3 incl. goods_receipts_bills_guard, caller, flags, enter, approve, reject, void, void_with_credits)
p193 GRANT EXECUTE count: 5 (browser functions)
p193 CREATE TRIGGER count: 15 (one on goods_receipts)
p193 rollback: 10 DROP FUNCTION + 2 DROP TABLE + the zz_goods_receipts_bills_guard trigger = twelve objects plus a trigger (it said eleven)
pg_proc after apply on the DB: 10 p193 functions
```
Fixed: p193 header now lists void_supplier_bill_with_credits; p193 rollback comment says twelve objects (2 tables, 10 functions) plus the trigger; p193 rehearsal plan says 10 functions (5 for the browser), all five browser functions, 12 objects plus the trigger.
