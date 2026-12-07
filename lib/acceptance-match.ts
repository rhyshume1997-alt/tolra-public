/**
 * Track D (plan PR 7, addendum f): "Looks like an acceptance / PO 12345: Accept QUO-0012?". Pure: no database, no network.
 *
 * INPUT: one inbound e-mail (sender, subject, text, when it came, its RFQ) and one quote (number, status, its RFQ, the addresses we hold
 * for its customer, when it was made). OUTPUT: a suggestion to accept that quote, or null.
 *
 * SUGGEST ONLY. Nothing here accepts a quote, writes a PO or touches the database. The suggestion only opens today's Confirm Accepted
 * box with the PO filled in; a person checks it and clicks Confirm Accepted (accept_quote, migration 058). Keep it that way: no caller
 * may treat a suggestion as a decision. ACCEPTANCE_AUTO_ACCEPT stays false and is pinned by a test.
 *
 * A suggestion needs ALL of:
 *   - the quote is Sent (not draft, accepted, rejected, expired or replaced);
 *   - the sender is the quote's customer (their address, or their company's own domain: po-capture's senderMatches, never gmail etc.);
 *   - the e-mail came after the quote was made;
 *   - the e-mail is tied to THIS quote: it names the quote's number (the customer's new text first, then the subject, the quoted
 *     history only when neither names a quote), or it is on the quote's RFQ thread (same RFQ), or a person linked it to the quote
 *     (125). An e-mail that names only other quotes is never this quote's;
 *   - and it says yes: a customer PO number (po-capture's extractor, in the subject or the customer's own new text), or plain
 *     acceptance words ("please go ahead", "we accept your quote") with no "not", "if", "before" and the like in front of them, or
 *     Track A's inbox label acceptance / customer_po (lib/integrations/microsoft/inbox-kinds; stored once p184 is applied).
 * A label of bounce, auto-reply, system, supplier, complaint, chaser or remittance is never a suggestion.
 * Anything that reads as a no ("we won't be going ahead", "declined", "gone elsewhere", "on hold", "PO 45821 cancelled") is never a
 * suggestion (the signature and disclaimer are cut first), and a later no from the customer about the quote takes back earlier ones.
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
  /** Track A's inbox label (inbound_emails.kind, p184), when stored. A label never acts on its own: every other rule still applies. */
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

export type AcceptanceSuggestion = {
  emailId: string;
  quoteId: string;
  quoteRef: string;
  /** The customer's PO found in the e-mail, or null for a "go ahead" with no number. */
  po: string | null;
  /** How it ties to the quote. */
  tie: "named" | "thread" | "linked";
  /** The words around the PO or the acceptance words. */
  snippet: string;
  receivedAt: string | null;
  /** The quote already holds a different customer PO from the one in the e-mail. */
  poDiffers: boolean;
};

/** Our quote number for comparison: upper case, no spaces or hyphens, no version suffix (QUO0012). */
export function baseQuoteKey(ref: string): string {
  return ref.toUpperCase().replace(/\s*V\d+$/, "").replace(/[\s-]/g, "");
}

const quoteKeysIn = (text: string) => new Set([...text.matchAll(/\bQUO-?\s?\d{2,}\b/gi)].map((m) => baseQuoteKey(m[0])));

/**
 * The quote numbers the e-mail is about, as base keys (QUO0012). The customer's own new text (and attachment names) first, then the
 * subject, and the quoted history only when neither names a quote: our quoted e-mail often mentions an alternative (QUO-0013) that
 * the customer didn't choose.
 */
function namedQuoteKeys(email: AcceptanceEmail): Set<string> {
  const body = (email.bodyText ?? "").slice(0, MAX_TEXT);
  const own = quoteKeysIn(`${newReplyText(body)}\n${(email.attachmentNames ?? []).join("\n")}`);
  if (own.size) return own;
  const subject = quoteKeysIn(email.subject ?? "");
  return subject.size ? subject : quoteKeysIn(body);
}

/** Our quote number as people write it, from a base key: QUO0011 → QUO-0011. */
const quoteRefOf = (key: string) => key.replace(/^([A-Z]+)(\d+)$/, "$1-$2");

