# p207 rehearsal record (a payment above what an invoice owes)

Status: **rehearsed on local databases only.** Not applied anywhere hosted.

## What p207 does
See the header of `p207_invoice_overpayment.sql`. It adds one function, `record_invoice_overpayment`. No table, column, check, policy or row changes, and `record_invoice_payment` keeps its exact text.

## Proof so far
`tests/db/invoice-overpayment-207.test.ts` runs in `npm run test:db`, in transactions that are rolled back. It covers the credit it leaves, applying, refunding and reversing it, one request being one payment, who may use it, every refusal, money owed, the audit entry, rollback and re-apply.

**Two connections at once** (a throwaway local copy of the schema, since removed). In each run the second session was seen waiting for the first one's lock:

| At the same moment | Result |
| --- | --- |
| The same request twice | one payment; the second answer says `repeated` |
| Two people, £150 each on a £100 invoice | the first is saved, the second is told what is owed has changed |
| Two people, the same £20 extra on a paid invoice | the first is saved, the second is told a payment has been recorded |
| An ordinary £100, then £150 | the £100 is saved, the £150 is refused |
| £150, then an ordinary £100 | the £150 is saved, the £100 is refused as already paid |
| £50 of the credit applied elsewhere, then £20 more | both saved, £20 credit left |

## Still to do before it is applied
1. Apply it, roll it back and apply it again on a hosted scratch project with made-up companies.
2. Apply to production only with the owner's separate yes, after 032, 034 and 089, which it checks for.

Until then the app refuses more than the balance, as before. A tab that was already open notices the new function by itself.
