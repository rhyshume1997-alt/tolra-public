import { describe, expect, it } from "vitest";

import { supplierInboxAction } from "@/lib/supplier-side/inbox-actions";

const E = "11111111-1111-4111-8111-111111111111";
describe("Inbox supplier actions", () => {
  it("offers Enter the bill only when supplier bills is on", () => {
    expect(supplierInboxAction("supplier_invoice", { inboundEmailId: E }, ["supplier-bills:on"])?.label).toBe("Enter the bill");
    expect(supplierInboxAction("supplier_invoice", { inboundEmailId: E }, [])).toBeNull();
  });
  it("offers Book goods in for a delivery note, asking for the PO when unknown", () => {
    expect(supplierInboxAction("supplier_delivery_note", { inboundEmailId: E }, ["goods-in:on"])?.label).toContain("pick the purchase order");
  });
});
