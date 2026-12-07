<!--
BOUNDARY: documentation only. The approved plan for "email to invoice, never leave the app" (Rhys, 7 Dec 2026). It changes no code, flag or setting.
-->

# Plan: customer email to sent invoice, buttons only, never leaving Tolra

Status: APPROVED by Rhys on 7 Dec 2026 ("approved for all, but also go through the actual app and spot gaps too, like even PO's, we need the system to read them all, invoices, read"). Answers to A to H: all as recommended (see the end).
v2 adds the "never leave the app" audit (20 items, labelled A1 to C20 below) and the follow-up schedules.
Repo `rhyshume1997-alt/tolra-public`, base branch `production`.

## Goal
Rhys: "we basically never want them to leave the app … just clicks of button and linkages." A customer email in the company's Microsoft 365 inbox goes RFQ → quote → send → acceptance → job → workshop → delivery note → invoice → send. Every step is a click inside Tolra: no mail app, no downloading a PDF to attach it, no copy/paste, no re-typing.

## Hard rules for the whole build
1. **Always approval for send** (Rhys: "yeah alwasy approval for send").
   - Nothing goes to a customer or supplier by itself: quotes, invoices, delivery notes, credit notes, acknowledgements, clarifications, follow-ups, chasers and AI-worded mail.
   - Each one waits for a person to click **Send** in the send box, or **Approve and send** in the Approval Queue.
   - Schedules and AI only ever create drafts.
   - Pinned by tests: every schedule and AI path is tested to draft only and never call the mail provider, and every send route is tested to need a signed-in admin or office person.
2. **AI never sets a price.** Prices come only from costing. The AI schema has no price field, and a test pins that. AI wording for chasers can never change an amount, ref or date.
3. **No production SQL and no migrations.** Database changes are proposals in `supabase/proposals/` (SQL, rollback, rehearsal notes, DB tests on the throwaway test stack) for Rhys to approve and apply.
4. **No flags turned on.** Everything new is behind a company switch that is off by default.
5. Small draft PRs to `production`, one module each where possible, each with unit tests (plus e2e where the repo has specs for that screen), passing typecheck and tests.

## Switches (all off by default)
- **`inbox-flow:on`** (new, admin, Settings): inbox triage, "Inbox to sort", customer matching, attachments, acceptance/PO and remittance suggestions, "Not delivered".
- **"Send in Tolra"**: today's mail-app and download buttons switch to the in-app send box only when a provider (Microsoft 365 or Resend) is connected. With no provider they behave as today. Question A: is this its own switch, or always on when a provider is connected?
- Existing switches stay on top: the Microsoft 365 connection, AI helper "RFQ", and Email schedules.

