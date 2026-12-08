/**
 * BOUNDARY: unit tests for Track D's acceptance suggestion (lib/acceptance-match.ts, lib/acceptance-load.ts and the banner in
 * components/quotes/quote-acceptance-suggestion.tsx). Real-looking Outlook and Gmail replies. Pins: a clean "go ahead" naming the quote
 * is a YES; anything that looks like a go-ahead but isn't clean is UNSURE (nothing filled in); the customer's newest e-mail decides; our
 * own quoted words, a stranger or a closed quote never count; and nothing is accepted, linked or written without the person's click
 * (the loader only reads; the banner only calls onAccept when clicked).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children, className }: { href: string; children: unknown; className?: string }) => createElement("a", { href, className }, children as never) }));

import { QuoteAcceptanceView, QuoteLinkedElsewhereNote } from "@/components/quotes/quote-acceptance-suggestion";
import { loadQuoteAcceptance, loadQuoteAcceptanceSuggestions, poSearchValues, quoteSearchRef } from "@/lib/acceptance-load";
import { ACCEPTANCE_AUTO_ACCEPT, type AcceptanceEmail, type AcceptanceQuote, type AcceptanceSuggestion, acceptanceHeadline, acceptancePoNumbers, acceptanceSuggestion, acceptanceSuggestions, acceptanceWords, linkedButNamesOther, wholeText, withoutDisclaimer } from "@/lib/acceptance-match";
import { newReplyText } from "@/lib/email-reply-text";

const QUOTE: AcceptanceQuote = {
  id: "q-12", ref: "QUO-0012", status: "sent", rfqId: "rfq-7", createdAt: "2026-12-01T09:00:00Z", customerPo: null,
  customerEmails: ["sarah.jones@acme-engineering.co.uk"],
};

const OUR_QUOTE_QUOTED = [
  "From: Tolra Workshop <quotes@tolra-workshop.co.uk>",
  "Sent: 02 December 2026 10:14",
  "To: Sarah Jones <sarah.jones@acme-engineering.co.uk>",
  "Subject: Quotation QUO-0012 - Machined brackets",
  "",
  "Hi Sarah,",
  "Please find our quotation QUO-0012 attached. Let us know if you'd like to go ahead.",
].join("\n");

const email = (over: Partial<AcceptanceEmail> = {}): AcceptanceEmail => ({
  id: "e-1", fromAddress: "Sarah Jones <sarah.jones@acme-engineering.co.uk>", subject: "RE: Quotation QUO-0012 - Machined brackets",
  bodyText: "", receivedAt: "2026-12-03T11:20:00Z", rfqId: null, ...over,
});

describe("acceptanceSuggestion: says yes", () => {
  it("Outlook reply with a purchase order number: PO 45821, tied by the quote number", () => {
    const s = acceptanceSuggestion(email({ bodyText: `Hi John,\n\nPlease find attached our purchase order PO 45821 for the brackets as quoted.\n\nRegards\nSarah Jones\nPurchasing, Acme Engineering Ltd\n\n${OUR_QUOTE_QUOTED}` }), QUOTE);
    expect(s).toMatchObject({ emailId: "e-1", quoteId: "q-12", quoteRef: "QUO-0012", po: "45821", tie: "named", poDiffers: false });
    expect(acceptanceHeadline(s!)).toBe("Looks like an acceptance / PO 45821: Accept QUO-0012?");
  });

  it("\"go ahead\" with no PO number (addendum f): suggested with po null", () => {
    const s = acceptanceSuggestion(email({ bodyText: `Hi John,\nThat's fine, please go ahead. PO to follow from accounts.\nThanks\nSarah\n\n${OUR_QUOTE_QUOTED}` }), QUOTE);
    expect(s).toMatchObject({ po: null, tie: "named" });
    expect(s!.snippet).toContain("please go ahead");
    expect(acceptanceHeadline(s!)).toBe("Looks like an acceptance: Accept QUO-0012?");
  });

  it("a reply on the RFQ's own thread that never names the quote: UNSURE, since a YES needs the quote's number (round 3, B2)", () => {
    const s = acceptanceSuggestion(email({ subject: "Re: Enquiry - 50 off flanges to drawing FL-220", rfqId: "rfq-7", bodyText: "Morning,\nHappy to proceed at £12.40 each. Can you let me know the lead time?\nDave" }), QUOTE);
    expect(s).toMatchObject({ outcome: "unsure", po: null, tie: "thread", reason: "doesn't name QUO-0012 in the customer's words or the subject" });
    // The same words under the quote's own subject are a YES.
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012 flanges", rfqId: "rfq-7", bodyText: "Morning,\nHappy to proceed at £12.40 each. Can you let me know the lead time?\nDave" }), QUOTE)).toMatchObject({ outcome: "yes", tie: "named" });
  });

  it("an e-mail a person linked to the quote (125): a PO with no go-ahead and no quote number is UNSURE", () => {
    expect(acceptanceSuggestion(email({ subject: "Order", linkedQuoteId: "q-12", bodyText: "Our order number is AC/2291, thanks." }), QUOTE)).toMatchObject({ outcome: "unsure", po: null, tie: "linked", reason: "has PO AC/2291 but no clear go-ahead" });
    expect(acceptanceSuggestion(email({ subject: "Order QUO-0012", linkedQuoteId: "q-12", bodyText: "Please go ahead, our order number is AC/2291." }), QUOTE)).toMatchObject({ outcome: "yes", po: "AC/2291", tie: "linked" });
  });

  it("\"No problem, please go ahead\" and \"Can you go ahead and make these?\" are yes", () => {
    expect(acceptanceWords("No problem, please go ahead.")).not.toBeNull();
    expect(acceptanceWords("Can you go ahead and make these?")).not.toBeNull();
    expect(acceptanceWords("We accept your quotation, thanks.")).not.toBeNull();
    expect(acceptanceWords("Please book them in for w/c 14th.")).not.toBeNull();
  });

  it("a Gmail reply (\"On … wrote:\") and a revised quote (QUO-0012 v2 named as QUO-0012)", () => {
    const body = "Yes please, confirm the order.\n\nOn Tue, 3 Dec 2026 at 09:12, Tolra Workshop <quotes@tolra-workshop.co.uk> wrote:\n> Please find QUO-0012 attached.";
    expect(acceptanceSuggestion(email({ fromAddress: "sarah.jones@acme-engineering.co.uk", subject: "Re: QUO-0012", bodyText: body }), { ...QUOTE, ref: "QUO-0012 v2" })).toMatchObject({ po: null, quoteRef: "QUO-0012 v2" });
  });

  it("someone else at the customer's own domain counts (not a shared mail service)", () => {
    expect(acceptanceSuggestion(email({ fromAddress: "accounts@acme-engineering.co.uk", bodyText: "Official order attached, PO-77812." }), QUOTE)).toMatchObject({ po: "PO-77812" });
  });

  it("flags a PO that differs from the one the quote already holds", () => {
    expect(acceptanceSuggestion(email({ bodyText: "PO 45821 attached." }), { ...QUOTE, customerPo: "45000" })).toMatchObject({ po: "45821", poDiffers: true });
  });
});

describe("acceptanceSuggestion: never a suggestion", () => {
  const says = (bodyText: string, over: Partial<AcceptanceEmail> = {}) => acceptanceSuggestion(email({ bodyText, ...over }), QUOTE);

  it.each([
    "Thanks John, but we won't be going ahead with this one.",
    "We have decided not to proceed at this time.",
    "Unfortunately the customer has declined, so please close this.",
    "We've gone with another supplier on price.",
    "The project is on hold for now, I'll come back to you.",
    "Your price is too high, sorry. PO 45821 cancelled.",
  ])("a no with nothing that looks like a go-ahead: %s", (text) => {
    expect(says(text)).toBeNull();
  });

  // Round 3, B6: a go-ahead with a condition or a question is UNSURE, never dropped and never a YES.
  it.each([
    "Before we go ahead, can you confirm the lead time?",
    "If we go ahead, could you do them in 316 instead?",
    "Shall we go ahead with the full 500 or just 250?",
  ])("a condition or a question around a go-ahead is UNSURE: %s", (text) => {
    expect(says(text)).toMatchObject({ outcome: "unsure", po: null });
  });

  it("our own \"let us know if you'd like to go ahead\" quoted below a plain thank-you", () => {
    expect(says(`Thanks, received. I'll review and come back to you.\n\n${OUR_QUOTE_QUOTED}`)).toBeNull();
    expect(says(`Thanks.\n\n-----Original Message-----\nPlease go ahead? PO 99881`)).toBeNull();
    expect(says("Thanks, will review.\n> Please go ahead with PO 99881")).toBeNull();
  });

  it("a sender who is not the customer, or a shared mail domain", () => {
    expect(says("Please go ahead, PO 45821.", { fromAddress: "someone@other-firm.co.uk" })).toBeNull();
    expect(acceptanceSuggestion(email({ fromAddress: "sarah1972@gmail.com", bodyText: "PO 45821" }), { ...QUOTE, customerEmails: ["dave@gmail.com"] })).toBeNull();
  });

  it.each(["draft", "accepted", "rejected", "expired", "superseded"])("a %s quote", (status) => {
    expect(acceptanceSuggestion(email({ bodyText: "Please go ahead, PO 45821." }), { ...QUOTE, status })).toBeNull();
  });

  it("an e-mail from before the quote was made, or not tied to this quote", () => {
    expect(says("Please go ahead, PO 45821.", { receivedAt: "2026-11-30T08:00:00Z" })).toBeNull();
    expect(says("Please go ahead on QUO-0013, PO 45821.", { subject: "Order QUO-0013" })).toBeNull();
    expect(says("Please go ahead, PO 45821.", { subject: "New enquiry", rfqId: "rfq-other" })).toBeNull();
  });

  it("the first RFQ e-mail on the thread asking for a price is not a yes", () => {
    expect(says("Hi, please quote 50 off flanges to drawing FL-220, rev B. Material EN1A.", { subject: "Enquiry - flanges", rfqId: "rfq-7" })).toBeNull();
  });

  // Review of #757, must-fix 1: one RFQ often has several quotes; an e-mail naming another one is about that one only.
  it("an e-mail on the same RFQ thread that names a different quote is never this quote's acceptance", () => {
    const other = email({ subject: "Re: Enquiry - 50 off flanges", rfqId: "rfq-7", bodyText: "Please proceed with QUO-0013, PO 45821." });
    expect(acceptanceSuggestion(other, QUOTE)).toBeNull();
    expect(acceptanceSuggestion({ ...other, linkedQuoteId: "q-12" }, QUOTE)).toBeNull();
    expect(acceptanceSuggestion(other, { ...QUOTE, id: "q-13", ref: "QUO-0013" })).toMatchObject({ quoteRef: "QUO-0013", po: "45821", tie: "named" });
    // A reply quoting our QUO-0013 e-mail is about QUO-0013 too.
    const quoted = email({ subject: "Re: Enquiry - flanges", rfqId: "rfq-7", bodyText: ["Go ahead please.", "", "From: Tolra Workshop", "Subject: Quotation QUO-0013"].join("\n") });
    expect(acceptanceSuggestion(quoted, QUOTE)).toBeNull();
  });

  // Review of #757, must-fix 2: a PO taken back is not an acceptance.
  it.each([
    "PO 45821 has been cancelled. Please disregard it.",
    "Please disregard PO 45821, sent in error.",
    "Our order 45821 is withdrawn; we'll come back to you.",
    "PO 45821 is void, a new one will follow.",
    "The parts on PO 45821 are no longer required.",
    "Cancellation of PO 45821 attached.",
  ])("a cancelled or withdrawn PO: %s", (text) => {
    expect(says(text)).toBeNull();
  });

  it("our own quote number is never taken as the customer's PO", () => {
    expect(says("Our ref: QUO-0012. Thanks for this.")).toBeNull();
  });
});

// Re-review of #757 (35581233), R1-R4.
describe("re-review of #757", () => {
  const Q13: AcceptanceQuote = { ...QUOTE, id: "q-13", ref: "QUO-0013" };

  // R1, must-fix: a quote named only in our quoted history doesn't make the e-mail about it.
  it("R1: \"go ahead\" under Re: QUO-0012 with the alternative QUO-0013 only in the quoted history is QUO-0012's, never QUO-0013's", () => {
    const body = ["Please go ahead, PO 45821.", "", "From: Tolra Workshop <quotes@tolra-workshop.co.uk>", "Subject: Quotation QUO-0012", "", "QUO-0013 is the alternative in stainless."].join("\n");
    const e = email({ subject: "Re: QUO-0012", rfqId: "rfq-7", bodyText: body });
    expect(acceptanceSuggestion(e, QUOTE)).toMatchObject({ po: "45821", tie: "named" });
    expect(acceptanceSuggestion(e, Q13)).toBeNull();
  });

  it("R1: the quote the customer names in their own words wins over the subject; with the other one in the subject it is UNSURE, not a YES", () => {
    const e = email({ subject: "Re: QUO-0012", bodyText: "Please go ahead with QUO-0013 instead, PO 45821." });
    expect(acceptanceSuggestion(e, QUOTE)).toBeNull();
    expect(acceptanceSuggestion(e, Q13)).toMatchObject({ outcome: "unsure", po: null, tie: "named", reason: "names QUO-0012 too" });
    expect(acceptanceSuggestion({ ...e, subject: "Re: Quotation" }, Q13)).toMatchObject({ outcome: "yes", po: "45821", tie: "named" });
  });

  // R2, must-fix: a later no from the customer takes back an earlier yes.
  it("R2: after a later \"PO 45821 has been cancelled\" the earlier \"go ahead, PO 45821\" is never offered on its own", () => {
    const yes = email({ id: "a", receivedAt: "2026-12-03T10:00:00Z", bodyText: "Please go ahead, PO 45821." });
    const no = email({ id: "c", receivedAt: "2026-12-04T10:00:00Z", bodyText: "PO 45821 has been cancelled, please disregard." });
    expect(acceptanceSuggestions([yes], QUOTE).map((s) => s.emailId)).toEqual(["a"]);
    expect(acceptanceSuggestions([no, yes], QUOTE).map((s) => [s.emailId, s.outcome, s.newer, s.po])).toEqual([["c", "unsure", true, null]]);
    // A new yes after the cancellation is offered again.
    const again = email({ id: "d", receivedAt: "2026-12-05T10:00:00Z", bodyText: "Please go ahead, PO 45900." });
    expect(acceptanceSuggestions([again, no, yes], QUOTE).map((s) => [s.emailId, s.po])).toEqual([["d", "45900"]]);
  });

  it("R2: a no from someone else, about another quote, or an auto-reply takes nothing back", () => {
    const yes = email({ id: "a", receivedAt: "2026-12-03T10:00:00Z", bodyText: "Please go ahead, PO 45821." });
    const no = email({ id: "c", receivedAt: "2026-12-04T10:00:00Z", bodyText: "PO 45821 has been cancelled." });
    expect(acceptanceSuggestions([{ ...no, fromAddress: "x@other-firm.co.uk" }, yes], QUOTE)).toHaveLength(1);
    expect(acceptanceSuggestions([{ ...no, bodyText: "QUO-0013: PO 45900 has been cancelled." }, yes], QUOTE)).toHaveLength(1);
    expect(acceptanceSuggestions([{ ...no, kind: "auto_reply" }, yes], QUOTE)).toHaveLength(1);
  });

  // R3: the no words no longer hide a real yes.
  it.each([
    ["a disclaimer footer", "Please go ahead, our PO 45821.\n\nDISCLAIMER: This email is confidential. If you have received it in error, please notify the sender and disregard it."],
    ["a sign-off and confidentiality notice", "Please go ahead, our PO 45821.\n\nKind regards\nSarah Jones\n\nThis email is confidential and intended solely for the addressee; if received in error please disregard its contents."],
  ])("R3: a real acceptance with %s is still suggested", (_, body) => {
    expect(acceptanceSuggestion(email({ bodyText: body }), QUOTE)).toMatchObject({ outcome: "yes", po: "45821" });
  });

  // Re-review 2: a cancel word anywhere with a go-ahead is UNSURE, shown (never dropped) but with nothing filled in.
  it.each([
    ["\"disregard my previous email\"", "Please disregard my previous email - we'd like to go ahead. PO 45821 attached."],
    ["order small print in the signature", "Please go ahead, PO 45821.\n\nRegards\nSarah\nOrders cancelled within 24 hours of dispatch are subject to a charge."],
  ])("R3: an acceptance with %s is shown as UNSURE, not dropped", (_, body) => {
    expect(acceptanceSuggestion(email({ bodyText: body }), QUOTE)).toMatchObject({ outcome: "unsure", po: null });
  });

  it("R3: a subject naming a different, cancelled quote doesn't hide this quote's e-mail, but two quotes named is UNSURE (ChatGPT M3)", () => {
    const e = email({ subject: "Re: QUO-0013 cancelled", bodyText: "Please proceed with QUO-0012, PO 45821." });
    expect(acceptanceSuggestion(e, QUOTE)).toMatchObject({ outcome: "unsure", po: null, reason: "names QUO-0013 too" });
    expect(acceptanceSuggestion(e, Q13)).toBeNull();
  });

  it.each([
    "Please cancel our order 45821.",
    "Please disregard my previous email - we won't be going ahead.",
    "We withdraw PO 45821.",
  ])("R3: still a no: %s", (body) => {
    expect(acceptanceSuggestion(email({ bodyText: body }), QUOTE)).toBeNull();
  });

  it("withoutDisclaimer cuts only a legal disclaimer, never at a \"Thanks\" line", () => {
    expect(withoutDisclaimer("Thanks\nPlease go ahead.\nThanks\nSarah\nPO cancelled")).toBe("Thanks\nPlease go ahead.\nThanks\nSarah\nPO cancelled");
    expect(withoutDisclaimer("Go ahead.\nConfidentiality notice: disregard it")).toBe("Go ahead.");
  });

  // R4: a person's link overridden by another quote number is explained, not silent.
  it("R4: an e-mail linked to QUO-0012 that names only QUO-0011 is listed with a note saying why", () => {
    const linked = email({ id: "e-l", subject: "Order", linkedQuoteId: "q-12", bodyText: "Please proceed as per QUO-0011, PO 45821." });
    expect(acceptanceSuggestion(linked, QUOTE)).toBeNull();
    const plain = email({ id: "e-2", linkedQuoteId: "q-12", bodyText: "PO 45821" });
    expect(linkedButNamesOther([linked, plain, linked], QUOTE)).toEqual([{ emailId: "e-l", receivedAt: "2026-12-03T11:20:00Z", names: ["QUO-0011"] }]);
    const html = renderToStaticMarkup(createElement(QuoteLinkedElsewhereNote, { linked: linkedButNamesOther([linked], QUOTE)[0], quoteRef: "QUO-0012" }));
    expect(html).toContain("names QUO-0011, not QUO-0012");
    expect(html).toContain("accept it by hand");
    expect(html).toContain("/rfq?email=e-l");
  });
});

// Re-review 2 of #757 (380f62d5), as changed by round 3: the newest e-mail decides, so a later no needs no parsing to stop a yes.
describe("re-review 2 of #757: YES or UNSURE, the newest e-mail decides", () => {
  const Q13: AcceptanceQuote = { ...QUOTE, id: "q-13", ref: "QUO-0013" };
  const yes = email({ id: "a", receivedAt: "2026-12-03T10:00:00Z", bodyText: "Please go ahead, PO 45821." });
  const later = (over: Partial<AcceptanceEmail>) => email({ id: "c", receivedAt: "2026-12-04T10:00:00Z", ...over });
  const newer = (list: AcceptanceSuggestion[]) => list.map((s) => [s.emailId, s.outcome, s.newer, s.po, s.earlier?.po ?? null]);

  // M1: a cancellation by PO number in a fresh e-mail, and "QUO-0012 cancelled", stop the yes being offered.
  it("M1: a fresh e-mail \"PO 45821 has been cancelled\" that names neither quote nor thread stops the PO 45821 yes", () => {
    const fresh = later({ subject: "PO 45821", bodyText: "PO 45821 has been cancelled, please disregard.", rfqId: null });
    expect(acceptanceSuggestion(fresh, QUOTE)).toBeNull();
    expect(newer(acceptanceSuggestions([fresh, yes], QUOTE))).toEqual([["c", "unsure", true, null, "45821"]]);
    expect(acceptanceSuggestions([fresh, yes], QUOTE)[0]).toMatchObject({ tie: "po", earlier: { emailId: "a", outcome: "yes" } });
    // Another PO, in an e-mail not tied to the quote, is not about it: the PO 45821 yes stands.
    expect(acceptanceSuggestions([later({ subject: "PO 99999", bodyText: "PO 99999 has been cancelled." }), yes], QUOTE).map((s) => s.po)).toEqual(["45821"]);
    // On the quote's own thread, any newer e-mail from the customer is enough.
    expect(newer(acceptanceSuggestions([later({ subject: "Re: Enquiry - flanges", rfqId: "rfq-7", bodyText: "PO 99999 cancelled, sorry." }), yes], QUOTE))).toEqual([["c", "unsure", true, null, "45821"]]);
  });

  it("M1: subject \"QUO-0012 cancelled\" with an empty body stops QUO-0012's yes, not QUO-0013's", () => {
    const no = later({ subject: "QUO-0012 cancelled", bodyText: "" });
    expect(acceptanceSuggestion(no, QUOTE)).toBeNull();
    expect(newer(acceptanceSuggestions([no, yes], QUOTE))).toEqual([["c", "unsure", true, null, "45821"]]);
    expect(acceptanceSuggestions([no, { ...yes, subject: "Re: QUO-0013" , bodyText: "Please go ahead, PO 45900." }], Q13)).toMatchObject([{ outcome: "yes", po: "45900" }]);
  });

  // M2: a refusal after a "Thanks" line is not cut off as a signature.
  it.each([
    "Hi John,\nThanks\nUnfortunately PO 45821 has been cancelled.",
    "Hi John,\nMany thanks.\nOur order 45821 is cancelled, sorry.",
    "Morning,\nCheers\nPlease cancel PO 45821.",
  ])("M2: %j is never a suggestion, and the earlier yes is not offered on its own", (body) => {
    const no = later({ bodyText: body });
    expect(acceptanceSuggestion(no, QUOTE)).toBeNull();
    expect(newer(acceptanceSuggestions([no, yes], QUOTE))).toEqual([["c", "unsure", true, null, "45821"]]);
  });

  // M3: the PO only from the words that gave the yes.
  it("M3: a PO in a subject about another quote is never filled in on this quote (and two quotes named is UNSURE)", () => {
    const e = email({ subject: "Re: QUO-0013, PO 99999", bodyText: "Please proceed with QUO-0012, PO 45821." });
    expect(acceptanceSuggestion(e, QUOTE)).toMatchObject({ outcome: "unsure", po: null });
    expect(acceptanceSuggestion({ ...e, subject: "Re: PO 99999" }, QUOTE)).toMatchObject({ outcome: "unsure", po: null, reason: "names more than one PO number (99999, 45821)" });
    expect(acceptanceSuggestion({ ...e, subject: "Re: order" }, QUOTE)).toMatchObject({ outcome: "yes", po: "45821" });
  });

  it("M3: two different POs in the customer's words: UNSURE, nothing filled in", () => {
    expect(acceptanceSuggestion(email({ bodyText: "Please go ahead, PO 45821 and PO 45900." }), QUOTE)).toMatchObject({ outcome: "unsure", po: null });
  });

  // M4: mixed e-mails are UNSURE (shown, nothing filled in) and take nothing back.
  it.each([
    ["Please cancel our order and go ahead with this quote.", QUOTE],
    ["Cancel quote QUO-0013. Please go ahead with QUO-0012, PO 45821.", QUOTE],
    ["We will not be cancelling, please proceed.", QUOTE],
    ["Please go ahead with PO 45821. What are your order cancellation terms?", QUOTE],
  ] as const)("M4: %j is UNSURE", (body, quote) => {
    expect(acceptanceSuggestion(email({ bodyText: body }), quote)).toMatchObject({ outcome: "unsure", po: null, reason: "mentions a cancellation and a go-ahead" });
  });

  it("M4: a later mixed e-mail, or a question about cancellation terms: the newer e-mail is shown, with the earlier yes under it", () => {
    const mixed = later({ bodyText: "Please go ahead with PO 45821. What are your order cancellation terms?" });
    expect(newer(acceptanceSuggestions([mixed, yes], QUOTE))).toEqual([["c", "unsure", true, null, "45821"]]);
    const asks = later({ bodyText: "What are your order cancellation terms?" });
    expect(acceptanceSuggestion(asks, QUOTE)).toBeNull();
    expect(newer(acceptanceSuggestions([asks, yes], QUOTE))).toEqual([["c", "unsure", true, null, "45821"]]);
  });

  it("M4: a PO attached next to a cancel word is UNSURE, not a yes", () => {
    expect(acceptanceSuggestion(email({ bodyText: "Disregard my last email. PO 45900 attached." }), QUOTE)).toMatchObject({ outcome: "unsure", po: null, reason: "mentions a cancellation and a go-ahead" });
  });

  it("the UNSURE banner: neutral, Open email, no PO and no Accept button; rendering it calls nothing", () => {
    const unsure = acceptanceSuggestion(email({ bodyText: "Please cancel our order and go ahead with this quote." }), QUOTE)!;
    const onAccept = vi.fn();
    const html = renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion: unsure, onAccept }));
    expect(html).toContain("Unsure: mentions a cancellation and a go-ahead, check the email");
    expect(html).toContain("Open email");
    expect(html).toContain("/rfq?email=e-1");
    expect(html).not.toContain("Accept QUO-0012");
    expect(onAccept).not.toHaveBeenCalled();
  });
});

describe("Track A's inbox label (inbound_emails.kind)", () => {
  it("labelled acceptance with no words we know: UNSURE (a label never makes a YES), still only on the tied quote, from the customer", () => {
    const body = "Morning John,\nAll good our end, crack on with these.\nSarah";
    expect(acceptanceWords(body)).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: body }), QUOTE)).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "acceptance" }), QUOTE)).toMatchObject({ outcome: "unsure", po: null, tie: "named" });
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "customer_po" }), QUOTE)).toMatchObject({ outcome: "unsure", po: null });
    // A label never acts on its own: no tie, another sender or a closed quote still mean nothing; a no under it is never a YES.
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "acceptance", subject: "Flanges" }), QUOTE)).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "acceptance", fromAddress: "x@other-firm.co.uk" }), QUOTE)).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "acceptance" }), { ...QUOTE, status: "accepted" })).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: "We won't be going ahead.", kind: "acceptance" }), QUOTE)).toMatchObject({ outcome: "unsure", po: null });
  });

  it.each(["auto_reply", "bounce", "system", "supplier_quote", "complaint", "chaser", "remittance"] as const)("labelled %s: never, even with \"please go ahead, PO 45821\"", (kind) => {
    expect(acceptanceSuggestion(email({ bodyText: "Please go ahead, PO 45821.", kind }), QUOTE)).toBeNull();
  });
});

describe("ranking, reply text and the guard", () => {
  it("only the newest e-mail is offered; an earlier yes with a PO is shown under a newer yes without one", () => {
    const list = acceptanceSuggestions([
      email({ id: "a", bodyText: "Please go ahead.", receivedAt: "2026-12-05T10:00:00Z" }),
      email({ id: "b", bodyText: "PO 45821 attached.", receivedAt: "2026-12-04T10:00:00Z" }),
      email({ id: "c", bodyText: "Please proceed.", receivedAt: "2026-12-06T10:00:00Z" }),
      email({ id: "c", bodyText: "Please proceed.", receivedAt: "2026-12-06T10:00:00Z" }),
    ], QUOTE);
    expect(list.map((s) => [s.emailId, s.outcome, s.po, s.earlier?.emailId ?? null, s.earlier?.po ?? null])).toEqual([["c", "yes", null, "b", "45821"]]);
  });

  it("newReplyText keeps only the customer's new words", () => {
    expect(newReplyText(`Go ahead.\r\n\r\n${OUR_QUOTE_QUOTED}`).trim()).toBe("Go ahead.");
  });

  it("never accepts by itself", () => {
    expect(ACCEPTANCE_AUTO_ACCEPT).toBe(false);
  });

  it("quoteSearchRef is safe inside a filter", () => {
    expect(quoteSearchRef("QUO-0012 v2")).toBe("QUO-0012");
    expect(quoteSearchRef("QUO-0012,status.eq.x")).toBeNull();
  });
});

// Round 3 of #757 (reviewer 2, c9a9aca5): the latest e-mail decides, and a YES is strict. The reviewer's own e-mails, word for word.
describe("round 3 of #757: the latest e-mail decides, a strict YES, never a silent drop", () => {
  const Q13: AcceptanceQuote = { ...QUOTE, id: "q-13", ref: "QUO-0013" };
  const yes = email({ id: "a", receivedAt: "2026-12-03T10:00:00Z", bodyText: "Please go ahead, PO 45821." });
  const later = (bodyText: string, over: Partial<AcceptanceEmail> = {}) => email({ id: "c", receivedAt: "2026-12-04T10:00:00Z", bodyText, ...over });
  const shown = (list: AcceptanceSuggestion[]) => list.map((s) => ({ emailId: s.emailId, outcome: s.outcome, newer: s.newer, po: s.po, earlier: s.earlier?.po ?? null }));
  const NEWER = [{ emailId: "c", outcome: "unsure", newer: true, po: null, earlier: "45821" }];

  // B1: an e-mail choosing another quote must never fill this quote's PO.
  it.each([
    ["We'd like to go ahead with QUO-0013 rather than QUO-0012. Our PO is 45821.", "RE: Quotation QUO-0012 - Machined brackets"],
    ["Please proceed with QUO-0013 instead of QUO-0012, PO 45821.", "RE: Quotation QUO-0012 - Machined brackets"],
    ["Please go ahead with QUO-0012. PO 45821 applies to QUO-0013.", "QUO-0012"],
  ])("B1: %j is UNSURE on QUO-0012 and on QUO-0013, nothing filled in", (body, subject) => {
    const e = email({ subject, bodyText: body });
    expect(acceptanceSuggestion(e, QUOTE)).toMatchObject({ outcome: "unsure", po: null });
    expect(acceptanceSuggestion(e, QUOTE)?.reason).toMatch(/^names QUO-0013 too$/);
    const for13 = acceptanceSuggestion(e, Q13);
    expect(for13 === null || (for13.outcome === "unsure" && for13.po === null)).toBe(true);
    expect(acceptanceSuggestions([e], QUOTE).every((s) => s.outcome === "unsure" && s.po === null)).toBe(true);
  });

  // B2: a generic subject plus our quoted history is never a YES, for either quote it names.
  it("B2: \"Please go ahead, PO 45821.\" under \"Re: Enquiry - flanges\", history naming QUO-0012 and QUO-0013: UNSURE for both", () => {
    const body = ["Please go ahead, PO 45821.", "", "From: Tolra Workshop <quotes@tolra-workshop.co.uk>", "Subject: Quotation QUO-0012", "", "Please find QUO-0012 attached. QUO-0013 is the alternative in stainless."].join("\n");
    const e = email({ subject: "Re: Enquiry - flanges", rfqId: "rfq-7", bodyText: body });
    for (const quote of [QUOTE, Q13]) {
      expect(acceptanceSuggestion(e, quote)).toMatchObject({ outcome: "unsure", po: null, tie: "quoted" });
      expect(acceptanceSuggestions([e], quote)).toMatchObject([{ outcome: "unsure", po: null }]);
    }
    // Control: on the thread with the history naming only QUO-0012 it is still not a YES, since the customer never named it.
    const one = email({ subject: "Re: Enquiry - flanges", rfqId: "rfq-7", bodyText: ["Please go ahead, PO 45821.", "", "From: Tolra Workshop", "Subject: Quotation QUO-0012"].join("\n") });
    expect(acceptanceSuggestion(one, QUOTE)).toMatchObject({ outcome: "unsure", po: null });
  });

  // B3: a later refusal stops the earlier yes, with no refusal parsing: the newest e-mail decides.
  it.each([
    "Sorry John, we can't go ahead with this one after all.",
    "We cannot proceed with QUO-0012.",
    "Apologies, we don't want to proceed now - the project has been shelved.",
    "We do not wish to proceed with the order.",
    "Our customer has pulled the job, so we won't need the brackets now.",
    "Please stop work on PO 45821 immediately.",
  ])("B3: after \"Please go ahead, PO 45821\", %j: no Accept, the newer e-mail is shown with the earlier yes", (body) => {
    expect(shown(acceptanceSuggestions([later(body), yes], QUOTE))).toEqual(NEWER);
    expect(shown(acceptanceSuggestions([yes, later(body)], QUOTE))).toEqual(NEWER);
    const own = acceptanceSuggestion(later(body), QUOTE);
    expect(own === null || own.outcome === "unsure").toBe(true);
  });

  it("B3: \"Please stop work on PO 45821 immediately.\" on its own is never a YES", () => {
    expect(acceptanceSuggestion(later("Please stop work on PO 45821 immediately."), QUOTE)).toBeNull();
  });

  // B4: a newer e-mail never takes back a yes it doesn't refer to by guessing: it shows the newer e-mail and the earlier yes.
  it("B4: \"Please do not cancel PO 45821.\" after the PO 45821 yes: shown as newer, the yes still visible under it", () => {
    const keep = later("Please do not cancel PO 45821.");
    const list = acceptanceSuggestions([keep, yes], QUOTE);
    expect(shown(list)).toEqual(NEWER);
    expect(list[0].earlier).toMatchObject({ emailId: "a", outcome: "yes", po: "45821" });
  });

  it("B4: \"Please cancel PO 45821. PO 99999 is unchanged.\" after a PO 99999 yes: shown as newer with the PO 99999 yes under it", () => {
    const yes99 = email({ id: "a", receivedAt: "2026-12-03T10:00:00Z", bodyText: "Please go ahead, PO 99999." });
    expect(shown(acceptanceSuggestions([later("Please cancel PO 45821. PO 99999 is unchanged."), yes99], QUOTE))).toEqual([{ ...NEWER[0], earlier: "99999" }]);
  });

  // B5: a conditional or "not yet" e-mail with a PO never offers Accept.
  it.each([
    "Could you confirm the lead time before we go ahead? PO 45821 is ready to send.",
    "If you can hold the price we will go ahead, PO 45821.",
    "Can you revise the price to £400? Then we'll go ahead, PO 45821.",
    "Not yet - please hold until next week. PO 45821 will follow.",
    "We will raise PO 45821 once you confirm the lead time.",
  ])("B5: %j is UNSURE, nothing filled in", (body) => {
    expect(acceptanceSuggestion(later(body), QUOTE)).toMatchObject({ outcome: "unsure", po: null });
    expect(acceptanceSuggestions([later(body)], QUOTE)).toMatchObject([{ outcome: "unsure", po: null, newer: false }]);
    expect(shown(acceptanceSuggestions([later(body), yes], QUOTE))).toEqual(NEWER);
  });

  // B6: a go-ahead that isn't clean is UNSURE, never dropped.
  it.each([
    "Sorry I didn't reply sooner, please go ahead.",
    "Looks good. Don't hesitate to go ahead.",
  ])("B6: %j is UNSURE, not dropped", (body) => {
    expect(acceptanceSuggestion(later(body), QUOTE)).toMatchObject({ outcome: "unsure", po: null, reason: "reads like a go-ahead with a condition, a question or a \"not\"" });
    expect(acceptanceSuggestions([later(body)], QUOTE)).toHaveLength(1);
  });

  // The n't check: "can't", "don't", "didn't", "won't" (and with a curly apostrophe) all count as a "not" near a go-ahead.
  it.each(["We can't go ahead yet.", "We don’t want to go ahead.", "We didn't say go ahead.", "We won't go ahead."])("n't next to a go-ahead: %j is never a clean yes", (body) => {
    expect(acceptanceWords(body)).toBeNull();
    expect(acceptanceSuggestion(later(body), QUOTE)?.outcome).toBe("unsure");
  });

  // N4: a partial go-ahead with a "not" is not a clean YES either.
  it("N4: \"Please go ahead with lines 1 and 2 only, not line 3. PO 45821.\" is UNSURE", () => {
    expect(acceptanceSuggestion(later("Please go ahead with lines 1 and 2 only, not line 3. PO 45821."), QUOTE)).toMatchObject({ outcome: "unsure", po: null });
  });

  // N2: PO numbers compared without spaces or hyphens and ignoring case, for the newer e-mail and for the search.
  it("N2: a fresh e-mail writing the PO as \"ab45821\" counts as newer than a yes with \"AB-45821\"", () => {
    const yesAb = email({ id: "a", receivedAt: "2026-12-03T10:00:00Z", bodyText: "Please go ahead, PO AB-45821." });
    const fresh = email({ id: "c", receivedAt: "2026-12-04T10:00:00Z", subject: "Order", bodyText: "PO ab45821 has been cancelled.", rfqId: null });
    expect(acceptancePoNumbers([yesAb], QUOTE)).toEqual(["AB-45821"]);
    expect(shown(acceptanceSuggestions([fresh, yesAb], QUOTE))).toEqual([{ ...NEWER[0], earlier: "AB-45821" }]);
    expect(poSearchValues("AB-45821")).toEqual(["AB-45821", "AB45821", "45821"]);
    expect(poSearchValues("45821")).toEqual(["45821"]);
    expect(poSearchValues("PO,status.eq.x")).toEqual([]);
  });

  it("the newest clean YES is offered, and a newer yes with a new PO shows the earlier PO under it", () => {
    const again = later("Please go ahead, PO 45900 replaces our earlier PO.");
    expect(shown(acceptanceSuggestions([again, yes], QUOTE))).toEqual([{ emailId: "c", outcome: "yes", newer: false, po: "45900", earlier: "45821" }]);
    expect(shown(acceptanceSuggestions([later("Please go ahead, PO 45821."), yes], QUOTE))).toEqual([{ emailId: "c", outcome: "yes", newer: false, po: "45821", earlier: null }]);
  });

  it("an auto-reply, someone else or another quote's e-mail is not a newer e-mail from the customer", () => {
    expect(shown(acceptanceSuggestions([later("Out of office until Monday.", { kind: "auto_reply" }), yes], QUOTE))).toEqual([{ emailId: "a", outcome: "yes", newer: false, po: "45821", earlier: null }]);
    expect(shown(acceptanceSuggestions([later("We can't go ahead.", { fromAddress: "x@other-firm.co.uk" }), yes], QUOTE))).toMatchObject([{ emailId: "a", outcome: "yes" }]);
    expect(shown(acceptanceSuggestions([later("Please cancel QUO-0013.", { subject: "QUO-0013" }), yes], QUOTE))).toMatchObject([{ emailId: "a", outcome: "yes" }]);
  });

  it("the newer-email banner: neutral headline, the earlier yes underneath, Open email, no PO and no Accept button", () => {
    const [s] = acceptanceSuggestions([later("Sorry John, we can't go ahead with this one after all."), yes], QUOTE);
    expect(acceptanceHeadline(s)).toBe("Newer email from the customer – check it before accepting");
    const onAccept = vi.fn();
    const html = renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion: s, onAccept }));
    expect(html).toContain("Newer email from the customer – check it before accepting");
    expect(html).toContain("Earlier (");
    expect(html).toContain("go ahead, PO 45821");
    expect(html).toContain("/rfq?email=c");
    expect(html).toContain("/rfq?email=a");
    expect(html).not.toContain("Accept QUO-0012");
    expect(onAccept).not.toHaveBeenCalled();
  });
});

// ChatGPT's review of #757 (8fbfdb73): three e-mails that were a clean YES and aren't. Word for word.
describe("ChatGPT review of #757: the next sentence, a partial go-ahead, two quotes named", () => {
  const Q13: AcceptanceQuote = { ...QUOTE, id: "q-13", ref: "QUO-0013" };

  // M1: a condition in the sentence after the go-ahead.
  it.each([
    "Please go ahead, PO 45821. Subject to approval from our purchasing manager.",
    "Please go ahead. Subject to final sign-off, PO 45821.",
    "Please proceed. Only if delivery is by Friday.",
    "Please go ahead, PO 45821.\n\nWe will need approval from finance first.",
  ])("M1: %j under Re: QUO-0012 is UNSURE, not a YES", (body) => {
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: body }), QUOTE)).toMatchObject({ outcome: "unsure", po: null, reason: "reads like a go-ahead with a condition, a question or a \"not\"" });
  });

  // M2: a partial go-ahead is never a YES for the whole quote.
  it.each([
    "Please go ahead with line 1 only. PO 45821.",
    "Please go ahead with items 2 and 3, PO 45821.",
    "Please go ahead with just the brackets. PO 45821.",
    "Please go ahead with everything except the flanges. PO 45821.",
    "We'd like to proceed with some of the parts, PO 45821.",
  ])("M2: %j is UNSURE", (body) => {
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: body }), QUOTE)).toMatchObject({ outcome: "unsure", po: null });
  });

  // M3: two quote numbers in the subject: UNSURE for both, never a YES on each.
  it("M3: subject \"QUO-0012 / QUO-0013\" with \"Please go ahead, PO 45821.\" is UNSURE on both quotes", () => {
    const e = email({ subject: "QUO-0012 / QUO-0013", bodyText: "Please go ahead, PO 45821." });
    expect(acceptanceSuggestion(e, QUOTE)).toMatchObject({ outcome: "unsure", po: null, reason: "names QUO-0013 too" });
    expect(acceptanceSuggestion(e, Q13)).toMatchObject({ outcome: "unsure", po: null, reason: "names QUO-0012 too" });
    expect(acceptanceSuggestions([e], QUOTE)).toMatchObject([{ outcome: "unsure", po: null }]);
    expect(acceptanceSuggestions([e], Q13)).toMatchObject([{ outcome: "unsure", po: null }]);
  });

  it("controls: a plain go-ahead is still a YES, and a later \"Thanks\" line or a delivery note doesn't spoil it", () => {
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: "Please go ahead, PO 45821.\n\nThanks\nSarah" }), QUOTE)).toMatchObject({ outcome: "yes", po: "45821" });
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: "Please go ahead, PO 45821. Delivery to our Leeds site please." }), QUOTE)).toMatchObject({ outcome: "yes", po: "45821" });
  });

  // Nice-to-have: another revision named explicitly.
  it("an explicit other revision (\"QUO-0012 v1\" on v2) is UNSURE; the same revision, or none, is fine", () => {
    const v2: AcceptanceQuote = { ...QUOTE, ref: "QUO-0012 v2" };
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: "Please go ahead with QUO-0012 v1. PO 45821." }), v2)).toMatchObject({ outcome: "unsure", po: null, reason: "names QUO-0012 v1, not this revision" });
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: "Please go ahead with QUO-0012 v2. PO 45821." }), v2)).toMatchObject({ outcome: "yes", po: "45821" });
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012 v2", bodyText: "Please go ahead, PO 45821." }), QUOTE)).toMatchObject({ outcome: "unsure", reason: "names QUO-0012 v2, not this revision" });
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012 v1", bodyText: "Please go ahead, PO 45821." }), QUOTE)).toMatchObject({ outcome: "yes" });
  });

  // Belt and braces (re-review): the YES banner shows the customer's WHOLE new text and the subject, not one sentence.
  it("the YES banner shows the customer's whole new text and the subject, never our quoted history", () => {
    const body = `Hi John,\nThanks for the quote. Please go ahead with the brackets. Our PO 45821 is attached.\nDelivery to our Leeds site please.\nSarah\n\n${OUR_QUOTE_QUOTED}`;
    const s = acceptanceSuggestion(email({ bodyText: body }), QUOTE)!;
    expect(s).toMatchObject({ outcome: "yes", po: "45821", subject: "RE: Quotation QUO-0012 - Machined brackets" });
    expect(s.wrote).toBe("Hi John,\nThanks for the quote. Please go ahead with the brackets. Our PO 45821 is attached.\nDelivery to our Leeds site please.\nSarah");
    const html = renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion: s, onAccept: vi.fn() }));
    expect(html).toContain("Customer wrote:");
    expect(html).toContain("Delivery to our Leeds site please.");
    expect(html).toContain("Subject:</span> RE: Quotation QUO-0012 - Machined brackets");
    expect(html).not.toContain("Tolra Workshop");
    expect(html).toContain("Looks like an acceptance / PO 45821: Accept QUO-0012?");
    const unsure = acceptanceSuggestion(email({ bodyText: "If you can hold the price we will go ahead, PO 45821." }), QUOTE)!;
    expect(unsure.wrote).toBeNull();
    expect(renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion: unsure, onAccept: vi.fn() }))).not.toContain("Customer wrote");
  });

  it("a long reply is cut at about 400 characters with \"…\"", () => {
    const long = `Please go ahead, PO 45821. ${"We look forward to working with you on this. ".repeat(20)}`;
    const s = acceptanceSuggestion(email({ bodyText: long }), QUOTE)!;
    expect(s.outcome).toBe("yes");
    expect(s.wrote!.length).toBeLessThanOrEqual(401);
    expect(s.wrote!.endsWith("…")).toBe(true);
    expect(wholeText("a\n\n\n\nb")).toBe("a\n\nb");
  });
});

// ChatGPT's re-review of #757 (44230726): a restriction anywhere, and a sentence never ends inside "£12.50".
describe("ChatGPT re-review of #757: restrictions anywhere, prices kept whole", () => {
  // M4: a restriction two sentences after the go-ahead, or in the subject.
  it.each([
    ["QUO-0012", "Please go ahead. Delivery to Glasgow. Subject to finance approval."],
    ["QUO-0012", "Please go ahead. Delivery to Glasgow. Line 1 only."],
    ["QUO-0012", "Please go ahead, PO 45821. Thanks, delivery to Glasgow please. We only need the first 10 for now."],
    ["QUO 0012 subject to finance approval", "Please go ahead."],
  ])("M4: subject %j, body %j is UNSURE, not a YES", (subject, body) => {
    expect(acceptanceSuggestion(email({ subject, bodyText: body }), QUOTE)).toMatchObject({ outcome: "unsure", po: null });
    expect(acceptanceSuggestions([email({ subject, bodyText: body })], QUOTE)).toMatchObject([{ outcome: "unsure", po: null }]);
  });

  it("M4: the soft words stay near the go-ahead only, so \"let me know if\" in a later line doesn't spoil a YES", () => {
    expect(acceptanceSuggestion(email({ bodyText: "Please go ahead, PO 45821.\nThanks for your help on this.\nLet me know if you need anything else." }), QUOTE)).toMatchObject({ outcome: "yes", po: "45821" });
  });

  // M5: a sentence ends only at . ! ? followed by a space or the end, or at a line break.
  it("M5: \"Please go ahead at £12.50 each, PO 45821.\" is a YES and the banner shows £12.50, never £12.", () => {
    const s = acceptanceSuggestion(email({ bodyText: "Please go ahead at £12.50 each, PO 45821." }), QUOTE)!;
    expect(s).toMatchObject({ outcome: "yes", po: "45821" });
    expect(s.wrote).toBe("Please go ahead at £12.50 each, PO 45821.");
    expect(renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion: s, onAccept: vi.fn() }))).toContain("£12.50 each");
  });

  it("M5: \"Ref.45\" or a price doesn't split a sentence, so a condition after it is still near the go-ahead", () => {
    expect(acceptanceSuggestion(email({ bodyText: "Please go ahead at £12.50 each if the lead time is 2 weeks." }), QUOTE)).toMatchObject({ outcome: "unsure" });
    expect(acceptanceSuggestion(email({ bodyText: "Our Ref.45 - please go ahead, PO 45821." }), QUOTE)).toMatchObject({ outcome: "yes", po: "45821" });
    expect(acceptanceSuggestion(email({ bodyText: "Ref.45 is fine, then please go ahead." }), QUOTE)).toMatchObject({ outcome: "unsure" });
  });

  it("the provisional-number line only when the quote holds no PO", () => {
    const s = acceptanceSuggestion(email({ bodyText: "Please go ahead." }), { ...QUOTE, customerPo: "45000" })!;
    expect(s).toMatchObject({ outcome: "yes", po: null, quoteHasPo: true });
    const html = renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion: s, onAccept: vi.fn() }));
    expect(html).toContain("the quote keeps the PO it already holds");
    expect(html).not.toContain("provisional number");
    expect(renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion: acceptanceSuggestion(email({ bodyText: "Please go ahead." }), QUOTE)!, onAccept: vi.fn() }))).toContain("provisional number");
  });
});

type Call = { table?: string; op: string; args: unknown[] };
/**
 * A fake Supabase client: answers reads per table and records every call, so a write or rpc would show up. `linked` answers the
 * read of e-mails linked to the quote (125); `noKind` plays a database without p184, where selecting `kind` fails; `poRows` answer
 * only the search for e-mails naming a PO (a quoted ilike value).
 */
