<!--
BOUNDARY: documentation only. Track F design note for the supplier and quality side of "never leave the app" (addenda h, i, k, l, m).
It changes no code, flag, setting or database. Every table here is a PROPOSAL in supabase/proposals/ (p191 to p196), none applied.
-->

# Supplier and quality side: design note (Track F)

Goal: every supplier email (delivery note, cert, invoice, credit note, statement, quote) and every customer complaint is filed with a click, inside Tolra. (Customer complaints and returns moved to Track B on 2026-12-07, as its p198; p195 is not used by Track F.)
A person confirms every step. Nothing is sent, paid or posted on its own.

## Rules this design keeps
- **A person confirms everything.** Suggestions (a heat number read from a file name, a PO matched to a bill) are shown as suggestions. Only a button press by an admin or office person saves them.
- **Money is never recorded or posted on its own.** Bills are typed or checked by a person. "Approve for payment" only marks a bill as approved. Nothing is paid, and nothing goes to Xero. Xero ACCPAY sync is a written proposal only (below), and it's off.
- **AI never sets prices.** No AI here. Suggestions are plain text rules (unit-tested).
- **No production SQL.** Each table is a proposal: SQL, rollback, rehearsal plan and source-pin tests. None is applied. Every screen treats a missing table or function as "not available yet" and the app behaves exactly as today.
- **Off by default.** Each screen sits behind its own company switch (a `hidden_nav` marker, the same as outsourced jobs). Each proposal that writes records (p191 to p194) also refuses with `42501 switch_off` in the database when the marker is missing. p196 (the filed-documents box) has no switch in SQL, like the PO files (067): its rows and files are limited to the person's own company and to admin and office, and only screens behind a switch upload to it.
- **Admin and office only.** Workshop and viewer read no purchase orders today (RLS), so they see none of this either.

## Switches (Settings > Supplier and quality, admin only, all off)
| Marker | Screen |
|---|---|
| `goods-in:on` | Goods in on the purchase order (line receipts, supplier delivery note) |
| `material-certs:on` | Material certs on PO lines and jobs, heat number suggestions |
| `supplier-bills:on` | Supplier bills, credit notes, 3-way match, statement view |
| `supplier-quotes:on` | Supplier quotes, compare, turn one into a PO |
| `complaints:on` | Moved to Track B (p198) |

## Tables (all new; no existing table gains or loses a column)
| Proposal | Tables | Writes only through |
|---|---|---|
| p191 goods in | `goods_receipts` (GRN header: PO, GRN number, date, supplier DN ref, DN file, email ids), `goods_receipt_lines` (PO line index, description snapshot, qty) | `receive_purchase_order_lines`, `receive_purchase_order_in_full`, `void_goods_receipt` |
| p192 material certs | `material_certs` (PO + line, job, PO file, job cert file, suggested and confirmed cert/heat numbers, email ids) | `record_material_cert`, `confirm_material_cert`, `remove_material_cert` |
| p193 supplier bills | `supplier_bills` (bill or credit note, supplier, ref, dates, net, VAT, total, PO, status, match snapshot), `supplier_bill_lines` | `enter_supplier_bill`, `approve_supplier_bill`, `reject_supplier_bill`, `void_supplier_bill` |
| p194 supplier quotes | `supplier_quotes` (supplier, ref, dates, the material need, job or PO, status), `supplier_quote_lines` | `record_supplier_quote`, `choose_supplier_quote`, `link_supplier_quote_po`, `withdraw_supplier_quote` |
| p195 | Not used: customer complaints moved to Track B (p198). |
| p196 filed documents | `filed_documents` + private bucket `filed-documents` (a file that has no PO yet: bill, credit note, statement, supplier quote, complaint photo) | browser insert under RLS (like `document_attachments`), never update |

Shared shape, copied from p177 (outsourced jobs):
- RLS: one SELECT policy, admin and office of the session's company. No INSERT, UPDATE or DELETE grant to any browser role (p196 is the one exception: insert and delete of a file row, like 067).
- Writers are SECURITY DEFINER, `search_path pg_catalog, public`. They check: signed in, the second step done, a session company, admin or office, not support, not read-only, the switch is on.
- Append-only. Mistakes are voided or withdrawn, never edited. A row-guard trigger refuses any other change.
- One `security_audit.audit_log` row per action. It holds ids, states and quantities only, never free text or money.
- Same-company triggers on every foreign key (`enforce_same_org_parent`), plus support read-only and the admin second step.
- Email links: `inbound_email_id` is a real foreign key to `inbound_emails` (031, ON DELETE SET NULL). `graph_attachment_id` is Track C's Microsoft Graph attachment id: TEXT, 1 to 1,024 characters, not a uuid, kept only with an email. No foreign key yet: Track C's `inbound_email_attachments` is unique on `(inbound_email_id, graph_attachment_id)`, and a later proposal adds that composite key.
- PO lines are the existing `purchase_orders.items` JSONB array. An issued PO can't change its items (027/076 issue lock). So a line is named by its **index** in that array, with the description and ordered qty copied at the time.

## Screens and the click for each email type
Track A labels the email (`lib/integrations/microsoft/inbox-kinds.ts`, copied unchanged from Track A's branch `feat/inbox-threading-p184`). `lib/supplier-side/inbox-actions.ts` maps each supplier kind to the Track F screen that files it (shown only while that screen's switch is on; a label never acts on its own). Track C stores the attachment. Each screen below takes `?email=<inbound_email_id>&attachment=<graph_attachment_id, URL-encoded>` and pre-selects them. Until those land, the same screen has **Upload file** (by hand).