## Database proposals (written, tested, NOT applied)
- **p184 "inbox threading and triage"**:
  - `inbound_emails` gains: kind (rfq, reply, customer_po, supplier, remittance, bounce, auto_reply, system, unsure), sort status (to_sort, sorted, ignored), conversation id, In-Reply-To, References, has_attachments, matched customer, the sent email it answers, and an invoice link (next to 125's quote and PO links).
  - `email_history` gains: internet message id, conversation id, sent message id, delivery status (`not_delivered`), and the bounce that said so.
  - New functions:
    - `mailbox_record_inbound_v2`: makes an RFQ only for a new customer request. A reply is linked to its thread's RFQ, quote, invoice or PO. Unsure mail goes to "Inbox to sort", and bounces and auto-replies are never RFQs.
    - `record_sent_ids`: stores a sent email's ids.
    - `mark_not_delivered` / `clear_not_delivered`.
    - `sort_inbound_email`: Make RFQ, Link to …, or Ignore, by a person.
- **p185 "quote follow-ups"**: adds `quote_followup` to the email schedule kinds (108 allows only invoice_reminder and timesheet), plus a draft-only `quote_followup_create_draft` like 163's chase drafts.
- **the costing-machine link proposal (deferred; next free number when picked up) "costing machine link"** (C17): links each costing machine to a schedule machine. Only if Rhys wants C17 (question F).

**Every email is read and kept** (Rhys, 7 Dec 2026: "it should still read all emails"). **Until p184 is applied**, every message is stored exactly as today (127), so a bounce can still become an RFQ; with p184 applied and the switch on, bounces, auto-replies and system mail are kept under their label and never become RFQs. Everything marked "No" in the table below works without it.

## How a sent email gets its thread (proved on the trial tenant first)
1. On each send, Tolra sets its own message id (`<tolra-…@sender-domain>`).
2. It then reads Sent Items (read only) to get Microsoft's thread id. Replies, POs, remittances and bounces in that thread then match.
3. Fallback: the document number in the subject.
4. Follow-ups and chasers go as a real reply on the thread (Graph `/reply`, Mail.Send only). No new Microsoft permission is needed; attachments are read with Mail.Read.

**Risk:** if Microsoft ignores the caller-set id, Tolra finds the sent item by subject and time instead. The trial tenant's outbound block may delay this proof.

## The PRs, in order (the audit's priority, adjusted so work that doesn't need p184 isn't blocked)

| # | Items | What the person sees | Needs p184? |
|---|-------|---------------------|-------------|
| 0 | B11, B12 | Proposal p184 (SQL, rollback, rehearsal, DB tests). Not applied. | n/a |
| 1 | B12, gap 1 | **Inbox triage.** Every email is read, labelled and kept. Bounces, out-of-office, system and Microsoft mail never become RFQs (needs p184). With p184, mail is sorted: new RFQ, reply to a quote/invoice/PO (shown on that document), customer PO, supplier mail, remittance, bounce. Anything unsure goes to **Inbox to sort** with **Make RFQ / Link to … / Ignore**. The classifier is pure and unit-tested on real samples, including "Undeliverable: Invoice INV-0001". | Yes |
| 2 | B11 | **Sent-mail ids**: Tolra sets each sent email's message id and reads its thread id back; saved once p184 is applied. Includes the live trial-tenant proof. | Saving: yes |
| 3 | C15, gap 2 | **Customer match** on the RFQ: "Acme Test Customer Ltd (matched by email)". Matching by company domain (not gmail and the like) suggests "Probably Acme". **Create customer** appears when there's no match. Create Quote uses the matched customer. | No |
| 4 | A1, A2, gap 5 | **Send quotes and invoices in Tolra.** Issue & send, Send to Customer (invoices) and Send (quotes) open the send box (To, Subject, Message, PDF attached) and send through the company mailbox on **Send**. No mail app, no download. | No |
| 5 | A3, A4 | **Clarify and Reply on the RFQ in Tolra.** Clarify sends an in-app reply on the RFQ's own email thread, after the person clicks Send. Reply/Forward are allowed for office users as well as admins (a permission change: question G). | No |
| 6 | B10 | **Attachments.** The RFQ, and any linked email, lists the email's attachments (drawings, PDF, STEP, customer PO) with **Open**, and **Attach to quote** / **Attach to job**. That copies the file into today's quote attachments or job drawings. Read only from Microsoft. | No |
| 7 | B13, gap 4 | **Acceptance / PO by email.** On the quote: **"Looks like an acceptance / PO 12345: Accept QUO-0012?"** One click opens today's Confirm Accepted box with the PO filled in, which creates the job as today. It uses today's PO suggestions (125) now, and any thread reply once p184 is applied. Never accepts by itself. | Partly |
| 8 | C16, gap 3 | **RFQ to quote without re-typing.** Create Quote carries over qty, material and description with a simple parse (no AI). **Draft with AI** (when AI helper RFQ is on) reads the email and fills lines with part, qty, material and size. Either way **Price this part** opens prefilled, and prices come only from costing. Reading drawings with AI is a later step (question C). | No |
| 9 | A5 | **Delivery note: Email customer in Tolra**, with the CoC/cert pack attached. | No |
| 10 | A6 | **Approval Queue: Approve and send** for every draft kind when a provider is connected. "Copy" and "Mark as sent manually" stay only for companies without a provider. | No |
| 11 | A7 | **Credit notes: Send to customer** in Tolra. | No |
| 12 | A8 | **Sales order: Send acknowledgement** after acceptance, in Tolra. | No |
| 13 | C18 | **Book from the quote's costing.** Booking a job on the schedule prefills hours from the quote's costing (setup + cycle × qty). The person can still change them. | No |
| 14 | C17 | **Costing machines linked to schedule machines** (pick the schedule machine for each costing machine). | the costing-machine link proposal (deferred; next free number when picked up) |
| 15 | B14 | **Remittance / paid email.** "Record payment on INV-0001?" opens today's Record payment box prefilled (invoice balance, with the amount found in the email shown beside it). A person confirms. | Yes |
| 16 | C19 | **Valid until** is shown on a draft quote as today + the company's validity days, and fixed when it is sent (question H). | No |
| 17 | C20, gap 6 | **Bounces.** A bounce for a sent quote, invoice or other document marks it **"Not delivered"** (reason, e.g. "mailbox not found") with **Resend** (opens the send box; you can fix the address). | Yes |
| 18 | gap 7 | **£ per machine hour guard.** Jobs under 0.5 h of cutting time are left out, and the tile shows "Not enough machine time yet" below 10 h total (question D). Small: can go earlier. | No |
| 19 | follow-ups | **Quote follow-ups.** In Settings > Email schedules (off): N days after sending, with no reply and the quote not decided or expired, a follow-up is drafted into the Approval Queue. **Approve and send** sends it as a reply in the quote's thread. It stops when the customer replies. | p184 + p185 |
| 20 | chasers | **Threaded invoice chasers.** The approved chaser goes as a reply on the invoice's thread. Drafting stops when the invoice is paid (as today) or the customer has replied since the last chaser. | p184 |
| 21 | AI wording | Optional, when AI is on: AI rewords a follow-up or chaser draft. Amounts, refs and dates are re-checked, and a draft whose figures differ is refused. Always a draft. | p184 |
| 22 | A9 | **Accountant invite** sent by the platform's own sender, not mailto (lowest priority). | No |

Tests: unit tests for every PR. Microsoft is faked in unit tests, plus one live check on Tolra Test Workshop. e2e is used where Tolra has specs: issue-and-send, email-one-click, send-confirmation, delivery-email, credit-notes, approvals, email-schedules, plus RFQ and quote pages with seeded inbox rows. The e2e server has no Microsoft connection; it uses the mock Resend mailer.

## Questions for Rhys
- **A.** In-app sending (PRs 4, 5, 9 to 12): always on when a provider is connected, or its own "Send in Tolra" switch?
- **B.** One new switch, `inbox-flow:on`, for the inbox side (PRs 1, 3, 6, 7, 15, 17)?
- **C.** Reading drawings (PDF/STEP) with AI is a later, separate step. OK?
- **D.** Machine-hour guard: leave out jobs under 0.5 h, and hide the figure below 10 h total?
- **E.** Quote follow-ups: 7 and 14 days after sending, none after the quote expires?
- **F.** C17 needs a small database proposal (the costing-machine link proposal (deferred; next free number when picked up)). Include it, or leave the two machine lists separate for now?
- **G.** Let office users Reply/Forward from the RFQ (today it's admin only)?
- **H.** Valid until: shown on the draft and fixed at send (as above), or fixed when the draft is created?

## Not in scope
No Microsoft permission beyond Mail.Read and Mail.Send. No auto-accept, auto-send, auto-pay or auto-price. No production database changes. No switches turned on.

## Rhys's answers (7 Dec 2026)
A: in-app sending is always on when a provider is connected (the person still clicks Send). B: one switch `inbox-flow:on`, tested on Tolra Test Workshop first. C: AI reading drawings later. D: leave out jobs under 0.5 h; hide the figure below 10 h. E: follow-ups at 7 and 14 days, none after expiry. F: the machine link (the costing-machine link proposal (deferred; next free number when picked up)) later. G: office users may Reply/Forward. H: Valid until shown on the draft, fixed at send.
