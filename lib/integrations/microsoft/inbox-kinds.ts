// The inbox message kinds (Track A of the "email to invoice" plan; module 6). PURE constants and types, nothing else: other tracks import
// these labels (Track D's one-click accept / record payment, Track F's supplier and quality actions) and build on them.
// Inputs: none. Outputs: INBOX_KINDS (the fixed list proposal p184's CHECK allows), the plain label for each, and which kinds are never work.
// Must not change: a kind is never renamed or removed once shipped (stored rows carry it); a new kind is added here AND to p184's CHECK in a
// new proposal. Labels only describe: a kind never acts on its own; every action on it is a suggestion a person confirms.

export const INBOX_KINDS = [
  "rfq", // a new request for a quote
  "reply", // a reply in a thread (to a quote, invoice, RFQ or PO) with nothing more specific found
  "customer_po", // a customer's purchase order (a PO number or PO wording)
  "acceptance", // a customer accepting a quote with no PO number ("please proceed", "go ahead")
  "chaser", // a customer asking where their order is or for a delivery date
  "complaint", // a complaint, rejection or return (feeds the NCR register)
  "drawing_revision", // a new or revised drawing for a part
  "remittance", // a remittance advice or "we have paid"
  "supplier_quote", // a supplier quoting us
  "supplier_invoice", // a supplier's invoice or statement (accounts payable)
  "supplier_delivery_note", // a supplier's delivery or despatch note
  "material_cert", // a material / test certificate (EN 10204 3.1, mill cert, C of C)
  "supplier", // other mail from a supplier's address
  "bounce", // a delivery failure report
  "auto_reply", // an out-of-office or other automatic reply
  "system", // Microsoft, no-reply, newsletters, the company's own mailbox
  "unsure", // none of the above: a person sorts it
] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

/** Never work for a person and never an RFQ: before p184 is applied they are not stored at all. */
export const NEVER_RFQ_KINDS: readonly InboxKind[] = ["bounce", "auto_reply", "system"];

/** The kinds that come from a supplier (Track F's actions). */
export const SUPPLIER_KINDS: readonly InboxKind[] = ["supplier_quote", "supplier_invoice", "supplier_delivery_note", "material_cert", "supplier"];

/** Plain English for each kind, as a person sees it on the "Inbox to sort" list and on a record's linked e-mails. */
export const INBOX_KIND_LABELS: Record<InboxKind, string> = {
  rfq: "Request for quote",
  reply: "Their reply", // not "Reply": beside the Inbox's Replied mark that read as if the company had answered
  customer_po: "Customer PO",
  acceptance: "Quote accepted",
  chaser: "Order chaser",
  complaint: "Complaint or return",
  drawing_revision: "Drawing revision",
  remittance: "Remittance",
  supplier_quote: "Supplier quote",
  supplier_invoice: "Supplier invoice",
  supplier_delivery_note: "Supplier delivery note",
  material_cert: "Material certificate",
  supplier: "Supplier e-mail",
  bounce: "Not delivered",
  auto_reply: "Automatic reply",
  system: "System e-mail",
  unsure: "To sort",
};

export const isInboxKind = (value: unknown): value is InboxKind => typeof value === "string" && (INBOX_KINDS as readonly string[]).includes(value);
