/**
 * The Sent tab's wording (Inbox, /email). Pure: one stored e-mail_history row in, the words to show out.
 * Rule: nothing here ever says "Delivered". Microsoft accepting a send only means it was submitted, so a sent e-mail reads "Sent" with
 * "Delivery not confirmed"; only a bounce Tolra matched (delivery_status = not_delivered) reads "Not delivered".
 * Reads existing columns only (status, delivery_status, delivery_reason); it changes and sends nothing.
 */
export type SentRow = {
  id: string; to: string; subject: string; status: string; deliveryStatus: string | null; deliveryReason: string | null;
  relatedType: string | null; at: string | null;
};
export type SentTone = "ok" | "warn" | "bad" | "muted";
export type SentState = { label: string; detail: string; tone: SentTone };

export const SENT_COLUMNS = "id, to_email, subject, status, related_to_type, drafted_at, sent_at";

export function sentState(status: string, deliveryStatus: string | null | undefined, reason?: string | null): SentState {
  if (status === "sent_via_system") {
    if (deliveryStatus === "not_delivered") return { label: "Not delivered", detail: reason ? `The e-mail came back: ${reason}` : "The e-mail came back undeliverable.", tone: "bad" };
    return { label: "Sent", detail: "Delivery not confirmed. The mail system accepted it; the customer's mailbox has not confirmed it.", tone: "warn" };
  }
  if (status === "sent_manually") return { label: "Sent", detail: "Marked as sent by a person outside Tolra. Delivery not confirmed.", tone: "warn" };
  if (status === "failed") return { label: "Not sent", detail: "The send failed. Nothing reached the customer.", tone: "bad" };
  if (status === "sending") return { label: "Sending", detail: "Delivery not confirmed. The outcome of this send is not known yet.", tone: "warn" };
  return { label: "Draft not sent", detail: "Drafted or copied, but not sent from Tolra.", tone: "muted" };
}

export function toSentRow(r: Record<string, unknown>): SentRow {
  const s = (v: unknown) => (v == null || v === "" ? null : String(v));
  return {
    id: String(r.id), to: String(r.to_email ?? ""), subject: String(r.subject ?? "") || "(no subject)", status: String(r.status ?? "drafted"),
    deliveryStatus: s(r.delivery_status), deliveryReason: s(r.delivery_reason), relatedType: s(r.related_to_type), at: s(r.sent_at) ?? s(r.drafted_at),
  };
}
