/**
 * The inbox hand-off for the supplier and quality screens (Track F). Track A labels an email (supplier delivery note, cert, supplier invoice,
 * supplier quote, complaint) and Track C stores its attachments; their "Open in Tolra" link adds `email=<inbound_email_id>` and
 * `attachment=<graph_attachment_id>` (and, where known, the record: `po=<purchase_order_id>`) to the screen's address. This reads them.
 * The attachment is Track C's Microsoft Graph attachment id: TEXT up to 1,024 characters, not a uuid, kept exactly as given (Track C's
 * inbound_email_attachments is unique on inbound_email_id + graph_attachment_id). Graph ids hold + / =, so the link must URL-encode it.
 *
 * Inputs: the page's query string. Outputs: the email and PO ids, each a well-formed uuid or null, and the Graph attachment id, 1 to 1,024
 * characters with no control characters or null (anything else is ignored, never sent to the database). The attachment goes only with an email.
 * Must not change: the parameter names (the contract with Track A's links). The database still checks that the email is the company's own.
 * Pure (no React, no I/O).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type InboxLink = { inboundEmailId: string | null; graphAttachmentId: string | null; purchaseOrderId: string | null };

const id = (value: string | null) => (value && UUID.test(value.trim()) ? value.trim().toLowerCase() : null);

/** Track C's Microsoft Graph attachment id: trimmed, 1 to 1,024 characters, no control characters. Case and + / = kept as given. */
export function graphAttachmentId(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  // eslint-disable-next-line no-control-regex
  return v.length >= 1 && v.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(v) ? v : null;
}

export function inboxLinkFromQuery(search: string | URLSearchParams | null | undefined): InboxLink {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search ?? "");
  const inboundEmailId = id(params.get("email"));
  return { inboundEmailId, graphAttachmentId: inboundEmailId ? graphAttachmentId(params.get("attachment")) : null, purchaseOrderId: id(params.get("po")) };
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
  const attachment = graphAttachmentId(link.graphAttachmentId);
  if (attachment && params.has("email")) params.set("attachment", attachment);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
