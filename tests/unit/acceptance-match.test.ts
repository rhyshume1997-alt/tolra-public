/**
 * BOUNDARY: unit tests for Track D's acceptance suggestion (lib/acceptance-match.ts, lib/acceptance-load.ts and the banner in
 * components/quotes/quote-acceptance-suggestion.tsx). Real-looking Outlook and Gmail replies. Pins: a PO or plain "go ahead" on the
 * quote's own thread is suggested; a no, a condition, our own quoted words, a stranger or a closed quote never is; and nothing is
 * accepted, linked or written without the person's click (the loader only reads; the banner only calls onAccept when clicked).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children, className }: { href: string; children: unknown; className?: string }) => createElement("a", { href, className }, children as never) }));

import { QuoteAcceptanceView, QuoteLinkedElsewhereNote } from "@/components/quotes/quote-acceptance-suggestion";
import { loadQuoteAcceptance, loadQuoteAcceptanceSuggestions, quoteSearchRef } from "@/lib/acceptance-load";
import { ACCEPTANCE_AUTO_ACCEPT, type AcceptanceEmail, type AcceptanceQuote, acceptanceHeadline, acceptanceSuggestion, acceptanceSuggestions, acceptanceVerdict, acceptanceWords, linkedButNamesOther, withoutDisclaimer } from "@/lib/acceptance-match";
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

  it("a reply on the RFQ's own thread that never names the quote: tied by the thread", () => {
    const s = acceptanceSuggestion(email({ subject: "Re: Enquiry - 50 off flanges to drawing FL-220", rfqId: "rfq-7", bodyText: "Morning,\nHappy to proceed at £12.40 each. Can you let me know the lead time?\nDave" }), QUOTE);
    expect(s).toMatchObject({ po: null, tie: "thread" });
  });

  it("an e-mail a person linked to the quote (125)", () => {
    expect(acceptanceSuggestion(email({ subject: "Order", linkedQuoteId: "q-12", bodyText: "Our order number is AC/2291, thanks." }), QUOTE)).toMatchObject({ po: "AC/2291", tie: "linked" });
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
    "Before we go ahead, can you confirm the lead time?",
    "If we go ahead, could you do them in 316 instead?",
    "Shall we go ahead with the full 500 or just 250?",
    "Your price is too high, sorry. PO 45821 cancelled.",
  ])("a no, a condition or a question: %s", (text) => {
    expect(says(text)).toBeNull();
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

  it("R1: the quote the customer names in their own words wins over the subject", () => {
    const e = email({ subject: "Re: QUO-0012", bodyText: "Please go ahead with QUO-0013 instead, PO 45821." });
    expect(acceptanceSuggestion(e, QUOTE)).toBeNull();
    expect(acceptanceSuggestion(e, Q13)).toMatchObject({ po: "45821", tie: "named" });
  });

  // R2, must-fix: a later no from the customer takes back an earlier yes.
  it("R2: a later \"PO 45821 has been cancelled\" takes back the earlier \"go ahead, PO 45821\"", () => {
    const yes = email({ id: "a", receivedAt: "2026-12-03T10:00:00Z", bodyText: "Please go ahead, PO 45821." });
    const no = email({ id: "c", receivedAt: "2026-12-04T10:00:00Z", bodyText: "PO 45821 has been cancelled, please disregard." });
    expect(acceptanceSuggestions([yes], QUOTE).map((s) => s.emailId)).toEqual(["a"]);
    expect(acceptanceSuggestions([no, yes], QUOTE)).toEqual([]);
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

  it("R3: a subject naming a different, cancelled quote doesn't hide this quote's yes", () => {
    const e = email({ subject: "Re: QUO-0013 cancelled", bodyText: "Please proceed with QUO-0012, PO 45821." });
    expect(acceptanceSuggestion(e, QUOTE)).toMatchObject({ po: "45821" });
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

// Re-review 2 of #757 (380f62d5): every e-mail is YES, NO or UNSURE.
describe("re-review 2 of #757: YES, NO or UNSURE", () => {
  const Q13: AcceptanceQuote = { ...QUOTE, id: "q-13", ref: "QUO-0013" };
  const yes = email({ id: "a", receivedAt: "2026-12-03T10:00:00Z", bodyText: "Please go ahead, PO 45821." });
  const later = (over: Partial<AcceptanceEmail>) => email({ id: "c", receivedAt: "2026-12-04T10:00:00Z", ...over });
  const verdict = (e: AcceptanceEmail, quote = QUOTE) => acceptanceVerdict(e, { subject: e.subject ?? "", text: newReplyText(e.bodyText) }, quote);

  // M1: a cancellation by PO number in a fresh e-mail, and "QUO-0012 cancelled", take the yes back.
  it("M1: a fresh e-mail \"PO 45821 has been cancelled\" that names neither quote nor thread takes back the PO 45821 yes", () => {
    const fresh = later({ subject: "PO 45821", bodyText: "PO 45821 has been cancelled, please disregard.", rfqId: null });
    expect(acceptanceSuggestion(fresh, QUOTE)).toBeNull();
    expect(acceptanceSuggestions([fresh, yes], QUOTE)).toEqual([]);
    // Another PO cancelled, untied or on the same thread, leaves the PO 45821 yes alone.
    expect(acceptanceSuggestions([later({ subject: "PO 99999", bodyText: "PO 99999 has been cancelled." }), yes], QUOTE).map((s) => s.po)).toEqual(["45821"]);
    expect(acceptanceSuggestions([later({ subject: "Re: Enquiry - flanges", rfqId: "rfq-7", bodyText: "PO 99999 cancelled, sorry." }), yes], QUOTE).map((s) => s.po)).toEqual(["45821"]);
  });

  it("M1: subject \"QUO-0012 cancelled\" with an empty body is a NO for QUO-0012", () => {
    const no = later({ subject: "QUO-0012 cancelled", bodyText: "" });
    expect(verdict(no)).toEqual({ outcome: "no", pos: [] });
    expect(acceptanceSuggestions([no, yes], QUOTE)).toEqual([]);
    expect(acceptanceSuggestions([no, { ...yes, subject: "Re: QUO-0013" , bodyText: "Please go ahead, PO 45900." }], Q13)).toHaveLength(1);
  });

  // M2: a refusal after a "Thanks" line is not cut off as a signature.
  it.each([
    "Hi John,\nThanks\nUnfortunately PO 45821 has been cancelled.",
    "Hi John,\nMany thanks.\nOur order 45821 is cancelled, sorry.",
    "Morning,\nCheers\nPlease cancel PO 45821.",
  ])("M2: %j is a NO, never a suggestion, and takes back the earlier yes", (body) => {
    const no = later({ bodyText: body });
    expect(acceptanceSuggestion(no, QUOTE)).toBeNull();
    expect(verdict(no)?.outcome).toBe("no");
    expect(acceptanceSuggestions([no, yes], QUOTE)).toEqual([]);
  });

  // M3: the PO only from the words that gave the yes.
  it("M3: a PO in a subject about another quote is never filled in on this quote", () => {
    const e = email({ subject: "Re: QUO-0013, PO 99999", bodyText: "Please proceed with QUO-0012, PO 45821." });
    expect(acceptanceSuggestion(e, QUOTE)).toMatchObject({ outcome: "yes", po: "45821" });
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

  it("M4: a later mixed e-mail, or a question about cancellation terms, takes nothing back; the newest unsure comes first", () => {
    const mixed = later({ bodyText: "Please go ahead with PO 45821. What are your order cancellation terms?" });
    expect(acceptanceSuggestions([mixed, yes], QUOTE).map((s) => [s.emailId, s.outcome, s.po])).toEqual([["c", "unsure", null], ["a", "yes", "45821"]]);
    const asks = later({ bodyText: "What are your order cancellation terms?" });
    expect(acceptanceSuggestion(asks, QUOTE)).toBeNull();
    expect(acceptanceSuggestions([asks, yes], QUOTE).map((s) => s.emailId)).toEqual(["a"]);
  });

  it("M4: a PO next to a cancel word with no go-ahead is UNSURE, not a yes", () => {
    expect(acceptanceSuggestion(email({ bodyText: "Disregard my last email. PO 45900 attached." }), QUOTE)).toMatchObject({ outcome: "unsure", po: null, reason: "mentions a cancellation and a PO number" });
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
  it("labelled acceptance with no words we know: suggested, still only on the tied quote, from the customer", () => {
    const body = "Morning John,\nAll good our end, crack on with these.\nSarah";
    expect(acceptanceWords(body)).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: body }), QUOTE)).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "acceptance" }), QUOTE)).toMatchObject({ po: null, tie: "named" });
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "customer_po" }), QUOTE)).toMatchObject({ po: null });
    // A label never acts on its own: no tie, another sender, a closed quote or a no still mean nothing.
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "acceptance", subject: "Flanges" }), QUOTE)).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "acceptance", fromAddress: "x@other-firm.co.uk" }), QUOTE)).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: body, kind: "acceptance" }), { ...QUOTE, status: "accepted" })).toBeNull();
    expect(acceptanceSuggestion(email({ bodyText: "We won't be going ahead.", kind: "acceptance" }), QUOTE)).toBeNull();
  });

  it.each(["auto_reply", "bounce", "system", "supplier_quote", "complaint", "chaser", "remittance"] as const)("labelled %s: never, even with \"please go ahead, PO 45821\"", (kind) => {
    expect(acceptanceSuggestion(email({ bodyText: "Please go ahead, PO 45821.", kind }), QUOTE)).toBeNull();
  });
});

describe("ranking, reply text and the guard", () => {
  it("one with a PO first, then the newest", () => {
    const list = acceptanceSuggestions([
      email({ id: "a", bodyText: "Please go ahead.", receivedAt: "2026-12-05T10:00:00Z" }),
      email({ id: "b", bodyText: "PO 45821 attached.", receivedAt: "2026-12-04T10:00:00Z" }),
      email({ id: "c", bodyText: "Please proceed.", receivedAt: "2026-12-06T10:00:00Z" }),
      email({ id: "c", bodyText: "Please proceed.", receivedAt: "2026-12-06T10:00:00Z" }),
    ], QUOTE);
    expect(list.map((s) => s.emailId)).toEqual(["b", "c", "a"]);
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

type Call = { table?: string; op: string; args: unknown[] };
/**
 * A fake Supabase client: answers reads per table and records every call, so a write or rpc would show up. `linked` answers the
 * read of e-mails linked to the quote (125); `noKind` plays a database without p184, where selecting `kind` fails; `poRows` answer
 * only the search for e-mails naming a PO (a quoted ilike value).
 */
