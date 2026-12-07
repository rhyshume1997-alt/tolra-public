/**
 * PR 3: which saved customer an RFQ is from (lib/rfq-intake/customer-match.ts). Exact address first, then the exact name, then a
 * same-company-domain SUGGESTION (never gmail.com and the like), else none (Create customer). And the Quote link that carries it.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null }));

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { RfqQuoteButton, type RfqCustomerMatches } from "@/components/rfq/customer-match";
import { type CustomerReader, type CustomerRecord, findCustomerPreferActive, readCustomers } from "@/lib/customers";
import { customerDetail, matchRfqCustomer, quoteCustomerName, rfqQuoteHref, suggestionChoices } from "@/lib/rfq-intake/customer-match";
import { inboxFlowOnFor, rfqCustomerParam } from "@/lib/rfq-intake/inbox-flow-switch";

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

// Codex review #768.
describe("review fixes", () => {
  it("two customers with the RFQ's name are a choice, never the first one", () => {
    const twin = customer("c6", "Beta Engineering", "other@beta-two.example");
    expect(matchRfqCustomer([beta, twin], { email: "new@elsewhere.example", customer: "Beta Engineering" }))
      .toEqual({ kind: "suggest", reason: "name", domain: "elsewhere.example", customers: [beta, twin] });
  });

  it("ymail.com, outlook.co.uk, btconnect.com and the like never suggest a same-company customer", () => {
    for (const domain of ["ymail.com", "outlook.co.uk", "hotmail.fr", "btconnect.com", "rocketmail.com", "plus.com"]) {
      expect(matchRfqCustomer([customer("c7", "Shared Co", `a@${domain}`)], { email: `b@${domain}`, customer: "B" })).toEqual({ kind: "none" });
    }
  });

  const settings = (hiddenNav: string[] | null, fail = false) => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => (fail ? { data: null, error: { message: "x" } } : { data: hiddenNav ? { hidden_nav: hiddenNav } : null, error: null }) }) }) }),
  });

  it("?customer= is honoured only with inbox-flow:on", async () => {
    const org = async () => "org-1";
    expect(await rfqCustomerParam(" Acme Test Customer Ltd ", { db: settings(["inbox-flow:on"]), org })).toBe("Acme Test Customer Ltd");
    expect(await rfqCustomerParam("Acme Test Customer Ltd", { db: settings([]), org })).toBe("");
    expect(await rfqCustomerParam("Acme Test Customer Ltd", { db: settings(null), org })).toBe("");
    expect(await rfqCustomerParam("Acme Test Customer Ltd", { db: settings(["inbox-flow:on"], true), org })).toBe("");
    expect(await rfqCustomerParam("Acme", { db: settings(["inbox-flow:on"]), org: async () => { throw new Error("signed out"); } })).toBe("");
    expect(await inboxFlowOnFor(null, "org-1")).toBe(false);
  });

  // Review follow-ups of #768.
  it("same-name customers are listed with their e-mail or postcode and picked in the quote, never a click that passes the same name", () => {
    const one = { ...customer("c8", "Beta Engineering", "a@beta-one.example"), address: "1 High St, Leeds LS1 4AB" };
    const two = { ...customer("c9", "beta engineering ", ""), address: "2 Low Rd, York YO1 7HH" };
    expect(customerDetail(one)).toBe("a@beta-one.example");
    expect(customerDetail(two)).toBe("YO1 7HH");
    expect(customerDetail({ ...two, address: "Unit 4, Mill Lane" })).toBe("Unit 4");
    expect(suggestionChoices([one, two]).map((c) => [c.name.trim().toLowerCase(), c.pick])).toEqual([["beta engineering", false], ["beta engineering", false]]);
    // Different names among the suggestions can still be clicked; only the shared name can't.
    const other = customer("c10", "Beta Fabrication", "b@beta.example");
    expect(suggestionChoices([one, other, two]).map((c) => c.pick)).toEqual([false, true, false]);
  });

  const matchesFor = (over: Partial<RfqCustomerMatches>): RfqCustomerMatches => ({
    enabled: true, customers: null, loading: false, matchFor: () => null, chosen: () => undefined, choose: () => undefined, quoteHref: () => "/quotes?rfq=r1&customer=Acme", reload: async () => undefined, ...over,
  });

  it("Quote waits while the customers are being read, then links with the match", () => {
    const rfq = { id: "r1", customer: "Sam", email: "sam@acme.example" };
    const waiting = renderToStaticMarkup(createElement(RfqQuoteButton, { rfq, matches: matchesFor({ loading: true }) }));
    expect(waiting).toMatch(/<button[^>]*disabled/);
    expect(waiting).not.toContain("href=");
    expect(renderToStaticMarkup(createElement(RfqQuoteButton, { rfq, matches: matchesFor({}) }))).toContain('href="/quotes?rfq=r1&amp;customer=Acme"');
  });

  it("a Bill To lookup prefers the customer that isn't archived over an archived namesake", () => {
    const old = { ...customer("old", "Beta Engineering"), address: "Old Address" };
    const current = { ...customer("new", "Beta Engineering"), address: "New Address" };
    expect(findCustomerPreferActive([old, current], "beta engineering", new Set(["old"]))?.address).toBe("New Address");
    // Only archived ones: still found (an old document of an archived customer).
    expect(findCustomerPreferActive([old], "Beta Engineering", new Set(["old"]))?.address).toBe("Old Address");
    expect(findCustomerPreferActive([old, current], "Nobody", new Set())).toBeUndefined();
    expect(findCustomerPreferActive([old, current], " ", new Set())).toBeUndefined();
  });

  it("readCustomers reads past the API's 1,000-row cap, page by page", async () => {
    const rows = Array.from({ length: 2_345 }, (_, i) => ({ id: `id-${String(i).padStart(5, "0")}`, name: `Customer ${i}`, contact_name: "", email: "", phone: "", address: "", notes: "" }));
    const ranges: Array<[number, number]> = [];
    const reader = {
      from: () => ({
        select: () => ({
          order: () => Object.assign(Promise.resolve({ data: rows.slice(0, 1_000), error: null }), {
            order: () => ({ range: async (from: number, to: number) => { ranges.push([from, to]); return { data: rows.slice(from, to + 1), error: null }; } }),
          }),
        }),
      }),
    } as unknown as CustomerReader;
    const list = await readCustomers(reader, false);
    expect(list).toHaveLength(2_345);
    expect(ranges[0]).toEqual([0, 999]);
  });
});