function fakeDb(tables: Record<string, Array<Record<string, unknown>>>, options: { noKind?: boolean; poRows?: Array<Record<string, unknown>>; poError?: boolean; mainError?: boolean } = {}) {
  const calls: Call[] = [];
  const builder = (table: string) => {
    const b: Record<string, unknown> = {};
    let columns = "";
    let linked = false;
    let filter = "";
    const chain = (op: string) => (...args: unknown[]) => {
      calls.push({ table, op, args });
      if (op === "select") columns = String(args[0] ?? "");
      if (op === "or" && !String(args[0]).startsWith("from_address")) filter = String(args[0] ?? "");
      if (op === "eq" && args[0] === "linked_quote_id") linked = true;
      return b;
    };
    for (const op of ["select", "eq", "or", "gte", "order", "limit", "in", "not", "contains"]) b[op] = chain(op);
    for (const op of ["insert", "update", "upsert", "delete"]) b[op] = chain(op);
    b.maybeSingle = () => { calls.push({ table, op: "maybeSingle", args: [] }); return Promise.resolve({ data: tables[table]?.[0] ?? null, error: null }); };
    b.then = (resolve: (v: unknown) => unknown) => {
      const asksKind = columns.split(",").some((c) => c.trim() === "kind");
      if (options.noKind && asksKind) return resolve({ data: null, error: { code: "42703", message: "column inbound_emails.kind does not exist" } });
      // The PO search is the quoted ilike read that doesn't look for the quote number; the main read does.
      const poRead = filter.includes('ilike."*') && !/QUO/i.test(filter);
      const mainRead = /QUO/i.test(filter);
      if ((options.poError && poRead) || (options.mainError && mainRead)) return resolve({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
      // Like PostgREST, a row carries only the columns asked for: an e-mail read without `kind` comes back without its label.
      const rows = (linked ? tables.linked : options.poRows && poRead ? options.poRows : tables[table]) ?? [];
      return resolve({ data: asksKind ? rows : rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "kind"))), error: null });
    };
    return b;
  };
  return {
    calls,
    db: { from: (table: string) => builder(table), rpc: (...args: unknown[]) => { calls.push({ op: "rpc", args }); return Promise.resolve({ data: null, error: null }); } },
  };
}

