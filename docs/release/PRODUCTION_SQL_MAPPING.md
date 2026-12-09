# Production SQL mapping (PREPARED ONLY: nothing here has been run on production)

Candidate: code frozen at 8d011031. **The list of SQL to run is decided only after Rhys runs the two read-only scripts below on production and the output is reviewed by ChatGPT.** No blanket apply. One file at a time, each self-checks, rollback beside it, and a failed self-check means stop and inspect (never an automatic rollback). Every step needs Rhys's explicit yes.

## Step 1: two read-only scripts on production (SQL editor, writes nothing)
1. `supabase/verify/release_preflight.sql` (numbered migrations 013 to 15x and every proposal file accounted for).
2. `supabase/verify/release_candidate_proposals_installed.sql` (new): one row per proposal p167 to p201 saying `installed`, `absent` or `PARTIAL: stop and inspect`, from the proposal's own tables, columns and functions. Validated against the scratch database, where it returned exactly the known state: p184, p186, p187, p188, p191, p193, p196, p199, p200, p201 installed; p167, p183, p192, p194, p197, p198 absent (0 PARTIAL).
Paste both outputs back. Nothing else is run until they are reviewed.

## Step 2: feature to file mapping (what each file is FOR)
The app is written to cope with a missing proposal: for example the E-mail page reads `delivery_status` only after a first attempt without it ("exists only once proposal p184 is applied", `app/(dashboard)/email/page.tsx:44`), the Approvals page ignores a failed `delivery_status` read (`approval/page.tsx:161`), and the quote follow-up card says "not available" until p201. So **no file below is required for the app to run**; a file is needed only for the feature in its row. A file is listed for production only if (a) its feature is wanted at release and (b) the Step 1 output shows it `absent`. Files that Step 1 shows `installed` are not run again.

| Feature (what the user sees) | Proposal files, in order | Needs first | If left out |
|---|---|---|---|
| Business Inbox view, threading, message kinds, delivery status on sent mail (Sent tab, red "Not delivered", reply linking) | p184, then p200 (hide/restore/rules/reclassify) | 031, 106, 125, 127 and the 033/035/036 helpers | Inbox card says a database update is needed; sent mail still works |
| Link an e-mail to a quote/PO/invoice by hand; suggestions | p186 | p184 | Linking and suggestions off |
| E-mail attachments kept in Tolra | p187 | 015, 031 | Attachments not kept |
| Office person may Reply/Forward an RFQ e-mail | p188 | p184 | Admin only, as today |
| Which mailbox/provider sent each e-mail (shown on sent rows) | p199 | 106 | Not recorded |
| Goods in | p191 (p196 for filed documents) | purchase_orders, 067, 031 | Goods in stays off |
| Supplier bills | p193 | p191 and p196 | Stays off |
| Quote follow-up reminders (drafts only, off by default) | p201 | 106, 108, 138, p184, p186 | Card says "not available"; nothing else changes. Rhys decides whether to include. |
| Not part of the e-mail release scope (listed so nothing is claimed by accident): p167, p183 (owner Rollouts screen), p192 material certs, p194 supplier quotes, p197 costing hours, p198 complaints | per `supabase/release-plan.json` | | Not required by this candidate. Included only if Rhys decides to ship that feature, after its own preflight row and rehearsal record. |

## Step 3: the final list
After Step 1, the final list is: the files in the table above that are (wanted) AND (`absent`), in the dependency order of the table; any `PARTIAL` row stops everything. I will write that list into this file as a dated section and send it to ChatGPT before any file is run. Backup first (see `RELEASE_CANDIDATE_PLAN.md` section 1). Rehearsal records: `supabase/proposals/*.rehearsal.md`; p201: `docs/review-pack/sql/p201-rehearsal/`.
