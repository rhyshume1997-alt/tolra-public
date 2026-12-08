<!--
BOUNDARY: documentation only. Track F written proposal for sending APPROVED supplier bills (p193) to Xero as bills (ACCPAY) and supplier credit
notes (ACCPAYCREDIT). It changes no code, flag, setting, database or Xero connection. Nothing in Track F calls Xero; lib/integrations/xero/
is not touched. Building this needs its own switch, Rhys's approval and a live test on the Xero demo company.
-->

# Xero ACCPAY for supplier bills: written proposal (off, not built)

## What it would do
When a person presses **Send to Xero** on an **approved** supplier bill, Tolra creates a draft bill in Xero (`Type: ACCPAY`, status `DRAFT`), so the
accounts person pays it from Xero as they do today. A supplier credit note goes as `ACCPAYCREDIT`. Nothing is sent on its own: no job, no
trigger, no "send on approve". Nothing is paid by Tolra.

## Why it is not built in Track F
- The rule for this work is "money is never recorded or posted on its own" and "approval before every send". A Xero send is a post to the
  company's books, so it needs its own decision, switch and test, separate from entering and approving bills.
- The existing Xero code (`lib/integrations/xero/mapper.ts`, batch, policy, launch hold) is built for sales invoices and credit notes
  (`ACCREC`). Changing it is another module.

## Proposed shape (for the later PR)
| Tolra (p193) | Xero |
|---|---|
| `supplier_bills.kind = 'bill'` | `Invoice` with `Type: ACCPAY`, `Status: DRAFT` |
| `supplier_bills.kind = 'credit'` | `CreditNote` with `Type: ACCPAYCREDIT`, `Status: DRAFT` |
| `supplier_name` (and `supplier_id` when set) | `Contact` matched by a saved Xero ContactID on the supplier; never created on the fly (the person picks it once) |
| `supplier_ref` | `InvoiceNumber` (their invoice number, as Xero expects for bills) |
| `bill_date`, `due_date` | `Date`, `DueDate` |
| PO ref | `Reference` |
| each `supplier_bill_lines` row | `LineItem`: Description, Quantity, UnitAmount, AccountCode (a purchases account chosen in Xero settings), TaxType (mapped from the PO line's VAT rate, as the sales mapping does) |
| a bill with no lines | one LineItem for the net, at the bill's VAT |
| `net`, `vat`, `total` | checked against Xero's own totals after the call; a difference over 1p is shown and the bill is marked "Xero total differs" for a person |

## Guards it would need
- Its own company switch (for example `xero-accpay:on`), off by default, admin only, and the existing Xero launch hold respected.
- Only `status = 'approved'` bills; one send per bill (an idempotency key and a stored Xero id; a second press shows the existing Xero bill).
- A new table or columns for the Xero id and send state: a separate proposal (p19x) with rollback and rehearsal, as here.
- The person sees exactly what will be sent (contact, lines, totals) and presses **Send to Xero**. A void in Tolra after a send does not
  touch Xero; it shows "void it in Xero too".
- Tested on the Xero demo company first, with the same rate-limit and token handling as the sales batch.

## Open questions for Rhys
1. Draft in Xero (proposed) or authorised?
2. Which purchases account code by default, and should it be per supplier?
3. Should the supplier's Xero contact be picked per supplier in Tolra's Suppliers page (proposed), or matched by name each time?