describe("loadQuoteAcceptanceSuggestions reads only", () => {
  const tables = {
    quotes: [{ id: "q-12", quote_ref: "QUO-0012", status: "sent", rfq_id: "rfq-7", created_at: "2026-12-01T09:00:00Z", customer: "Acme Engineering Ltd", customer_po: null }],
    customers: [{ email: "sarah.jones@acme-engineering.co.uk" }],
    rfqs: [{ email: "sarah.jones@acme-engineering.co.uk" }],
    inbound_emails: [{ id: "e-9", rfq_id: null, from_address: "sarah.jones@acme-engineering.co.uk", subject: "RE: Quotation QUO-0012", received_at: "2026-12-03T11:20:00Z", body_text: "Please go ahead, PO 45821.\n\nFrom: Tolra" }],
  };

  it("finds the suggestion and makes no write, link or rpc: nothing is accepted without the click", async () => {
    const { db, calls } = fakeDb(tables);
    const found = await loadQuoteAcceptanceSuggestions(db as never, "q-12");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ quoteRef: "QUO-0012", po: "45821", emailId: "e-9" });
    expect(calls.filter((c) => ["insert", "update", "upsert", "delete", "rpc"].includes(c.op))).toEqual([]);
  });

  it("an accepted quote loads no e-mails at all", async () => {
    const { db, calls } = fakeDb({ ...tables, quotes: [{ ...tables.quotes[0], status: "accepted" }] });
    expect(await loadQuoteAcceptanceSuggestions(db as never, "q-12")).toEqual([]);
    expect(calls.some((c) => c.table === "inbound_emails")).toBe(false);
  });
  // Review of #757, nice-to-have 3: a linked e-mail keeps its inbox label, so a linked remittance is still excluded.
  it("a linked e-mail is read with its label: a linked remittance is never a suggestion", async () => {
    const remittance = { id: "e-r", rfq_id: null, from_address: "sarah.jones@acme-engineering.co.uk", subject: "Remittance", received_at: "2026-12-04T10:00:00Z", body_text: "Remittance for PO 45821, paid by BACS." };
    const { db } = fakeDb({ ...tables, inbound_emails: [], linked: [{ ...remittance, kind: "remittance" }] });
    expect(await loadQuoteAcceptanceSuggestions(db as never, "q-12")).toEqual([]);
    // Without p184 (no kind column) both reads fall back and still find the plain linked e-mail.
    // It has a PO but no go-ahead and no quote number, so it is only UNSURE, with nothing filled in.
    const before = fakeDb({ ...tables, inbound_emails: [], linked: [remittance] }, { noKind: true });
    expect(await loadQuoteAcceptanceSuggestions(before.db as never, "q-12")).toEqual([expect.objectContaining({ emailId: "e-r", tie: "linked", outcome: "unsure", po: null })]);
  });

  // Re-review 2 of #757, M1: the customer's e-mails naming the quote's PO are read too, so a fresh "PO 45821 cancelled" counts.
  it("reads the e-mails naming the quote's PO, and a newer one there stops the yes being offered on its own", async () => {
    const cancel = { id: "e-x", rfq_id: null, from_address: "sarah.jones@acme-engineering.co.uk", subject: "PO 45821", received_at: "2026-12-04T10:00:00Z", body_text: "PO 45821 has been cancelled, please disregard." };
    const { db, calls } = fakeDb(tables, { poRows: [cancel] });
    expect(await loadQuoteAcceptanceSuggestions(db as never, "q-12")).toEqual([expect.objectContaining({ emailId: "e-x", outcome: "unsure", newer: true, po: null, earlier: expect.objectContaining({ emailId: "e-9", po: "45821" }) })]);
    expect(calls.some((c) => c.table === "inbound_emails" && c.op === "or" && String(c.args[0]).includes('subject.ilike."*45821*"'))).toBe(true);
    expect(calls.filter((c) => ["insert", "update", "upsert", "delete", "rpc"].includes(c.op))).toEqual([]);
  });

  // ChatGPT's review of #757 (nice-to-have): the compact "QUO0012" is searched too.
  it("searches the quote number as written, compact and spaced (QUO-0012, QUO0012, QUO 0012), quoted", async () => {
    const { db, calls } = fakeDb(tables);
    await loadQuoteAcceptance(db as never, "q-12");
    const ties = String(calls.find((c) => c.table === "inbound_emails" && c.op === "or")?.args[0]);
    expect(ties).toContain('subject.ilike."*QUO-0012*"');
    expect(ties).toContain('subject.ilike."*QUO0012*"');
    expect(ties).toContain('body_text.ilike."*QUO0012*"');
    expect(ties).toContain('subject.ilike."*QUO 0012*"');
    expect(ties).toContain('body_text.ilike."*QUO 0012*"');
  });

  // ChatGPT's review of #757 (nice-to-have): a failed PO read is "Couldn't check", never "no newer e-mail".
  it("a failed read of the e-mails naming the PO says it couldn't check, on the banner too", async () => {
    const { db, calls } = fakeDb(tables, { poError: true });
    const found = await loadQuoteAcceptance(db as never, "q-12");
    expect(found).toMatchObject({ unchecked: true, suggestions: [{ outcome: "yes", po: "45821" }] });
    const html = renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion: found.suggestions[0], unchecked: true, onAccept: vi.fn() }));
    expect(html).toContain("Couldn’t check all of the customer’s emails about this quote");
    expect(calls.filter((c) => ["insert", "update", "upsert", "delete", "rpc"].includes(c.op))).toEqual([]);
    expect((await loadQuoteAcceptance(fakeDb(tables).db as never, "q-12")).unchecked).toBe(false);
  });

  // ChatGPT's re-review (nice-to-have): a failed main read sets the same flag, so a linked yes still warns.
  it("a failed main read of the quote's e-mails also says it couldn't check", async () => {
    const linkedYes = { id: "e-l", rfq_id: null, from_address: "sarah.jones@acme-engineering.co.uk", subject: "RE: QUO-0012", received_at: "2026-12-04T10:00:00Z", body_text: "Please go ahead, PO 45821." };
    const { db } = fakeDb({ ...tables, linked: [linkedYes] }, { mainError: true });
    expect(await loadQuoteAcceptance(db as never, "q-12")).toMatchObject({ unchecked: true, suggestions: [{ emailId: "e-l", outcome: "yes" }] });
  });

  // Re-review 2 of #757, N2: the linked note shows even when we hold no address for the customer.
  it("the linked-elsewhere note without any customer address", async () => {
    const other = { id: "e-o", rfq_id: null, from_address: "x@acme-engineering.co.uk", subject: "Order", received_at: "2026-12-04T10:00:00Z", body_text: "As per QUO-0011, PO 45821." };
    const { db } = fakeDb({ ...tables, customers: [], rfqs: [], inbound_emails: [], linked: [other] });
    expect(await loadQuoteAcceptance(db as never, "q-12")).toMatchObject({ suggestions: [], linkedElsewhere: [{ emailId: "e-o", names: ["QUO-0011"] }] });
  });

  // Re-review of #757, R4: the loader returns the linked e-mail that names another quote, for the note.
  it("loadQuoteAcceptance returns a linked e-mail naming another quote, and still writes nothing", async () => {
    const other = { id: "e-o", rfq_id: null, from_address: "sarah.jones@acme-engineering.co.uk", subject: "Order", received_at: "2026-12-04T10:00:00Z", body_text: "Please proceed as per QUO-0011, PO 45821." };
    const { db, calls } = fakeDb({ ...tables, inbound_emails: [], linked: [other] });
    expect(await loadQuoteAcceptance(db as never, "q-12")).toEqual({ quoteRef: "QUO-0012", suggestions: [], linkedElsewhere: [{ emailId: "e-o", receivedAt: "2026-12-04T10:00:00Z", names: ["QUO-0011"] }], unchecked: false });
    expect(calls.filter((c) => ["insert", "update", "upsert", "delete", "rpc"].includes(c.op))).toEqual([]);
  });
});