| Email (Track A label) | Where it opens | The click |
|---|---|---|
| Supplier delivery note | PO > **Goods in** | Matched PO opens with each line's outstanding qty filled in. Change any qty (partial), add the supplier's DN number. **Book in**. The DN file is filed on the PO (existing PO files, 067). **Mark received** on the list stays one click: with the switch on it books in everything outstanding as one GRN. |
| Material cert | PO > line > **Cert** | Pick the job (the PO's job is pre-picked). The file goes on the PO **and** into the job's cert pack (`job_files` kind cert, as today's Cert pack upload). Heat/cast and cert numbers are suggested from the file name or the email subject. **Confirm** saves them. Batch traceability finding the job by a confirmed heat number is a later, separate Jobs-module change (one module per PR). |
| Supplier invoice | Purchase orders > **Bills** > New bill | Supplier and PO suggested from the email. The person types or checks ref, date, net, VAT and lines (PO lines are offered to copy). **Save**. The 3-way match shows each flag. **Approve for payment** (or **Approve anyway** with a reason when flagged), or **Reject**. |
| Supplier credit note | Bills > **New credit note** | The same as a bill, linked to the bill it credits. Approve or reject. |
| Supplier statement | Bills > supplier > **Statement** | Every bill and credit for that supplier, oldest first, with the approved total. Type the statement's balance. The difference and any refs missing from Tolra are shown. Nothing is saved. |
| Supplier quote | Purchase orders > **Supplier quotes** | **Record quote** against a material need (free text, optional job) or a PO. Quotes for the same need are shown side by side (unit price, total, lead time, valid until). **Make PO from this quote** saves a **draft** purchase order through today's path (the same line parsing and idempotent create as the New PO form: supplier, lines, prices copied exactly from the supplier's quote, job link), then marks the quote chosen and links it. The person checks the draft on Purchase orders and issues it there; nothing is sent from the quotes screen. (Built this way rather than pre-filling the New PO dialog, so the large Purchase orders page does not grow.) |
| Customer complaint / return | Track B (p198) | Not Track F. |

## The 3-way match (p193 and `lib/supplier-bills/match.ts`, same rules)
Per bill with a PO, per billed line (by PO line index), and per bill against the PO's value:
- `no_po`: the bill names no PO. Allowed (some bills have none), but approving it always needs a reason, for every role.
- `no_line_match`: the bill is on a PO but no line is one of the PO's lines (no lines, or every line not on the PO). It can only be approved with the **Approve without line match** tick, which shows the PO's value, what is already billed on it and this bill.
- `not_on_po`: a line isn't one of the PO's lines (carriage, extras, or a line not linked).
- `no_receipt`: nothing has been booked in on that PO line.
- `qty_over_received`: billed qty is more than booked in, less what earlier approved bills already took (approved credit notes give it back).
- `price_differs`: the unit price is more than 1% off the PO line's price, or the line is more than £1 off qty x the PO price.
- `over_po_total`: this bill plus the approved bills on the PO, less approved credit notes, comes to more than the PO's value plus 1%. A PO with no described lines (an imported lump sum) is valued at its stored total.
- `total_differs`: the bill's net differs from the sum of its lines (by more than 1p).
- `vat_differs`: VAT isn't the PO's VAT rates: on the lines (1p a line, as suppliers round line by line) or, with no lines, the PO's own share of VAT (1p). A line not on the PO (carriage) is checked at the PO's rate (0 with the PO's VAT off; not checked when the PO's lines have different rates).
- `over_credited`: a credit note credits more than is left on the bill it names, on the net, the VAT or the total (approved credit notes taken off), or gives back more qty on a PO line than is billed on it, or more net than the PO has approved (named bill or not). An approved-anyway credit can still go past these, so a bill's qty check reads "billed" as at least zero. A credit note is on the same PO as the bill it names.
- `duplicate_ref`: the same supplier ref was used before (refused in the database too).
No flags: **Approve for payment**. Any flag, `no_po` too: **Approve anyway** needs a reason (3 to 500 characters), stored with the flags at that moment.
Admin and office approve for payment (Rhys: "Office too"). Workshop and viewer never see bills.

## Xero ACCPAY (written proposal only, off)
`docs/plans/XERO_ACCPAY.md` (PR 3) describes mapping an approved bill to a Xero ACCPAY invoice and a credit to ACCPAYCREDIT. It needs its own switch, owner approval and a live test on the Xero demo company. Nothing in these PRs calls Xero. `lib/integrations/xero/mapper.ts` is not touched.

## PRs (stacked, each a draft to `production`)
1. **Goods in**: this note, p191, p196 (the file box the later PRs use), the switches card, line receipts on the PO.
2. **Material certs**: p192, the cert on the PO line and job, heat number suggestions, a person confirms. Batch trace reading confirmed certs is a follow-up PR in the Jobs module, after p192 is applied.
3. **Supplier bills**: p193, bills and credit notes, 3-way match, approve, statement view, the Xero ACCPAY write-up.
4. **Supplier quotes**: p194, record, compare, make PO.
5. **Complaints**: moved to Track B (p198).

Each later PR is stacked on the one before. Its GitHub base is the previous branch, so its diff is only its own work. Merge them in order.

## Open questions for Rhys
1. Goods in by the workshop (stores) as well as office? Today workshop can't read POs at all. The proposals keep admin and office only.
2. Over-delivery: book in more than ordered only with a tick "accept over-delivery" (proposed), or refuse?
3. Should confirming a heat number also fill the job worksheet's heat/cast field when it is blank? Proposed: no. The worksheet stays hand-typed, and batch trace reads both.
4. Bills without a PO (rent, utilities): allowed (flag `no_po`); approving one needs a reason (decided in review).
