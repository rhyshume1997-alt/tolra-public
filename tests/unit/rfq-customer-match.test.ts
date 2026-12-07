/**
 * PR 3: which saved customer an RFQ is from (lib/rfq-intake/customer-match.ts). Exact address first, then the exact name, then a
 * same-company-domain SUGGESTION (never gmail.com and the like), else none (Create customer). And the Quote link that carries it.
 */
import { describe, expect, it } from "vitest";

import type { CustomerRecord } from "@/lib/customers";
import { matchRfqCustomer, quoteCustomerName, rfqQuoteHref } from "@/lib/rfq-intake/customer-match";

const customer = (id: string, name: string, email = ""): CustomerRecord => ({ id, name, email, contactName: "", phone: "", address: "", notes: "" });
const acme = customer("c1", "Acme Test Customer Ltd", "buyer@acme-test.co.uk");
const beta = customer("c2", "Beta Engineering", "accounts@beta.example; jo@beta.example");
const gmailCo = customer("c3", "Gmail Garage", "garage@gmail.com");
const all = [acme, beta, gmailCo];

describe("matching an RFQ to a saved customer", () => {
  it("an exact address is the match, shown as matched by email, whatever the sender called themselves", () => {
    expect(matchRfqCustomer(all, { email: "Buyer@Acme-Test.co.uk", customer: "Sam Buyer" })).toEqual({ kind: "email", customer: acme });
    // One of several addresses in the customer's e-mail field, and a "Name <address>" sender.
    expect(matchRfqCustomer(all, { email: "Jo Smith <jo@beta.example>", customer: "Jo Smith" })).toEqual({ kind: "email", customer: beta });
  });

  it("two customers with the same address is a choice, not a guess", () => {
    const twin = customer("c4", "Acme Holdings", "buyer@acme-test.co.uk");
    expect(matchRfqCustomer([twin, ...all], { email: "buyer@acme-test.co.uk", customer: "" })).toEqual({ kind: "suggest", reason: "email", domain: "acme-test.co.uk", customers: [twin, acme] });
  });

  it("with no address match, a customer of exactly the RFQ's name is the match (what the quote used before)", () => {
    expect(matchRfqCustomer(all, { email: "new.person@elsewhere.example", customer: " beta engineering " })).toEqual({ kind: "name", customer: beta });
  });

  it("someone else at the same company domain is only suggested", () => {
    expect(matchRfqCustomer(all, { email: "new.buyer@acme-test.co.uk", customer: "New Buyer" })).toEqual({ kind: "suggest", reason: "domain", domain: "acme-test.co.uk", customers: [acme] });
  });

  it("never suggests by gmail.com, outlook.com and other shared mail domains", () => {
    expect(matchRfqCustomer(all, { email: "someone.else@gmail.com", customer: "Someone Else" })).toEqual({ kind: "none" });
    expect(matchRfqCustomer([customer("c5", "Hot Co", "a@hotmail.co.uk")], { email: "b@hotmail.co.uk", customer: "B" })).toEqual({ kind: "none" });
    // An exact gmail address is still that customer.
    expect(matchRfqCustomer(all, { email: "garage@gmail.com", customer: "x" })).toEqual({ kind: "email", customer: gmailCo });
  });

  it("no address and no name: none (the card offers Create customer)", () => {
    expect(matchRfqCustomer(all, { email: "", customer: "Unknown Ltd" })).toEqual({ kind: "none" });
    expect(matchRfqCustomer([], { email: "buyer@acme-test.co.uk", customer: "Acme" })).toEqual({ kind: "none" });
  });
});

describe("the Quote link", () => {
  it("opens the quote with the matched or chosen customer, and is today's link otherwise", () => {
    const byEmail = matchRfqCustomer(all, { email: "buyer@acme-test.co.uk", customer: "Sam Buyer" });
    expect(rfqQuoteHref("r1", quoteCustomerName(byEmail, undefined, "Sam Buyer"), "Sam Buyer")).toBe("/quotes?rfq=r1&customer=Acme%20Test%20Customer%20Ltd");
    const suggested = matchRfqCustomer(all, { email: "new@acme-test.co.uk", customer: "New" });
    expect(rfqQuoteHref("r1", quoteCustomerName(suggested, undefined, "New"), "New")).toBe("/quotes?rfq=r1");
    expect(rfqQuoteHref("r1", quoteCustomerName(suggested, "Acme Test Customer Ltd", "New"), "New")).toBe("/quotes?rfq=r1&customer=Acme%20Test%20Customer%20Ltd");
    expect(rfqQuoteHref("r 1", null, "Anyone")).toBe("/quotes?rfq=r%201");
  });
});