describe("the banner", () => {
  const suggestion = acceptanceSuggestion(email({ bodyText: "Please go ahead, PO 45821." }), QUOTE)!;

  it("says what it found and offers the click; rendering it calls nothing", () => {
    const onAccept = vi.fn();
    const html = renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion, onAccept }));
    expect(html).toContain("Looks like an acceptance / PO 45821: Accept QUO-0012?");
    expect(html).toContain("Accept QUO-0012…");
    expect(html).toContain("Customer wrote:");
    expect(html).toContain("Please go ahead, PO 45821.");
    expect(html).toContain("/rfq?email=e-1");
    expect(html).toContain("Nothing is accepted until you check the details and click Confirm Accepted.");
    expect(onAccept).not.toHaveBeenCalled();
  });
});

// Neon's review of #757 (re-checked at 594f50ee): every case word for word.
describe("Neon's review of #757: a newer e-mail about another quote, order objects, counter-offers, year-style POs", () => {
  const yes = email({ id: "a", subject: "Re: QUO-0012", receivedAt: "2026-12-03T10:00:00Z", bodyText: "Please go ahead, PO 45821." });
  const later = (bodyText: string, over: Partial<AcceptanceEmail> = {}) => email({ id: "c", subject: "Re: QUO-0012", receivedAt: "2026-12-04T10:00:00Z", bodyText, ...over });
  const shown = (list: AcceptanceSuggestion[]) => list.map((s) => ({ emailId: s.emailId, outcome: s.outcome, newer: s.newer, po: s.po, earlier: s.earlier?.po ?? null }));
  const NEWER = [{ emailId: "c", outcome: "unsure", newer: true, po: null, earlier: "45821" }];

  // M1: a newer e-mail that names ANOTHER quote, tied to this one another way, is still the newest: the old YES is never offered alone.
  it.each([
    ["Sorry, disregard my last email – please go ahead with QUO-0013 instead, PO 45821.", {}],
    ["Sorry, disregard my last email - please go ahead with QUO-0013 instead, PO 45821.", {}],
    ["Cancel PO 45821, going with QUO-0013", {}],
    ["Cancel PO 45821, we are going with QUO-0013 instead.", {}],
    ["Please go ahead with QUO-0013 instead.", { subject: "Re: Enquiry - machined brackets", rfqId: "rfq-7" }],
    ["Please go ahead with QUO-0013 instead.", { subject: "Re: QUO-0012", rfqId: "rfq-7" }],
    ["Please go ahead with QUO-0013, PO 45821.", { subject: "Order" }],
    ["Please go ahead with QUO-0013 instead.", { subject: "Order", linkedQuoteId: "q-12" }],
  ] as Array<[string, Partial<AcceptanceEmail>]>)("M1: after \"Please go ahead, PO 45821.\" (Re: QUO-0012), a newer %j is UNSURE / newer, no PO", (body, over) => {
    const newer = later(body, over);
    expect(shown(acceptanceSuggestions([yes, newer], QUOTE))).toEqual(NEWER);
    // It never gives QUO-0012 its own YES (or UNSURE) on its own.
    expect(acceptanceSuggestion(newer, QUOTE)).toBeNull();
    expect(acceptanceSuggestions([newer], QUOTE)).toEqual([]);
  });

  it("M1: a newer e-mail about another quote that doesn't tie to this one changes nothing", () => {
    const other = later("Please go ahead with QUO-0013, PO 77001.", { subject: "QUO-0013" });
    expect(acceptanceSuggestions([yes, other], QUOTE)).toMatchObject([{ emailId: "a", outcome: "yes", po: "45821", newer: false }]);
  });

  it("M1: the other quote's own e-mail never adds a PO to this quote's search", () => {
    const moved = later("Please go ahead with QUO-0013 instead, PO 99123.", { subject: "Re: QUO-0012" });
    expect(acceptancePoNumbers([yes, moved], QUOTE)).toEqual(["45821"]);
  });

  // M2: "please make / supply / manufacture" needs an order object.
  it.each([
    "Please make sure the drawings are rev C.",
    "Please make the changes we discussed and send a revised quote.",
    "Please supply a revised quote for 100 off.",
    "Please supply your ISO 9001 certificate.",
    "Please make it in 316 stainless instead.",
  ])("M2: %j is not a YES", (body) => {
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: body }), QUOTE)?.outcome).not.toBe("yes");
    expect(acceptanceWords(body)).toBeNull();
  });

  it.each([
    "Please supply the parts. Our PO is 45821.",
    "Please manufacture them, PO 45821.",
    "Please supply 500 off as quoted, PO 45821.",
  ])("M2: an order object still reads as a go-ahead: %j", (body) => {
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: body }), QUOTE)).toMatchObject({ outcome: "yes", po: "45821" });
  });

  // M3: a "can / could you … ?" request with a price or a change is a counter-offer.
  it.each([
    "Can you proceed at £10 each instead of £12?",
    "Could you go ahead without a PO?",
    "Can you proceed at £10 each instead of £12.",
  ])("M3: %j is UNSURE, not a YES", (body) => {
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: body }), QUOTE)).toMatchObject({ outcome: "unsure", po: null });
  });

  it("M3: a plain \"can you go ahead?\" request is still a YES", () => {
    expect(acceptanceSuggestion(email({ subject: "Re: QUO-0012", bodyText: "Can you go ahead please? PO 45821." }), QUOTE)).toMatchObject({ outcome: "yes", po: "45821" });
  });

  // M4: no bare year or short number in the PO search.
  it("M4: poSearchValues(\"2026-041\") never adds a bare \"2026\", and a digits-only term needs 5 digits", () => {
    expect(poSearchValues("2026-041")).toEqual(["2026-041", "2026041"]);
    expect(poSearchValues("4582")).toEqual([]);
    expect(poSearchValues("PO-2026")).toEqual(["PO-2026", "PO2026"]);
    expect(poSearchValues("AB-45821")).toEqual(["AB-45821", "AB45821", "45821"]);
  });
});

