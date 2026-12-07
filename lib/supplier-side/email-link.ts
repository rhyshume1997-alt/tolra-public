/**
 * The inbox hand-off for the supplier and quality screens (Track F). Track A labels an email (supplier delivery note, cert, supplier invoice,
 * supplier quote, complaint) and Track C stores its attachments; their "Open in Tolra" link adds `email=<inbound_email_id>` and
 * `attachment=<attachment_id>` (and, where known, the record: `po=<purchase_order_id>`) to the screen's address. This reads them.
 *
 * Inputs: the page's query string. Outputs: the ids, each a well-formed uuid or null (anything else is ignored, never sent to the database).
 * Must not change: the parameter names (the contract with Track A's links). The database still checks that the email is the company's own.
 * Pure (no React, no I/O).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type InboxLink = { inboundEmailId: string | null; inboundAttachmentId: string | null; purchaseOrderId: string | null };

const id = (value: string | null) => (value && UUID.test(value.trim()) ? value.trim().toLowerCase() : null);

export function inboxLinkFromQuery(search: string | URLSearchParams | null | undefined): InboxLink {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search ?? "");
  return { inboundEmailId: id(params.get("email")), inboundAttachmentId: id(params.get("attachment")), purchaseOrderId: id(params.get("po")) };
}

/**
 * The inbox link for one purchase order's panels (Goods in, certs): the page reads it once, before it cleans its address (?po= opens the
 * order and then empties the query), and hands it down. It applies to this PO when it names this PO, or names none (the person picked the PO
 * from the email: "pick the purchase order"). Null when there is no email.
 */
export function inboxLinkForPo(link: InboxLink | null | undefined, purchaseOrderId: string): InboxLink | null {
  if (!link?.inboundEmailId) return null;
  return !link.purchaseOrderId || link.purchaseOrderId === purchaseOrderId.trim().toLowerCase() ? link : null;
}

/** The link for a screen that should open with this email's ids (used by the inbox once Track A's labels land). */
export function inboxLinkHref(path: string, link: Partial<InboxLink>): string {
  const params = new URLSearchParams();
  if (link.purchaseOrderId && UUID.test(link.purchaseOrderId)) params.set("po", link.purchaseOrderId);
  if (link.inboundEmailId && UUID.test(link.inboundEmailId)) params.set("email", link.inboundEmailId);
  if (link.inboundAttachmentId && UUID.test(link.inboundAttachmentId)) params.set("attachment", link.inboundAttachmentId);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