/** "Yes" words. Each is a whole phrase, so "order 500 brackets" or "proceeding with the drawings" alone are not acceptance. */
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
  /\b(?:please|pls|kindly)\s+(?:supply|manufacture|make)\b/i,
  /\b(?:official|our)\s+(?:purchase\s+)?order\s+(?:is\s+)?attached\b/i,
  /\b(?:you(?:'ve|\s+have)\s+(?:got\s+)?the\s+(?:job|order|work))\b/i,
];

/** Words just before a "yes" phrase that turn it into a no, a question or a condition. */
const NEGATE_BEFORE = /\b(?:not|never|unable|cannot|\w*n't|wont|dont|before|if|whether|until|unless|yet\s+to|hold\s+off)\b[^.!?\n]{0,30}$/i;

/** A no anywhere in the customer's new text. */
const REFUSAL = [
  /\b(?:not|n't|won't|wont|no\s+longer|unable\s+to|decided\s+not\s+to)\s+(?:be\s+)?(?:go(?:ing)?\s+ahead|proceed(?:ing)?|order(?:ing)?|accept(?:ing)?|need(?:ing)?\s+(?:it|this|these|them))\b/i,
  /\b(?:declin(?:e|ed|ing)|reject(?:ed|ing)?)\b/i,
  /\b(?:gone|went|going)\s+(?:elsewhere|with\s+(?:another|a\s+different))\b/i,
  /\b(?:another|a\s+different|other)\s+supplier\b/i,
  /\bon\s+hold\b/i,
  /\bhold\s+off\b/i,
  /\btoo\s+(?:expensive|high|dear)\b/i,
  // A PO or order taken back, the words tied to the order: "PO 45821 has been cancelled", "our order is withdrawn", "PO 45821 is void".
  /\b(?:PO|P\.O\.|purchase\s+order|order|quote|quotation)\b[^.!?\n]{0,40}?\b(?:cancel(?:led|ed|ling|lation)|withdrawn|void(?:ed)?|rescinded|revoked)\b/i,
  // "Please cancel our order", "we withdraw PO 45821", "cancellation of PO 45821".
  /\b(?:cancel(?:led|ling|s)?|cancellation\s+of|withdraw(?:ing|s)?|withdrew|void(?:ing)?|rescind(?:ing|s)?|revok(?:e|es|ing))\s+(?:(?:the|our|this|that|my)\s+)?(?:PO|P\.O\.|purchase\s+order|order|quote|quotation)\b/i,
  // "Please disregard it / this / PO 45821 / our order", never "disregard my previous email" (that is often followed by the yes).
  /\bdisregard\s+(?:it|this|that|(?:(?:the|our|this|that|my)\s+)?(?:PO|P\.O\.|purchase\s+order|order|quote|quotation))\b/i,
  /\bno\s+longer\s+(?:required|needed|wanted)\b/i,
];

/** Where a sign-off or a legal disclaimer starts: what follows is a signature or footer, not what the customer is saying. */
const SIGN_OFF = /^\s*(?:--\s*|(?:kind(?:est)?|best|warm(?:est)?|many)?\s*(?:regards|thanks|thank\s+you|cheers|sincerely)|yours\s+(?:sincerely|faithfully|truly))[\s,.!]*$/i;
const DISCLAIMER = /^\s*(?:disclaimer\b|confidential(?:ity)?\b|this\s+(?:e-?mail|message|communication)\b[^\n]{0,60}\b(?:confidential|intended|privileged)|the\s+information\s+(?:in|contained\s+in)\s+this\b|if\s+you\s+(?:have\s+)?received\s+this\b)/i;

/** The customer's words without their signature or footer (for the "no" check only: a PO in a signature block still counts). */
export function withoutSignOff(text: string): string {
  const lines = text.split("\n");
  let said = false;
  for (let i = 0; i < lines.length; i++) {
    if (DISCLAIMER.test(lines[i]) || (said && SIGN_OFF.test(lines[i]))) return lines.slice(0, i).join("\n");
    if (lines[i].trim()) said = true;
  }
  return text;
}

const refuses = (text: string) => REFUSAL.some((r) => r.test(withoutSignOff(text)));

function snippetAt(text: string, start: number, end: number) {
  const from = Math.max(0, start - 50);
  const to = Math.min(text.length, end + 50);
  const piece = text.slice(from, to).replace(/\s+/g, " ").trim();
  return `${from > 0 ? "…" : ""}${piece}${to < text.length ? "…" : ""}`.slice(0, 200);
}

/** The first acceptance phrase in the text with no "not", "if" and the like just before it, and no refusal anywhere. */
export function acceptanceWords(text: string): { phrase: string; snippet: string } | null {
  if (refuses(text)) return null;
  let best: { at: number; phrase: string; snippet: string } | null = null;
  for (const pattern of ACCEPT_WORDS) {
    const global = new RegExp(pattern.source, "gi");
    for (const m of text.matchAll(global)) {
      const at = m.index ?? 0;
      const sentenceStart = Math.max(text.lastIndexOf(".", at - 1), text.lastIndexOf("?", at - 1), text.lastIndexOf("!", at - 1), text.lastIndexOf("\n", at - 1)) + 1;
      if (NEGATE_BEFORE.test(text.slice(sentenceStart, at))) continue;
      // A question asks rather than says yes ("shall we go ahead?"), except "can you / could you go ahead?", which is a request.
      const sentenceEnd = text.slice(at).search(/[.!?\n]/);
      const isQuestion = sentenceEnd >= 0 && text[at + sentenceEnd] === "?";
      if (isQuestion && !/^(?:can|could)\s+you\b/i.test(m[0]) && !/\b(?:can|could)\s+you\b[^.!?\n]*$/i.test(text.slice(sentenceStart, at))) continue;
      if (!best || at < best.at) best = { at, phrase: m[0], snippet: snippetAt(text, at, at + m[0].length) };
      break;
    }
  }
  return best ? { phrase: best.phrase, snippet: best.snippet } : null;
}

const time = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** Labels that are never a customer's yes: bounces, auto-replies, system and supplier mail, complaints, chasers and remittances. */
const NOT_ACCEPTANCE_KINDS = new Set<InboxKind>([...NEVER_RFQ_KINDS, ...SUPPLIER_KINDS, "complaint", "chaser", "remittance"]);

/**
 * The customer's e-mail about THIS quote: from the customer, after the quote was made, tied to it, with their own words (`said`: the
 * subject, unless it names only other quotes, and their new reply text). null when it isn't.
 */
function customerEmailAbout(email: AcceptanceEmail, quote: AcceptanceQuote): { tie: AcceptanceSuggestion["tie"]; fresh: string; said: string } | null {
  if (!senderMatches(email.fromAddress, quote.customerEmails)) return null;
  const made = time(quote.createdAt);
  const came = time(email.receivedAt);
  if (made !== null && came !== null && came < made) return null;

  // An e-mail that names quote numbers is about those quotes only: one naming QUO-0013 on QUO-0012's RFQ thread (one RFQ often has
  // several quotes), or linked to QUO-0012, is never QUO-0012's acceptance.
  const key = baseQuoteKey(quote.ref);
  const named = namedQuoteKeys(email);
  const namesThis = named.has(key);
  if (named.size && !namesThis) return null;
  const tie: AcceptanceSuggestion["tie"] | null = email.linkedQuoteId === quote.id ? "linked"
    : namesThis ? "named"
      : email.rfqId && quote.rfqId && email.rfqId === quote.rfqId ? "thread"
        : null;
  if (!tie) return null;

  const fresh = newReplyText(email.bodyText);
  const subjectKeys = quoteKeysIn(email.subject ?? "");
  const subject = subjectKeys.size && !subjectKeys.has(key) ? "" : (email.subject ?? "");
  return { tie, fresh, said: `${subject}\n${fresh}` };
}

/** Is this e-mail the customer saying yes to this quote? null when not (see the rules at the top). */
export function acceptanceSuggestion(email: AcceptanceEmail, quote: AcceptanceQuote): AcceptanceSuggestion | null {
  if (String(quote.status ?? "") !== "sent") return null;
  if (email.kind && NOT_ACCEPTANCE_KINDS.has(email.kind)) return null;
  const about = customerEmailAbout(email, quote);
  if (!about) return null;
  const { tie, fresh, said } = about;
  if (refuses(said)) return null;

  const quoteKey = baseQuoteKey(quote.ref);
  const po = extractPoNumbers({ fromAddress: email.fromAddress, subject: email.subject, bodyText: fresh, attachmentNames: email.attachmentNames })
    .find((p) => baseQuoteKey(p.value) !== quoteKey && normalisePo(p.value) !== normalisePo(quote.ref));
  const held = quote.customerPo?.trim() ? normalisePo(quote.customerPo) : null;
  if (po) {
    return { emailId: email.id, quoteId: quote.id, quoteRef: quote.ref, po: po.value, tie, snippet: po.snippet, receivedAt: email.receivedAt, poDiffers: Boolean(held && held !== po.normalised) };
  }
  // On the first RFQ e-mail itself (the thread), a "please quote" is never a yes: words must be in the customer's new reply text.
  const words = acceptanceWords(said);
  // Track A's classifier labelled it an acceptance or customer PO: that counts as the yes (it is still tied, from the customer, no refusal).
  const labelled = email.kind === "acceptance" || email.kind === "customer_po";
  if (!words && !labelled) return null;
  const snippet = words?.snippet ?? `${email.subject ?? ""} ${fresh}`.replace(/\s+/g, " ").trim().slice(0, 160);
  return { emailId: email.id, quoteId: quote.id, quoteRef: quote.ref, po: null, tie, snippet, receivedAt: email.receivedAt, poDiffers: false };
}

/** Bounces, auto-replies and system mail never take anything back. */
const NEVER_CUSTOMER_KINDS = new Set<InboxKind>([...NEVER_RFQ_KINDS, ...SUPPLIER_KINDS]);

/**
 * Every e-mail's suggestion for one quote, best first: one with a PO before a plain "go ahead", then the newest. A later e-mail from
 * the customer about this quote that reads as a no ("PO 45821 has been cancelled") takes back every suggestion made before it.
 */
export function acceptanceSuggestions(emails: readonly AcceptanceEmail[], quote: AcceptanceQuote): AcceptanceSuggestion[] {
  const seen = new Set<string>();
  const unique = emails.filter((e) => !seen.has(e.id) && Boolean(seen.add(e.id)));
  const takenBack = unique
    .filter((e) => !(e.kind && NEVER_CUSTOMER_KINDS.has(e.kind)))
    .filter((e) => { const about = customerEmailAbout(e, quote); return Boolean(about && refuses(about.said)); })
    .map((e) => time(e.receivedAt) ?? Infinity);
  const lastNo = takenBack.length ? Math.max(...takenBack) : null;
  return unique
    .map((e) => acceptanceSuggestion(e, quote))
    .filter((s): s is AcceptanceSuggestion => s !== null)
    .filter((s) => lastNo === null || (time(s.receivedAt) ?? -Infinity) > lastNo)
    .sort((a, b) => (a.po ? 0 : 1) - (b.po ? 0 : 1) || (time(b.receivedAt) ?? 0) - (time(a.receivedAt) ?? 0));
}

/** An e-mail a person linked to this quote that names other quote numbers instead (so it is never offered as this quote's yes). */
export type LinkedElsewhere = { emailId: string; receivedAt: string | null; names: string[] };

/** The e-mails linked to this quote (125) that name only other quotes, for a note on the quote screen. */
export function linkedButNamesOther(emails: readonly AcceptanceEmail[], quote: Pick<AcceptanceQuote, "id" | "ref">): LinkedElsewhere[] {
  const key = baseQuoteKey(quote.ref);
  const seen = new Set<string>();
  return emails
    .filter((e) => e.linkedQuoteId === quote.id && !seen.has(e.id) && Boolean(seen.add(e.id)))
    .map((e) => ({ e, named: namedQuoteKeys(e) }))
    .filter(({ named }) => named.size > 0 && !named.has(key))
    .map(({ e, named }) => ({ emailId: e.id, receivedAt: e.receivedAt, names: [...named].map(quoteRefOf) }));
}

/** The banner's words: "Looks like an acceptance / PO 12345: Accept QUO-0012?" */
export function acceptanceHeadline(s: Pick<AcceptanceSuggestion, "po" | "quoteRef">): string {
  return s.po ? `Looks like an acceptance / PO ${s.po}: Accept ${s.quoteRef}?` : `Looks like an acceptance: Accept ${s.quoteRef}?`;
}