describe("Neon's review of #757, M4: the PO read is the customer's own mail, and a full read says so", () => {
  const tables = {
    quotes: [{ id: "q-12", quote_ref: "QUO-0012", status: "sent", rfq_id: "rfq-7", created_at: "2026-12-01T09:00:00Z", customer: "Acme Engineering Ltd", customer_po: "2026-041" }],
    customers: [{ email: "sarah.jones@acme-engineering.co.uk" }],
    rfqs: [{ email: "sarah.jones@acme-engineering.co.uk" }],
    inbound_emails: [{ id: "e-9", rfq_id: null, from_address: "sarah.jones@acme-engineering.co.uk", subject: "RE: Quotation QUO-0012", received_at: "2026-12-03T11:20:00Z", body_text: "Please go ahead, PO 2026-041." }],
  };

  it("searches 2026-041 without a bare 2026, from the customer's addresses only", async () => {
    const { db, calls } = fakeDb(tables);
    const found = await loadQuoteAcceptance(db as never, "q-12");
    expect(found).toMatchObject({ unchecked: false, suggestions: [{ emailId: "e-9", outcome: "yes", po: "2026-041" }] });
    const ors = calls.filter((c) => c.table === "inbound_emails" && c.op === "or").map((c) => String(c.args[0]));
    const byPo = ors.find((f) => f.includes('ilike."*2026-041*"'));
    expect(byPo).toBeDefined();
    expect(byPo).not.toContain('"*2026*"');
    expect(ors).toContain('from_address.ilike."*sarah.jones@acme-engineering.co.uk*"');
  });

  it("a PO read that comes back full (20 e-mails) says it couldn't check: a newer \"PO 2026-041 has been cancelled\" may be missed", async () => {
    const noise = Array.from({ length: 20 }, (_, i) => ({ id: `n-${i}`, rfq_id: null, from_address: "sarah.jones@acme-engineering.co.uk", subject: `Meeting ${i}`, received_at: "2026-12-05T10:00:00Z", body_text: "See you in 2026-041 room." }));
    const { db } = fakeDb(tables, { poRows: noise });
    expect(await loadQuoteAcceptance(db as never, "q-12")).toMatchObject({ unchecked: true });
  });
});