function fakeDb(tables: Record<string, Array<Record<string, unknown>>>, options: { noKind?: boolean; poRows?: Array<Record<string, unknown>> } = {}) {
  const calls: Call[] = [];
  const builder = (table: string) => {
    const b: Record<string, unknown> = {};
    let columns = "";
    let linked = false;
    let filter = "";
    const chain = (op: string) => (...args: unknown[]) => {
      calls.push({ table, op, args });
      if (op === "select") columns = String(args[0] ?? "");
      if (op === "or") filter = String(args[0] ?? "");
      if (op === "eq" && args[0] === "linked_quote_id") linked = true;
      return b;
    };
    for (const op of ["select", "eq", "or", "gte", "order", "limit", "in", "not", "contains"]) b[op] = chain(op);
    for (const op of ["insert", "update", "upsert", "delete"]) b[op] = chain(op);
    b.maybeSingle = () => { calls.push({ table, op: "maybeSingle", args: [] }); return Promise.resolve({ data: tables[table]?.[0] ?? null, error: null }); };
    b.then = (resolve: (v: unknown) => unknown) => {
      const asksKind = columns.split(",").some((c) => c.trim() === "kind");
      if (options.noKind && asksKind) return resolve({ data: null, error: { code: "42703", message: "column inbound_emails.kind does not exist" } });
      // Like PostgREST, a row carries only the columns asked for: an e-mail read without `kind` comes back without its label.
      const rows = (linked ? tables.linked : options.poRows && filter.includes('ilike."*') ? options.poRows : tables[table]) ?? [];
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
    const before = fakeDb({ ...tables, inbound_emails: [], linked: [remittance] }, { noKind: true });
    expect(await loadQuoteAcceptanceSuggestions(before.db as never, "q-12")).toEqual([expect.objectContaining({ emailId: "e-r", tie: "linked", po: "45821" })]);
  });

  // Re-review 2 of #757, M1: the customer's e-mails naming the suggested PO are read too, so a fresh "PO 45821 cancelled" counts.
  it("reads the e-mails naming the suggested PO, and a fresh cancellation there takes the yes back", async () => {
    const cancel = { id: "e-x", rfq_id: null, from_address: "sarah.jones@acme-engineering.co.uk", subject: "PO 45821", received_at: "2026-12-04T10:00:00Z", body_text: "PO 45821 has been cancelled, please disregard." };
    const { db, calls } = fakeDb(tables, { poRows: [cancel] });
    expect(await loadQuoteAcceptanceSuggestions(db as never, "q-12")).toEqual([]);
    expect(calls.some((c) => c.table === "inbound_emails" && c.op === "or" && String(c.args[0]).includes('subject.ilike."*45821*"'))).toBe(true);
    expect(calls.filter((c) => ["insert", "update", "upsert", "delete", "rpc"].includes(c.op))).toEqual([]);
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
    expect(await loadQuoteAcceptance(db as never, "q-12")).toEqual({ quoteRef: "QUO-0012", suggestions: [], linkedElsewhere: [{ emailId: "e-o", receivedAt: "2026-12-04T10:00:00Z", names: ["QUO-0011"] }] });
    expect(calls.filter((c) => ["insert", "update", "upsert", "delete", "rpc"].includes(c.op))).toEqual([]);
  });
});

describe("the banner", () => {
  const suggestion = acceptanceSuggestion(email({ bodyText: "Please go ahead, PO 45821." }), QUOTE)!;

  it("says what it found and offers the click; rendering it calls nothing", () => {
    const onAccept = vi.fn();
    const html = renderToStaticMarkup(createElement(QuoteAcceptanceView, { suggestion, more: 1, onAccept }));
    expect(html).toContain("Looks like an acceptance / PO 45821: Accept QUO-0012?");
    expect(html).toContain("Accept QUO-0012…");
    expect(html).toContain("/rfq?email=e-1");
    expect(html).toContain("Nothing is accepted until you check the details and click Confirm Accepted.");
    expect(onAccept).not.toHaveBeenCalled();
  });
});
