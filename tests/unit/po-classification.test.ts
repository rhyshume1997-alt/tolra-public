import { describe, expect, it } from "vitest";

import { matchInboundEmail, type QuoteCandidate } from "@/lib/po-capture";

const quote: QuoteCandidate = { id: "q1", ref: "QUO-0021", status: "accepted", customer: "Brightwell", customerPo: "7731", customerEmails: ["dawn@brightwell.test"] };
const data = { quotes: [quote], purchaseOrders: [] };
const from = "dawn@brightwell.test";

describe("an e-mail that names a PO number is not automatically the customer's PO", () => {
  it("a Rev B drawing e-mail that mentions PO 7731 is associated with the quote with no PO, never offered as the PO", () => {
    const r = matchInboundEmail({ fromAddress: from, kind: "drawing_revision", subject: "Revised drawing BH-2041 Rev B", bodyText: "Please confirm the effect on the job in progress, PO 7731." }, data);
    expect(r.suggestions).toHaveLength(1);
    expect(r.suggestions[0]).toMatchObject({ kind: "quote", id: "q1", po: "" });
  });
  it("a reply naming QUO-0021 with no PO number is associated with the quote", () => {
    const r = matchInboundEmail({ fromAddress: from, kind: "reply", subject: "RE: Quote request - quantity change", bodyText: "Thanks for the quote QUO-0021, please re-price for 30." }, data);
    expect(r.suggestions).toEqual([expect.objectContaining({ kind: "quote", id: "q1", po: "" })]);
  });
  it("a customer_po e-mail still suggests the PO", () => {
    const r = matchInboundEmail({ fromAddress: from, kind: "customer_po", subject: "Purchase order 7731 (ref QUO-0021)", bodyText: "please find our purchase order 7732 against QUO-0021" }, data);
    expect(r.suggestions[0]).toMatchObject({ kind: "quote", id: "q1", po: "7731" });
  });
  it("an Unsure e-mail from the customer that names QUO-0021 in the subject (no PO number) is associated with the quote", () => {
    const r = matchInboundEmail({ fromAddress: from, kind: "unsure", subject: "Quote request: 20 off flange spacers FS-5100 (ref QUO-0021)", bodyText: "This follows our order under ref QUO-0021. Drawing attached." }, data);
    expect(r.suggestions).toEqual([expect.objectContaining({ kind: "quote", id: "q1", po: "" })]);
  });
  it("an e-mail from someone else, or naming nothing of ours, suggests nothing", () => {
    expect(matchInboundEmail({ fromAddress: "x@other.test", kind: "reply", subject: "QUO-0021", bodyText: "" }, data).suggestions).toEqual([]);
    expect(matchInboundEmail({ fromAddress: from, kind: "reply", subject: "hello", bodyText: "no references" }, data).suggestions).toEqual([]);
  });
});
