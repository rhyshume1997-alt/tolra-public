// Boundary: Track F's use of Track A's inbox kinds: each supplier kind opens the screen that files it, only while that screen's switch is on,
// with the email's ids in the address; complaints and other kinds are not Track F's; a label never acts on its own (only an address comes back).
import { describe, expect, it } from "vitest";

import { INBOX_KINDS, SUPPLIER_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";
import { SUPPLIER_KIND_TARGETS, supplierInboxAction } from "@/lib/supplier-side/inbox-actions";

const email = "11111111-1111-4111-8111-111111111111";
const attachment = "AAMkAGI2THVSAAA+b/c="; // Track C's Microsoft Graph attachment id: text, not a uuid
const po = "33333333-3333-4333-8333-333333333333";
const allOn = ["goods-in:on", "material-certs:on", "supplier-bills:on", "supplier-quotes:on"];

describe("supplier inbox actions", () => {
  it("every Track F kind is one of Track A's supplier kinds", () => {
    for (const kind of Object.keys(SUPPLIER_KIND_TARGETS)) expect(SUPPLIER_KINDS).toContain(kind);
  });
  it("each supplier kind opens its screen with the email's ids", () => {
    expect(supplierInboxAction("supplier_invoice", { inboundEmailId: email, graphAttachmentId: attachment }, allOn))
      .toEqual({ label: "Enter the bill", href: `/purchase-orders/bills?email=${email}&attachment=${encodeURIComponent(attachment)}` });
    expect(supplierInboxAction("supplier_quote", { inboundEmailId: email }, allOn)).toEqual({ label: "Record the quote", href: `/purchase-orders/supplier-quotes?email=${email}` });
    expect(supplierInboxAction("supplier_delivery_note", { inboundEmailId: email, purchaseOrderId: po }, allOn))
      .toEqual({ label: "Book goods in", href: `/purchase-orders?po=${po}&email=${email}` });
    expect(supplierInboxAction("material_cert", { inboundEmailId: email }, allOn)).toEqual({ label: "File the cert (pick the purchase order)", href: `/purchase-orders?email=${email}` });
  });
  it("nothing while the screen's switch is off, without an email id, or for kinds that are not Track F's", () => {
    expect(supplierInboxAction("supplier_invoice", { inboundEmailId: email }, ["goods-in:on"])).toBeNull();
    expect(supplierInboxAction("supplier_invoice", { inboundEmailId: email }, null)).toBeNull();
    expect(supplierInboxAction("supplier_invoice", {}, allOn)).toBeNull();
    for (const kind of INBOX_KINDS.filter((k) => !(k in SUPPLIER_KIND_TARGETS))) expect(supplierInboxAction(kind, { inboundEmailId: email }, allOn)).toBeNull();
    expect(supplierInboxAction("complaint", { inboundEmailId: email }, [...allOn, "complaints:on"])).toBeNull();
    expect(supplierInboxAction(null, { inboundEmailId: email }, allOn)).toBeNull();
  });
  it("an email or PO id that is not a uuid never reaches the address; a Graph id over 1,024 characters is dropped", () => {
    expect(supplierInboxAction("supplier_quote", { inboundEmailId: "nope" }, allOn)?.href).toBe("/purchase-orders/supplier-quotes");
    expect(supplierInboxAction("supplier_quote", { inboundEmailId: email, graphAttachmentId: "x".repeat(1025) }, allOn)?.href).toBe(`/purchase-orders/supplier-quotes?email=${email}`);
    expect(supplierInboxAction("supplier_delivery_note", { inboundEmailId: email, purchaseOrderId: "nope" }, allOn)?.href).toBe(`/purchase-orders?email=${email}`);
  });
});
