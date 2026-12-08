/**
 * Track D (plan PR 7, addendum f): "Looks like an acceptance / PO 12345: Accept QUO-0012?". Pure: no database, no network.
 *
 * INPUT: the inbound e-mails that may be about one quote (sender, subject, text, when it came, its RFQ) and the quote (number,
 * status, its RFQ, the addresses we hold for its customer, when it was made). OUTPUT: at most one suggestion for the quote.
 *
 * SUGGEST ONLY. Nothing here accepts a quote, writes a PO or touches the database. A YES only opens today's Confirm Accepted box with
 * the PO filled in; a person checks it and clicks Confirm Accepted (accept_quote, migration 058). Keep it that way: no caller may
 * treat a suggestion as a decision. ACCEPTANCE_AUTO_ACCEPT stays false and is pinned by a test.
 *
 * THE LATEST E-MAIL DECIDES (acceptanceSuggestions). Only the customer's newest e-mail about the quote (tied to it, or naming one of
 * its PO numbers) can make a suggestion. When an earlier e-mail said yes (or looked like it) and a newer one from the customer came
 * after it, the newer one is not a clean YES: "Newer email from the customer – check it before accepting", with the earlier yes shown
 * underneath. No refusal is parsed to take a yes back: any newer e-mail is enough to stop it being offered on its own.
 *
 * Each e-mail is YES, UNSURE or nothing (acceptanceVerdict). YES needs ALL of:
 *   - the quote is Sent, the sender is the quote's customer (po-capture's senderMatches), the e-mail came after the quote was made;
 *   - a clear go-ahead phrase in the customer's new text (never the quoted history, never the subject);
 *   - no negation, condition or delay word near any go-ahead (if, when, once, before, confirm, hold, not yet, wait, can't, cannot,
 *     don't, won't, stop and the like, in the go-ahead's sentence, the one before it or the one after it), and the go-ahead is not
 *     a question;
 *   - no cancel or refusal word, and no restriction (subject to, approval, provided, only, just, partial, some of, except, line 1,
 *     items 2 and 3, part 3), ANYWHERE in the customer's words: the whole new text and the subject (only a legal disclaimer is cut);
 *   - exactly one PO number, or none, in the customer's words (po-capture's extractor; never our own quote number);
 *   - no other quote number in the customer's new text or the subject (two quotes named anywhere: UNSURE for both), and no other
 *     revision of this quote named ("QUO-0012 v1" when the quote is v2);
 *   - and the e-mail names this quote's number in the customer's new text or in the subject. On the quote's thread, linked to it, or
 *     naming it only in the quoted history is not enough for a YES.
 * A YES banner shows the customer's whole new text (trimmed to about 400 characters) and the subject, so whatever the rules miss,
 * the person reads it before clicking Accept.
 * Anything that looks like a go-ahead but isn't a clean YES (a go-ahead phrase that fails a rule, a PO with no go-ahead, or Track A's
 * acceptance / customer_po label) is UNSURE: a neutral banner with no PO filled in and no Accept button. Never a silent drop.
 * A label of bounce, auto-reply, system, supplier, complaint, chaser or remittance is never a suggestion.
 */
