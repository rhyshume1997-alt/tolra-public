import { describe, expect, it } from "vitest";

import { suggestBillFromEmail } from "@/lib/supplier-bills/email-prefill";

const pos = [{ id: "a", ref: "PO-0008" }, { id: "b", ref: "PO-0009" }];
describe("suggestBillFromEmail", () => {
  it("suggests the one PO named and the invoice number in the subject", () => {
    expect(suggestBillFromEmail({ subject: "Invoice NM-88214 for PO-0008", bodyText: "", attachmentNames: [] }, pos)).toEqual({ poId: "a", supplierRef: "NM-88214" });
  });
  it("does not guess when two POs are named or none", () => {
    expect(suggestBillFromEmail({ subject: "PO-0008 and PO-0009", bodyText: "", attachmentNames: [] }, pos).poId).toBeNull();
    expect(suggestBillFromEmail({ subject: "Hello", bodyText: "", attachmentNames: [] }, pos).poId).toBeNull();
  });
  it("falls back to a single attachment name with digits; never invents", () => {
    expect(suggestBillFromEmail({ subject: "Your invoice", bodyText: "", attachmentNames: ["NM-88215.pdf"] }, pos).supplierRef).toBe("NM-88215");
    expect(suggestBillFromEmail({ subject: "Your invoice", bodyText: "", attachmentNames: ["a.pdf", "b.pdf"] }, pos).supplierRef).toBeNull();
  });
});
