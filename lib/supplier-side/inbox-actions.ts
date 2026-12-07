/**
 * Where a labelled supplier email is filed (Track F, building on Track A's inbox kinds). For an email Track A has labelled, this says which
 * Track F screen files it and the button's words; the inbox shows the button only while that screen's company switch is on. A label never acts
 * on its own: the button only opens the screen, with the email's ids in its address, and a person does the rest there.
 *
 * Inputs: the email's kind (lib/integrations/microsoft/inbox-kinds.ts, Track A), its ids, and the company's switch markers (hidden_nav).
 * Outputs: { label, href } or null (not a Track F kind, the switch is off, or the email has no id). Pure (no React, no I/O).
 * Must not change: complaints are not Track F's (Track B, p198); "supplier" (other supplier mail) has no screen of its own.
 */
import type { InboxKind } from "@/lib/integrations/microsoft/inbox-kinds";
import { type InboxLink, inboxLinkHref } from "@/lib/supplier-side/email-link";
import { GOODS_IN_ON_MARKER, MATERIAL_CERTS_ON_MARKER, SUPPLIER_BILLS_ON_MARKER, SUPPLIER_QUOTES_ON_MARKER } from "@/lib/supplier-side/switches";

type Target = { marker: string; path: string; label: string; needsPo: boolean };

/** The supplier kinds Track F files. Goods in and certs are filed on the purchase order, so they open it when the email's PO is known. */
export const SUPPLIER_KIND_TARGETS: Readonly<Partial<Record<InboxKind, Target>>> = {
  supplier_delivery_note: { marker: GOODS_IN_ON_MARKER, path: "/purchase-orders", label: "Book goods in", needsPo: true },
  material_cert: { marker: MATERIAL_CERTS_ON_MARKER, path: "/purchase-orders", label: "File the cert", needsPo: true },
  supplier_invoice: { marker: SUPPLIER_BILLS_ON_MARKER, path: "/purchase-orders/bills", label: "Enter the bill", needsPo: false },
  supplier_quote: { marker: SUPPLIER_QUOTES_ON_MARKER, path: "/purchase-orders/supplier-quotes", label: "Record the quote", needsPo: false },
};

export function supplierInboxAction(kind: InboxKind | null | undefined, link: Partial<InboxLink>, hiddenNav: readonly string[] | null | undefined): { label: string; href: string } | null {
  const target = kind ? SUPPLIER_KIND_TARGETS[kind] : undefined;
  if (!target || !link.inboundEmailId || !hiddenNav?.includes(target.marker)) return null;
  const href = inboxLinkHref(target.path, { inboundEmailId: link.inboundEmailId, inboundAttachmentId: link.inboundAttachmentId ?? null, purchaseOrderId: link.purchaseOrderId ?? null });
  if (target.needsPo && !link.purchaseOrderId) return { label: `${target.label} (pick the purchase order)`, href };
  return { label: target.label, href };
}
