import { describe, expect, it } from "vitest";
import { deriveCustomerProgress } from "@/lib/progress/customer-progress";

const by = (s: ReturnType<typeof deriveCustomerProgress>, k: string) => s.find((x) => x.key === k)!;

describe("deriveCustomerProgress", () => {
  it("always returns the eight stages in order, each with words", () => {
    const s = deriveCustomerProgress({});
    expect(s.map((x) => x.key)).toEqual(["email", "quote", "followup", "order", "job", "delivered", "invoice", "paid"]);
    expect(s.every((x) => x.words.length > 0 && x.colour === "grey")).toBe(true);
  });
  it("a sent quote with no reply waits, and links to the quote", () => {
    const s = deriveCustomerProgress({ emails: [{ id: "e" }], quote: { id: "q1", ref: "QUO-1", status: "sent" }, sentQuoteEmails: [{ deliveryStatus: null }] });
    expect(by(s, "quote")).toMatchObject({ colour: "green", words: "Quote sent" });
    expect(by(s, "followup")).toMatchObject({ colour: "amber", words: "Waiting for a reply" });
    expect(by(s, "quote").links[0].href).toBe("/quotes?quote=q1");
  });
  it("a bounced quote e-mail is red, never confirmed", () => {
    const s = deriveCustomerProgress({ quote: { id: "q", ref: "Q", status: "sent" }, sentQuoteEmails: [{ deliveryStatus: "not_delivered" }] });
    expect(by(s, "followup")).toMatchObject({ colour: "red", words: "Quote e-mail not delivered" });
  });
  it("a job means an order; follow up is not needed", () => {
    const s = deriveCustomerProgress({ quote: { id: "q", ref: "Q", status: "sent" }, jobs: [{ id: "j", jobNo: "J1", status: "on_track" }] });
    expect(by(s, "order").colour).toBe("green");
    expect(by(s, "followup").words).toBe("Not needed, order received");
    expect(by(s, "job")).toMatchObject({ colour: "amber", words: "Job in progress" });
    expect(by(s, "job").links[0].href).toBe("/jobs/j/print");
  });
  it("delivery notes: delivered only when every note is delivered or signed", () => {
    const part = deriveCustomerProgress({ deliveryNotes: [{ id: "a", dnNumber: "D1", status: "signed" }, { id: "b", dnNumber: "D2", status: "awaiting" }] });
    expect(by(part, "delivered").colour).toBe("amber");
    const all = deriveCustomerProgress({ deliveryNotes: [{ id: "a", dnNumber: "D1", status: "delivered" }] });
    expect(by(all, "delivered")).toMatchObject({ colour: "green", words: "Delivered" });
  });
  it("invoice and payment states, ignoring void invoices", () => {
    const draft = deriveCustomerProgress({ invoices: [{ id: "i", ref: "I1", status: "draft", total: 10, amountPaid: 0 }] });
    expect(by(draft, "invoice").colour).toBe("amber");
    expect(by(draft, "paid").colour).toBe("grey");
    const issued = deriveCustomerProgress({ invoices: [{ id: "i", ref: "I1", status: "sent", total: 10, amountPaid: 0 }, { id: "v", ref: "I0", status: "void", total: 5, amountPaid: 0 }] });
    expect(by(issued, "paid")).toMatchObject({ colour: "amber", words: "Awaiting payment" });
    const part = deriveCustomerProgress({ invoices: [{ id: "i", ref: "I1", status: "partial", total: 10, amountPaid: 4 }] });
    expect(by(part, "paid").words).toBe("Part paid");
    const paid = deriveCustomerProgress({ invoices: [{ id: "i", ref: "I1", status: "paid", total: 10, amountPaid: 10 }] });
    expect(by(paid, "paid")).toMatchObject({ colour: "green", words: "Paid in full" });
    expect(by(deriveCustomerProgress({ invoices: [{ id: "i", ref: "I", status: "overdue", total: 1, amountPaid: 0 }] }), "paid").colour).toBe("red");
  });
});