import { newReplyText } from "@/lib/email-reply-text";
import { type InboxKind, NEVER_RFQ_KINDS, SUPPLIER_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";
import { extractPoNumbers, normalisePo, senderMatches } from "@/lib/po-capture";

/** Never true here: a person always confirms (pinned by tests/unit/acceptance-match.test.ts). */
export const ACCEPTANCE_AUTO_ACCEPT = false;

const MAX_TEXT = 20_000;

export type AcceptanceEmail = {
  id: string;
  fromAddress: string | null;
  subject: string | null;
  bodyText: string | null;
  receivedAt: string | null;
  rfqId?: string | null;
  /** A person linked this e-mail to the quote (125's linked_quote_id), or the inbox suggested it for the quote. */
  linkedQuoteId?: string | null;
  attachmentNames?: readonly string[];
  /** Track A's inbox label (inbound_emails.kind, p184), when stored. A label never makes a YES: at most an UNSURE. */
  kind?: InboxKind | null;
};

export type AcceptanceQuote = {
  id: string;
  /** Its number, with or without a version suffix ("QUO-0012" or "QUO-0012 v2"). */
  ref: string;
  status: string | null;
  rfqId?: string | null;
  customerEmails: readonly string[];
  /** ISO timestamp the quote was made: an e-mail from before it can't be accepting it. */
  createdAt?: string | null;
  customerPo?: string | null;
};

/** An earlier e-mail's suggestion, shown under a newer one ("Earlier: go ahead, PO 45821"). */
export type EarlierSuggestion = { emailId: string; receivedAt: string | null; outcome: "yes" | "unsure"; po: string | null };

export type AcceptanceSuggestion = {
  /** yes: offer Accept with the PO filled in. unsure: only "check the email", no PO and no Accept button. */
  outcome: "yes" | "unsure";
  /** Why it is unsure ("names QUO-0013 too"); null for yes, and for a newer e-mail that says nothing either way. */
  reason: string | null;
  /** The newest e-mail is not the one that said yes: "Newer email from the customer – check it before accepting". */
  newer: boolean;
  emailId: string;
  quoteId: string;
  quoteRef: string;
  /** The customer's PO found in the e-mail, or null for a "go ahead" with no number (always null when unsure). */
  po: string | null;
  /** How it ties to the quote: names it, quotes our e-mail naming it, on its RFQ thread, linked to it, or names one of its POs. */
  tie: "named" | "quoted" | "thread" | "linked" | "po";
  /** The words around the go-ahead or the PO, or the start of the e-mail. */
  snippet: string;
  /** For a YES: the customer's whole new text (above the quoted history, about 400 characters at most, "…" when cut), for the banner. */
  wrote: string | null;
  /** For a YES: the e-mail's subject, for the banner. */
  subject: string | null;
  /** The quote already holds a customer PO (so a "go ahead" with no PO keeps it). */
  quoteHasPo: boolean;
  receivedAt: string | null;
  /** The quote already holds a different customer PO from the one in the e-mail. */
  poDiffers: boolean;
  /** The latest earlier yes (or unsure) for this quote, when the newest e-mail isn't it, or carries a different PO. */
  earlier: EarlierSuggestion | null;
};

/** Our quote number for comparison: upper case, no spaces or hyphens, no version suffix (QUO0012). */
export function baseQuoteKey(ref: string): string {
  return ref.toUpperCase().replace(/\s*V\d+$/, "").replace(/[\s-]/g, "");
}

const quoteKeysIn = (text: string) => new Set([...text.matchAll(/\bQUO-?\s?\d{2,}\b/gi)].map((m) => baseQuoteKey(m[0])));

/** Our quote number as people write it, from a base key: QUO0011 → QUO-0011. */
const quoteRefOf = (key: string) => key.replace(/^([A-Z]+)(\d+)$/, "$1-$2");

/**
 * The quote numbers in an e-mail: in the customer's own new text (and attachment names), in the subject, and anywhere in the body
 * (the quoted history too). `about` is what the e-mail is about: the own text first, then the subject, the history only when neither
 * names a quote (our quoted e-mail often mentions an alternative, QUO-0013, that the customer didn't choose).
 */
function quoteMentions(email: AcceptanceEmail): { own: Set<string>; subject: Set<string>; about: Set<string> } {
  const body = (email.bodyText ?? "").slice(0, MAX_TEXT);
  const own = quoteKeysIn(`${newReplyText(body)}\n${(email.attachmentNames ?? []).join("\n")}`);
  const subject = quoteKeysIn(email.subject ?? "");
  return { own, subject, about: own.size ? own : subject.size ? subject : quoteKeysIn(body) };
}

/** Go-ahead phrases. Each is a whole phrase, so "order 500 brackets" or "proceeding with the drawings" alone are not a go-ahead. */
const ACCEPT_WORDS: RegExp[] = [
  /\bgo[\s-]ahead\b/i,
  /\bgreen\s+light\b/i,
  /\b(?:please|pls|happy\s+to|ok(?:ay)?\s+to|keen\s+to|we(?:'d|\s+would)\s+like\s+to|we\s+wish\s+to|we\s+can|you\s+can|can\s+you|could\s+you)\s+proceed\b/i,
  /\b(?:we|i)\s+(?:are\s+happy\s+to\s+|would\s+like\s+to\s+|can\s+)?(?:accept|approve)\s+(?:your|the|this)\s+(?:quote|quotation|price|offer)\b/i,
  /\b(?:quote|quotation|price)\s+(?:is\s+|has\s+been\s+)?(?:accepted|approved)\b/i,
  /\b(?:please|pls|kindly)\s+(?:book|put)\s+(?:it|this|these|them|the\s+(?:job|work|order|parts))\s+in\b/i,
  /\b(?:confirm(?:ing)?|place|placing)\s+(?:the|our|an|this)\s+order\b/i,
  /\border\s+(?:is\s+)?confirmed\b/i,
  /\bwe(?:'d|\s+would)\s+like\s+to\s+(?:order|place)\b/i,
  // "Please supply / make / manufacture" only with an order object ("them", "the parts", or anything "as quoted"), and nothing after
  // the object but the end of the sentence or a courtesy ("Please make it in 316" is a change): never "make sure", "make the changes"
  // or "supply a revised quote / your certificate".
  /\b(?:please|pls|kindly)\s+(?:supply|manufacture|make)\s+(?:them|it|these|those|all(?:\s+of\s+them)?|(?:the|these|those|all\s+(?:of\s+)?the)\s+(?:parts|items|order|job|work|goods))(?=\s*(?:[.!,;\n]|$|please\b|thanks?\b|thank\s+you\b|for\s+us\b|asap\b|and\s+(?:send|deliver|let)\b))/i,
  /\b(?:please|pls|kindly)\s+(?!make\s+(?:sure|the\s+changes?)\b)(?!supply\s+(?:a|your|the)\s+(?:revised\s+)?(?:quote|quotation|cert\w*|details|drawing\w*)\b)(?:supply|manufacture|make)\b[^.!?\n]{0,60}?\bas\s+(?:quoted|per\s+(?:your|the)\s+quot\w*)\b/i,
  /\b(?:official|our)\s+(?:purchase\s+)?order\s+(?:is\s+)?attached\b/i,
  /\bplease\s+find\s+(?:attached|enclosed)\s+(?:our|the|my)\s+(?:official\s+)?(?:purchase\s+)?order\b/i,
  // "PO 45821 attached." at the start of a sentence, or after "our" / "the" / "my": never "Cancellation of PO 45821 attached".
  /(?:^|[.!?\n]\s*|\b(?:our|the|my)\s+)(?:PO|P\.O\.|purchase\s+order)(?:\s+(?:number|no\.?))?\s*[:#]?\s*[A-Z0-9][\w/.-]*\s+(?:is\s+)?(?:attached|enclosed)\b/i,
  /\b(?:you(?:'ve|\s+have)\s+(?:got\s+)?the\s+(?:job|order|work))\b/i,
];

/** In a "can / could you proceed …" request: a price, a quantity with a unit, or a change word makes it a counter-offer, not a yes. */
const COUNTER_OFFER = /[£$€]|\b\d+(?:[.,]\d+)?\s*(?:mm|cm|m|kg|g|t|pcs?|pieces|units|off|each|%|percent|p)\b|\b(?:instead|without|discount\w*|cheaper|price\w*|rates?)\b/i;

/** A negation, condition or delay near a go-ahead: it is then not a clean yes ("If you can hold the price we will go ahead"). */
const NEAR_DOUBT = /\b(?:if|when|once|before|confirm\w*|hold\w*|wait\w*|stop\w*|not|never|cannot|unable|until|unless|whether|then|yet)\b|\b\w+n['’]t\b|\b(?:dont|wont|cant|didnt|doesnt|couldnt|wouldnt|shouldnt|isnt|arent)\b/i;

/**
 * A restriction ANYWHERE in the customer's words (the whole new text and the subject): a condition or only part of the quote. Never a
 * clean YES ("Please go ahead. Delivery to Glasgow. Line 1 only.", subject "QUO 0012 subject to finance approval").
 */
const RESTRICTION = /\b(?:subject\s+to|approval|provided|only|just|partial\w*|some\s+of|except\w*)\b|\b(?:line|item|part)s?\s*(?:no\.?\s*)?\d/i;

/** A cancel or refusal word anywhere in the customer's words: never a clean yes, and a PO next to it is not a go-ahead either. */
const DOUBT = /\b(?:cancel\w*|withdr[ae]w\w*|void(?:ed|ing)?|rescind\w*|revok\w*|disregard\w*|declin\w*|reject\w*|elsewhere|another\s+supplier|a\s+different\s+supplier|on\s+hold|hold\s+off|too\s+(?:expensive|high|dear)|no\s+longer|stop\s+(?:all\s+)?(?:work|production|manufactur\w*)|shelved|pulled)\b/i;

/** Where a legal disclaimer starts: what follows is a footer, not what the customer is saying. */
const DISCLAIMER = /^\s*(?:disclaimer\b|confidential(?:ity)?\b|this\s+(?:e-?mail|message|communication)\b[^\n]{0,60}\b(?:confidential|intended|privileged)|the\s+information\s+(?:in|contained\s+in)\s+this\b|if\s+you\s+(?:have\s+)?received\s+this\b)/i;

/** The customer's words without a legal disclaimer at the end. Nothing else is cut: a "Thanks" line can be followed by the real message. */
export function withoutDisclaimer(text: string): string {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => DISCLAIMER.test(line));
  return at < 0 ? text : lines.slice(0, at).join("\n");
}

/** A sentence ends at a line break, or at . ! ? followed by a space or the end: never inside "£12.50" or "Ref.45". */
const endsSentenceAt = (text: string, i: number) => text[i] === "\n" || (/[.!?]/.test(text[i]) && (i + 1 >= text.length || /\s/.test(text[i + 1])));
/** Where the sentence holding `at` starts. */
function sentenceStart(text: string, at: number): number {
  let i = at - 1;
  while (i >= 0 && !endsSentenceAt(text, i)) i--;
  return i + 1;
}

/** Where the sentence holding `at` ends: the index of its full stop, question mark or line break (or the end of the text). */
function sentenceEnd(text: string, at: number): number {
  const rest = text.slice(at).search(/[.!?](?=\s|$)|\n/);
  return rest < 0 ? text.length : at + rest;
}

/**
 * Around a go-ahead: its own sentence, the (non-blank) one before it and the (non-blank) one after it, with the go-ahead itself left
 * out ("Please go ahead, PO 45821. Unless the price changes."); and whether its sentence asks.
 */
function aroundGoAhead(text: string, at: number, end: number): { near: string; question: boolean } {
  const start = sentenceStart(text, at);
  let from = start;
  for (let edge = start - 1; edge > 0;) {
    const before = sentenceStart(text, edge);
    if (text.slice(before, edge).trim()) { from = before; break; }
    edge = before - 1;
  }
  const stop = sentenceEnd(text, end);
  let to = stop;
  for (let next = stop + 1; next < text.length;) {
    const close = sentenceEnd(text, next);
    if (text.slice(next, close).trim()) { to = close; break; }
    next = close + 1;
  }
  return { near: `${text.slice(from, at)} ${text.slice(end, to)}`, question: text[stop] === "?" };
}

function snippetAt(text: string, start: number, end: number) {
  const from = Math.max(0, start - 50);
  const to = Math.min(text.length, end + 50);
  const piece = text.slice(from, to).replace(/\s+/g, " ").trim();
  return `${from > 0 ? "…" : ""}${piece}${to < text.length ? "…" : ""}`.slice(0, 200);
}

type GoAhead = { at: number; phrase: string; snippet: string; clean: boolean };

/** Every go-ahead phrase in the text, first first, each clean or not (a "not", a condition or a delay near it, or a question). */
function goAheads(text: string): GoAhead[] {
  const found: GoAhead[] = [];
  for (const pattern of ACCEPT_WORDS) {
    for (const m of text.matchAll(new RegExp(pattern.source, "gi"))) {
      const phrase = m[0].replace(/^[.!?\s]+/, "");
      const at = (m.index ?? 0) + (m[0].length - phrase.length);
      const end = at + phrase.length;
      const { near, question } = aroundGoAhead(text, at, end);
      // A question asks rather than says yes, except "can you / could you go ahead?", which is a request: but only a plain one. With a
      // price, a quantity or a change word ("Can you proceed at £10 each instead of £12?", "Could you go ahead without a PO?") it is a
      // counter-offer and never clean, question mark or not.
      const start = sentenceStart(text, at);
      const request = /^(?:can|could)\s+you\b/i.test(phrase) || /\b(?:can|could)\s+you\b[^.!?\n]*$/i.test(text.slice(start, at));
      const counter = request && COUNTER_OFFER.test(text.slice(start, sentenceEnd(text, end)));
      const asks = (question && !request) || counter;
      found.push({ at, phrase, snippet: snippetAt(text, at, end), clean: !asks && !NEAR_DOUBT.test(near) });
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

/** The first go-ahead phrase in the text, only when every go-ahead in it is clean and nothing in it is a cancel or refusal word. */
export function acceptanceWords(text: string): { phrase: string; snippet: string } | null {
  const said = withoutDisclaimer(text);
  if (DOUBT.test(said) || RESTRICTION.test(said)) return null;
  const all = goAheads(said);
  return all.length && all.every((g) => g.clean) ? { phrase: all[0].phrase, snippet: all[0].snippet } : null;
}

const time = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** Labels that are never a customer's yes: bounces, auto-replies, system and supplier mail, complaints, chasers and remittances. */
const NOT_ACCEPTANCE_KINDS = new Set<InboxKind>([...NEVER_RFQ_KINDS, ...SUPPLIER_KINDS, "complaint", "chaser", "remittance"]);
/** Bounces, auto-replies and system or supplier mail are not the customer writing: they never count as a newer e-mail. */
const NEVER_CUSTOMER_KINDS = new Set<InboxKind>([...NEVER_RFQ_KINDS, ...SUPPLIER_KINDS]);

type Tie = AcceptanceSuggestion["tie"];

/** The customer's own words in an e-mail, as they bear on one quote. */
export type CustomerWords = {
  /** How it is tied to the quote; null when it isn't (it may still name one of the quote's POs). */
  tie: Exclude<Tie, "po"> | null;
  /** The quote's number is in the customer's new text or in the subject (not only in the quoted history). */
  namedHere: boolean;
  /** Other quote numbers in the customer's new text or the subject ("QUO-0013"): two quotes named anywhere is never a clean YES. */
  otherQuotes: string[];
  /** Another revision of this quote named in the new text or the subject ("QUO-0012 v1" when the quote is v2), or null. */
  otherRevision: string | null;
  /** The subject, left out when it names only other quotes. */
  subject: string;
  /** The new reply text without its disclaimer. */
  text: string;
  /**
   * The e-mail is about other quotes only ("please go ahead with QUO-0013 instead"), yet ties to this one another way (the subject,
   * linked, the same RFQ, or one of its POs): it still counts as the customer's newest e-mail here, but never gives this quote a YES.
   */
  elsewhere: boolean;
};

/** From the customer and after the quote was made; null otherwise. `elsewhere` when it is about other quotes only. */
function customerWords(email: AcceptanceEmail, quote: AcceptanceQuote): CustomerWords | null {
  if (!senderMatches(email.fromAddress, quote.customerEmails)) return null;
  const made = time(quote.createdAt);
  const came = time(email.receivedAt);
  if (made !== null && came !== null && came < made) return null;

  // An e-mail that names quote numbers is about those quotes only: one naming QUO-0013 on QUO-0012's RFQ thread (one RFQ often has
  // several quotes), or linked to QUO-0012, is never QUO-0012's YES. But when it ties to QUO-0012 (its subject, linked, the same RFQ,
  // or one of its POs) it is still the customer's newer word: "disregard my last email, go ahead with QUO-0013 instead" must stop an
  // earlier yes on QUO-0012 being offered.
  const key = baseQuoteKey(quote.ref);
  const named = quoteMentions(email);
  const text = withoutDisclaimer(newReplyText(email.bodyText));
  if (named.about.size && !named.about.has(key)) {
    const tie: CustomerWords["tie"] = email.linkedQuoteId === quote.id ? "linked"
      : named.subject.has(key) ? "named"
        : email.rfqId && quote.rfqId && email.rfqId === quote.rfqId ? "thread"
          : null;
    const subject = named.subject.size && !named.subject.has(key) ? "" : (email.subject ?? "");
    return { tie, namedHere: false, otherQuotes: [...named.about].map(quoteRefOf), otherRevision: null, subject, text, elsewhere: true };
  }
  const namedHere = named.about.has(key) && (named.own.has(key) || named.subject.has(key));
  const tie: CustomerWords["tie"] = email.linkedQuoteId === quote.id ? "linked"
    : namedHere ? "named"
      : named.about.has(key) ? "quoted"
        : email.rfqId && quote.rfqId && email.rfqId === quote.rfqId ? "thread"
          : null;
  const subject = named.subject.size && !named.subject.has(key) ? "" : (email.subject ?? "");
  const otherQuotes = [...new Set([...named.own, ...named.subject])].filter((k) => k !== key).map(quoteRefOf);
  return { tie, namedHere, otherQuotes, otherRevision: otherRevisionIn(`${email.subject ?? ""}\n${text}`, quote.ref), subject, text, elsewhere: false };
}

/** This quote's revision: 2 for "QUO-0012 v2", 1 for "QUO-0012" (the first issue has no suffix). */
const revisionOf = (ref: string) => Number(ref.match(/\bv(\d+)\s*$/i)?.[1] ?? 1);

/** A different revision of this quote named in the text ("QUO-0012 v1", "QUO-0012 rev 3"), as written, or null. */
function otherRevisionIn(text: string, ref: string): string | null {
  const key = baseQuoteKey(ref);
  const own = revisionOf(ref);
  for (const m of text.matchAll(/\bQUO-?\s?\d{2,}\s*(?:v|rev(?:ision)?\.?\s*)(\d+)\b/gi)) {
    if (baseQuoteKey(m[0].replace(/\s*(?:v|rev(?:ision)?\.?\s*)\d+$/i, "")) === key && Number(m[1]) !== own) return m[0].replace(/\s+/g, " ");
  }
  return null;
}

/** The customer's PO numbers in their own words (the subject when it isn't about another quote, and the new text), one per number. */
function posIn(email: AcceptanceEmail, words: Pick<CustomerWords, "subject" | "text">, quote: Pick<AcceptanceQuote, "ref">) {
  const quoteKey = baseQuoteKey(quote.ref);
  const found = extractPoNumbers({ fromAddress: email.fromAddress, subject: words.subject, bodyText: words.text, attachmentNames: email.attachmentNames })
    .filter((p) => baseQuoteKey(p.value) !== quoteKey && normalisePo(p.value) !== normalisePo(quote.ref));
  return [...new Map(found.map((p) => [p.normalised, p])).values()];
}

/** What one e-mail says about the quote: a clean YES, an UNSURE, or nothing. */
export type AcceptanceVerdict =
  | { outcome: "yes"; po: { value: string; normalised: string; snippet: string } | null; snippet: string; wrote: string }
  | { outcome: "unsure"; reason: string; snippet: string };

const opening = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);

/** The customer's whole new text for the banner: blank lines squeezed, about 400 characters at most, "…" when cut. */
export function wholeText(text: string, max = 400): string {
  const tidy = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return tidy.length <= max ? tidy : `${tidy.slice(0, max).trimEnd()}…`;
}

/** YES only when every rule at the top holds; UNSURE when it looks like a go-ahead but isn't clean; null when nothing looks like one. */
export function acceptanceVerdict(email: AcceptanceEmail, words: CustomerWords, quote: Pick<AcceptanceQuote, "ref">): AcceptanceVerdict | null {
  const said = `${words.subject}\n${words.text}`;
  const pos = posIn(email, words, quote);
  const phrases = goAheads(words.text);
  const doubt = DOUBT.test(said);
  const labelled = email.kind === "acceptance" || email.kind === "customer_po";
  if (!phrases.length && !labelled && !(pos.length && !doubt)) return null;

  const clean = phrases.find((g) => g.clean) ?? null;
  const snippet = (clean ?? phrases[0])?.snippet ?? pos[0]?.snippet ?? (opening(words.text) || opening(said));
  const unsure = (reason: string): AcceptanceVerdict => ({ outcome: "unsure", reason, snippet });
  const poList = pos.map((p) => p.value).join(", ");
  if (doubt) return unsure(phrases.length ? "mentions a cancellation and a go-ahead" : "mentions a cancellation");
  if (!phrases.length) return unsure(pos.length ? `has PO ${poList} but no clear go-ahead` : "labelled as an acceptance, but no clear go-ahead");
  if (words.otherQuotes.length) return unsure(`names ${words.otherQuotes.join(", ")} too`);
  if (words.otherRevision) return unsure(`names ${words.otherRevision}, not this revision`);
  if (!clean || phrases.some((g) => !g.clean) || RESTRICTION.test(said)) return unsure("reads like a go-ahead with a condition, a question or a \"not\"");
  if (pos.length > 1) return unsure(`names more than one PO number (${poList})`);
  if (!words.namedHere) return unsure(`doesn't name ${quoteRefOf(baseQuoteKey(quote.ref))} in the customer's words or the subject`);
  const po = pos[0] ?? null;
  return { outcome: "yes", po: po ? { value: po.value, normalised: po.normalised, snippet: po.snippet } : null, snippet: po?.snippet ?? snippet, wrote: wholeText(words.text) };
}

function suggestionFrom(email: AcceptanceEmail, quote: AcceptanceQuote, tie: Tie, verdict: AcceptanceVerdict): AcceptanceSuggestion {
  const base = { emailId: email.id, quoteId: quote.id, quoteRef: quote.ref, tie, receivedAt: email.receivedAt, newer: false, earlier: null, quoteHasPo: Boolean(quote.customerPo?.trim()) };
  if (verdict.outcome === "unsure") return { ...base, outcome: "unsure", reason: verdict.reason, po: null, snippet: verdict.snippet, wrote: null, subject: null, poDiffers: false };
  const held = quote.customerPo?.trim() ? normalisePo(quote.customerPo) : null;
  return { ...base, outcome: "yes", reason: null, po: verdict.po?.value ?? null, snippet: verdict.snippet, wrote: verdict.wrote, subject: email.subject, poDiffers: Boolean(verdict.po && held && held !== verdict.po.normalised) };
}

/** What this one e-mail says about the quote, on its own (YES or UNSURE), or null. acceptanceSuggestions decides what is shown. */
export function acceptanceSuggestion(email: AcceptanceEmail, quote: AcceptanceQuote): AcceptanceSuggestion | null {
  if (String(quote.status ?? "") !== "sent") return null;
  if (email.kind && NOT_ACCEPTANCE_KINDS.has(email.kind)) return null;
  const words = customerWords(email, quote);
  // About another quote only: never this quote's YES or UNSURE on its own (acceptanceSuggestions still counts it as newer).
  if (!words?.tie || words.elsewhere) return null;
  const verdict = acceptanceVerdict(email, words, quote);
  return verdict ? suggestionFrom(email, quote, words.tie, verdict) : null;
}

/** The quote's PO numbers, normalised: the one it holds and every one the customer wrote in an e-mail tied to it. */
function quotePos(about: ReadonlyArray<{ email: AcceptanceEmail; words: CustomerWords }>, quote: AcceptanceQuote): Map<string, string> {
  const pos = new Map<string, string>();
  if (quote.customerPo?.trim()) pos.set(normalisePo(quote.customerPo), quote.customerPo.trim());
  for (const { email, words } of about) if (words.tie && !words.elsewhere) for (const p of posIn(email, words, quote)) pos.set(p.normalised, p.value);
  return pos;
}

/** The customer's e-mails about the quote, newest first: tied to it, or naming one of its PO numbers (compared normalised). */
function emailsAbout(emails: readonly AcceptanceEmail[], quote: AcceptanceQuote) {
  const seen = new Set<string>();
  const mine = emails
    .filter((e) => !seen.has(e.id) && Boolean(seen.add(e.id)) && !(e.kind && NEVER_CUSTOMER_KINDS.has(e.kind)))
    .map((email) => ({ email, words: customerWords(email, quote) }))
    .filter((x): x is { email: AcceptanceEmail; words: CustomerWords } => x.words !== null);
  const pos = quotePos(mine, quote);
  return mine
    .filter(({ email, words }) => words.tie || posIn(email, words, quote).some((p) => pos.has(p.normalised)))
    // An e-mail with no time can't be shown to be older: it counts as the newest.
    .sort((a, b) => (time(b.email.receivedAt) ?? Infinity) - (time(a.email.receivedAt) ?? Infinity));
}

/** The quote's PO numbers as written, for the loader's search for e-mails naming them. */
export function acceptancePoNumbers(emails: readonly AcceptanceEmail[], quote: AcceptanceQuote): string[] {
  const mine = emailsAbout(emails, quote);
  return [...quotePos(mine, quote).values()];
}

const earlierOf = (s: AcceptanceSuggestion): EarlierSuggestion => ({ emailId: s.emailId, receivedAt: s.receivedAt, outcome: s.outcome, po: s.po });

/**
 * What to show for one quote: at most one suggestion, from the customer's NEWEST e-mail about it.
 *   - The newest is a clean YES: offered (with the latest earlier yes underneath when that one had a different PO).
 *   - The newest isn't, and an earlier e-mail said yes or looked like it: UNSURE "Newer email from the customer – check it before
 *     accepting", nothing filled in, the earlier yes underneath.
 *   - Otherwise the newest e-mail's own UNSURE, or nothing.
 */
export function acceptanceSuggestions(emails: readonly AcceptanceEmail[], quote: AcceptanceQuote): AcceptanceSuggestion[] {
  if (String(quote.status ?? "") !== "sent") return [];
  const about = emailsAbout(emails, quote);
  if (!about.length) return [];
  const [newest, ...older] = about;
  const own = acceptanceSuggestion(newest.email, quote);
  const said = older.map(({ email }) => acceptanceSuggestion(email, quote)).filter((s): s is AcceptanceSuggestion => s !== null);
  const before = said.find((s) => s.outcome === "yes") ?? said[0] ?? null;
  if (own?.outcome === "yes") {
    // The latest earlier yes that carried a PO, shown only when this one has none or a different one.
    const withPo = said.find((s) => s.outcome === "yes" && s.po);
    const differs = withPo?.po && (!own.po || normalisePo(own.po) !== normalisePo(withPo.po));
    return [{ ...own, earlier: withPo && differs ? earlierOf(withPo) : null }];
  }
  if (!before) return own ? [own] : [];
  return [{
    outcome: "unsure", reason: own?.reason ?? null, newer: true, emailId: newest.email.id, quoteId: quote.id, quoteRef: quote.ref, po: null,
    tie: own?.tie ?? newest.words.tie ?? "po", snippet: own?.snippet ?? (opening(newest.words.text) || opening(newest.words.subject)),
    wrote: null, subject: null, quoteHasPo: Boolean(quote.customerPo?.trim()), receivedAt: newest.email.receivedAt, poDiffers: false, earlier: earlierOf(before),
  }];
}

/** An e-mail a person linked to this quote that names other quote numbers instead (so it is never offered as this quote's yes). */
export type LinkedElsewhere = { emailId: string; receivedAt: string | null; names: string[] };

/** The e-mails linked to this quote (125) that name only other quotes, for a note on the quote screen. */
export function linkedButNamesOther(emails: readonly AcceptanceEmail[], quote: Pick<AcceptanceQuote, "id" | "ref">): LinkedElsewhere[] {
  const key = baseQuoteKey(quote.ref);
  const seen = new Set<string>();
  return emails
    .filter((e) => e.linkedQuoteId === quote.id && !seen.has(e.id) && Boolean(seen.add(e.id)))
    .map((e) => ({ e, named: quoteMentions(e).about }))
    .filter(({ named }) => named.size > 0 && !named.has(key))
    .map(({ e, named }) => ({ emailId: e.id, receivedAt: e.receivedAt, names: [...named].map(quoteRefOf) }));
}

/** The banner's words: "Looks like an acceptance / PO 12345: Accept QUO-0012?", "Unsure: … check the email", or the newer e-mail. */
export function acceptanceHeadline(s: Pick<AcceptanceSuggestion, "po" | "quoteRef"> & Partial<Pick<AcceptanceSuggestion, "outcome" | "reason" | "newer">>): string {
  if (s.newer) return "Newer email from the customer – check it before accepting";
  if (s.outcome === "unsure") return `Unsure: ${s.reason ?? "this email is unclear"}, check the email`;
  return s.po ? `Looks like an acceptance / PO ${s.po}: Accept ${s.quoteRef}?` : `Looks like an acceptance: Accept ${s.quoteRef}?`;
}
