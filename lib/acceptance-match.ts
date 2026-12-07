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
 * Every e-mail from the customer about the quote is YES, NO or UNSURE (acceptanceVerdict). A YES suggestion needs ALL of:
 *   - the quote is Sent (not draft, accepted, rejected, expired or replaced);
 *   - the sender is the quote's customer (their address, or their company's own domain: po-capture's senderMatches, never gmail etc.);
 *   - the e-mail came after the quote was made;
 *   - the e-mail is tied to THIS quote: it names the quote's number (the customer's new text first, then the subject, the quoted
 *     history only when neither names a quote), or it is on the quote's RFQ thread (same RFQ), or a person linked it to the quote
 *     (125). An e-mail that names only other quotes is never this quote's;
 *   - and it says yes: a customer PO number (po-capture's extractor, in the subject or the customer's own new text), or plain
 *     acceptance words ("please go ahead", "we accept your quote") with no "not", "if", "before" and the like in front of them, or
 *     Track A's inbox label acceptance / customer_po (lib/integrations/microsoft/inbox-kinds; stored once p184 is applied);
 *   - and no cancel or refusal word anywhere in the customer's words (only a legal disclaimer is cut).
 * NO is a plain refusal with no go-ahead: it takes back earlier suggestions for the same PO or the same quote. UNSURE is everything
 * mixed or unclear (a cancellation and a go-ahead, a PO next to a cancel word, two POs): a neutral "Unsure: …, check the email"
 * banner with no PO filled in and no Accept button, that takes nothing back. When in doubt, UNSURE: never a silent drop.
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
  /** yes: offer Accept with the PO filled in. unsure: mixed or unclear, so only "check the email", no PO and no Accept button. */
  outcome: "yes" | "unsure";
  /** Why it is unsure ("mentions a cancellation and a go-ahead"); null for yes. */
  reason: string | null;
  emailId: string;
  quoteId: string;
  quoteRef: string;
  /** The customer's PO found in the e-mail, or null for a "go ahead" with no number (always null when unsure). */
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

/** An order word: PO, order, quote, or one of our quote numbers ("QUO-0012 cancelled"). */
const ORDER = String.raw`(?:PO|P\.O\.|purchase\s+order|order|quote|quotation|QUO-?\s?\d{2,})`;

/** A plain no: the customer won't go ahead, or takes a PO / order / quote back. */
const REFUSAL = [
  /\b(?:not|n't|won't|wont|no\s+longer|unable\s+to|decided\s+not\s+to)\s+(?:be\s+)?(?:go(?:ing)?\s+ahead|proceed(?:ing)?|order(?:ing)?|accept(?:ing)?|need(?:ing)?\s+(?:it|this|these|them))\b/i,
  /\b(?:declin(?:e|ed|ing)|reject(?:ed|ing)?)\b/i,
  /\b(?:gone|went|going)\s+(?:elsewhere|with\s+(?:another|a\s+different))\b/i,
  /\b(?:another|a\s+different|other)\s+supplier\b/i,
  /\bon\s+hold\b/i,
  /\bhold\s+off\b/i,
  /\btoo\s+(?:expensive|high|dear)\b/i,
  // "PO 45821 has been cancelled", "our order is withdrawn", "QUO-0012 cancelled".
  new RegExp(String.raw`\b${ORDER}\b[^.!?\n]{0,40}?\b(?:cancel(?:led|ed|ling|lation)|withdrawn|void(?:ed)?|rescinded|revoked)\b`, "i"),
  // "Please cancel our order", "we withdraw PO 45821", "cancellation of PO 45821".
  new RegExp(String.raw`\b(?:cancel(?:led|ling|s)?|cancellation\s+of|withdraw(?:ing|s)?|withdrew|void(?:ing)?|rescind(?:ing|s)?|revok(?:e|es|ing))\s+(?:(?:the|our|this|that|my)\s+)?${ORDER}`, "i"),
  // "Please disregard it / this / PO 45821 / our order".
  new RegExp(String.raw`\bdisregard\s+(?:it|this|that|(?:(?:the|our|this|that|my)\s+)?${ORDER})\b`, "i"),
  /\bno\s+longer\s+(?:required|needed|wanted)\b/i,
];

/** Any cancel-like word at all. With a go-ahead or a PO in the same e-mail it makes the e-mail UNSURE, never a yes. */
const CANCEL_WORDS = /\b(?:cancel\w*|withdr[ae]w\w*|void(?:ed|ing)?|rescind\w*|revok\w*|disregard\w*)\b/i;

/** Where a legal disclaimer starts: what follows is a footer, not what the customer is saying. */
const DISCLAIMER = /^\s*(?:disclaimer\b|confidential(?:ity)?\b|this\s+(?:e-?mail|message|communication)\b[^\n]{0,60}\b(?:confidential|intended|privileged)|the\s+information\s+(?:in|contained\s+in)\s+this\b|if\s+you\s+(?:have\s+)?received\s+this\b)/i;

/** The customer's words without a legal disclaimer at the end. Nothing else is cut: a "Thanks" line can be followed by the real message. */
export function withoutDisclaimer(text: string): string {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => DISCLAIMER.test(line));
  return at < 0 ? text : lines.slice(0, at).join("\n");
}

const sentenceBounds = (text: string, at: number) => {
  const start = Math.max(text.lastIndexOf(".", at - 1), text.lastIndexOf("?", at - 1), text.lastIndexOf("!", at - 1), text.lastIndexOf("\n", at - 1)) + 1;
  const rest = text.slice(at).search(/[.!?\n]/);
  return { start, question: rest >= 0 && text[at + rest] === "?" };
};

/** A no in the text: `plain` when said outright, `asked` when only in a question ("What are your order cancellation terms?"). */
function refusalIn(text: string): { plain: boolean; asked: boolean } {
  let plain = false;
  let asked = false;
  for (const pattern of REFUSAL) {
    for (const m of text.matchAll(new RegExp(pattern.source, "gi"))) {
      if (sentenceBounds(text, m.index ?? 0).question) asked = true;
      else plain = true;
    }
  }
  return { plain, asked };
}

function snippetAt(text: string, start: number, end: number) {
  const from = Math.max(0, start - 50);
  const to = Math.min(text.length, end + 50);
  const piece = text.slice(from, to).replace(/\s+/g, " ").trim();
  return `${from > 0 ? "…" : ""}${piece}${to < text.length ? "…" : ""}`.slice(0, 200);
}

/** Yes phrases in the text: the first clear one, and whether any was only a condition, a "not" or a question ("Shall we go ahead?"). */
function yesPhrases(text: string): { clear: { phrase: string; snippet: string } | null; unclear: boolean } {
  let best: { at: number; phrase: string; snippet: string } | null = null;
  let unclear = false;
  for (const pattern of ACCEPT_WORDS) {
    for (const m of text.matchAll(new RegExp(pattern.source, "gi"))) {
      const at = m.index ?? 0;
      const { start, question } = sentenceBounds(text, at);
      const before = text.slice(start, at);
      // A question asks rather than says yes, except "can you / could you go ahead?", which is a request.
      const asks = question && !/^(?:can|could)\s+you\b/i.test(m[0]) && !/\b(?:can|could)\s+you\b[^.!?\n]*$/i.test(before);
      if (NEGATE_BEFORE.test(before) || asks) { unclear = true; continue; }
      if (!best || at < best.at) best = { at, phrase: m[0], snippet: snippetAt(text, at, at + m[0].length) };
      break;
    }
  }
  return { clear: best ? { phrase: best.phrase, snippet: best.snippet } : null, unclear };
}

/** The first clear acceptance phrase in the text, and only when nothing in it reads as a no or a cancellation. */
export function acceptanceWords(text: string): { phrase: string; snippet: string } | null {
  const said = withoutDisclaimer(text);
  const no = refusalIn(said);
  if (no.plain || no.asked || CANCEL_WORDS.test(said)) return null;
  return yesPhrases(said).clear;
}

const time = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** Labels that are never a customer's yes: bounces, auto-replies, system and supplier mail, complaints, chasers and remittances. */
const NOT_ACCEPTANCE_KINDS = new Set<InboxKind>([...NEVER_RFQ_KINDS, ...SUPPLIER_KINDS, "complaint", "chaser", "remittance"]);
/** Bounces, auto-replies and system mail never take anything back. */
const NEVER_CUSTOMER_KINDS = new Set<InboxKind>([...NEVER_RFQ_KINDS, ...SUPPLIER_KINDS]);

type Tie = AcceptanceSuggestion["tie"];

/**
 * The customer's own words in an e-mail, as they bear on this quote: from the customer, after the quote was made, not about other
 * quotes only. `tie` is how it is tied to the quote (null when it isn't: it may still cancel a PO by number). `subject` is left out
 * when it names only other quotes; `text` is the new reply text without its disclaimer.
 */
function customerWords(email: AcceptanceEmail, quote: AcceptanceQuote): { tie: Tie | null; subject: string; text: string } | null {
  if (!senderMatches(email.fromAddress, quote.customerEmails)) return null;
  const made = time(quote.createdAt);
  const came = time(email.receivedAt);
  if (made !== null && came !== null && came < made) return null;

  // An e-mail that names quote numbers is about those quotes only: one naming QUO-0013 on QUO-0012's RFQ thread (one RFQ often has
  // several quotes), or linked to QUO-0012, is never QUO-0012's.
  const key = baseQuoteKey(quote.ref);
  const named = namedQuoteKeys(email);
  const namesThis = named.has(key);
  if (named.size && !namesThis) return null;
  const tie: Tie | null = email.linkedQuoteId === quote.id ? "linked"
    : namesThis ? "named"
      : email.rfqId && quote.rfqId && email.rfqId === quote.rfqId ? "thread"
        : null;
  const subjectKeys = quoteKeysIn(email.subject ?? "");
  const subject = subjectKeys.size && !subjectKeys.has(key) ? "" : (email.subject ?? "");
  return { tie, subject, text: withoutDisclaimer(newReplyText(email.bodyText)) };
}

/** What one e-mail says about the quote. */
export type AcceptanceVerdict =
  | { outcome: "yes"; po: { value: string; normalised: string; snippet: string } | null; snippet: string }
  | { outcome: "no"; pos: string[] }
  | { outcome: "unsure"; reason: string; snippet: string };

/**
 * YES: a clear go-ahead (words, a PO, or Track A's acceptance label) and no cancel or refusal word anywhere in the customer's words.
 * NO: a plain refusal with no go-ahead. UNSURE: both, a PO next to a cancel word, a refusal only asked about together with a yes, or
 * more than one PO. null: nothing either way. When in doubt, UNSURE: never a silent drop.
 */
export function acceptanceVerdict(email: AcceptanceEmail, words: { subject: string; text: string }, quote: Pick<AcceptanceQuote, "ref">): AcceptanceVerdict | null {
  const said = `${words.subject}\n${words.text}`;
  const quoteKey = baseQuoteKey(quote.ref);
  // The PO only from the same words the yes is read from: never a subject about another quote, never the quoted history.
  const found = extractPoNumbers({ fromAddress: email.fromAddress, subject: words.subject, bodyText: words.text, attachmentNames: email.attachmentNames })
    .filter((p) => baseQuoteKey(p.value) !== quoteKey && normalisePo(p.value) !== normalisePo(quote.ref));
  const pos = [...new Map(found.map((p) => [p.normalised, p])).values()];
  const no = refusalIn(said);
  const cancelWords = CANCEL_WORDS.test(said);
  const yes = yesPhrases(said);
  const doubt = no.plain || no.asked || cancelWords;
  const snippet = (yes.clear?.snippet ?? said.replace(/\s+/g, " ").trim()).slice(0, 200);

  if (doubt && (yes.clear || yes.unclear)) return { outcome: "unsure", reason: "mentions a cancellation and a go-ahead", snippet };
  if (no.plain) return { outcome: "no", pos: pos.map((p) => p.normalised) };
  if (doubt && pos.length) return { outcome: "unsure", reason: "mentions a cancellation and a PO number", snippet };
  if (doubt) return null;
  const labelled = email.kind === "acceptance" || email.kind === "customer_po";
  if (!yes.clear && !pos.length && !labelled) return null;
  if (pos.length > 1) return { outcome: "unsure", reason: `names more than one PO number (${pos.map((p) => p.value).join(", ")})`, snippet };
  const po = pos[0] ?? null;
  return { outcome: "yes", po: po ? { value: po.value, normalised: po.normalised, snippet: po.snippet } : null, snippet: po?.snippet ?? snippet };
}

function suggestionFrom(email: AcceptanceEmail, quote: AcceptanceQuote, tie: Tie, verdict: AcceptanceVerdict): AcceptanceSuggestion | null {
  const base = { emailId: email.id, quoteId: quote.id, quoteRef: quote.ref, tie, receivedAt: email.receivedAt };
  if (verdict.outcome === "unsure") return { ...base, outcome: "unsure", reason: verdict.reason, po: null, snippet: verdict.snippet, poDiffers: false };
  if (verdict.outcome !== "yes") return null;
  const held = quote.customerPo?.trim() ? normalisePo(quote.customerPo) : null;
  return { ...base, outcome: "yes", reason: null, po: verdict.po?.value ?? null, snippet: verdict.snippet, poDiffers: Boolean(verdict.po && held && held !== verdict.po.normalised) };
}

/** Is this e-mail the customer saying yes to this quote (or UNSURE)? null when not (see the rules at the top). */
export function acceptanceSuggestion(email: AcceptanceEmail, quote: AcceptanceQuote): AcceptanceSuggestion | null {
  if (String(quote.status ?? "") !== "sent") return null;
  if (email.kind && NOT_ACCEPTANCE_KINDS.has(email.kind)) return null;
  const words = customerWords(email, quote);
  if (!words?.tie) return null;
  const verdict = acceptanceVerdict(email, words, quote);
  return verdict ? suggestionFrom(email, quote, words.tie, verdict) : null;
}

/**
 * Every e-mail's suggestion for one quote, best first. A later plain NO from the customer takes back earlier suggestions only for the
 * same PO number or the same quote: one tied to this quote takes back those with its PO (or all, when it names none, and those with no
 * PO); one not tied to it (a fresh e-mail cancelling "PO 45821") takes back only those with that PO. UNSURE e-mails take nothing back.
 * Order: YES with a PO, then a plain YES, newest first; an UNSURE e-mail newer than every YES comes first (the latest word is unclear).
 */
export function acceptanceSuggestions(emails: readonly AcceptanceEmail[], quote: AcceptanceQuote): AcceptanceSuggestion[] {
  const seen = new Set<string>();
  const unique = emails.filter((e) => !seen.has(e.id) && Boolean(seen.add(e.id)));
  const nos: Array<{ at: number; tied: boolean; pos: string[] }> = [];
  for (const e of unique) {
    if (e.kind && NEVER_CUSTOMER_KINDS.has(e.kind)) continue;
    const words = customerWords(e, quote);
    const verdict = words ? acceptanceVerdict(e, words, quote) : null;
    if (words && verdict?.outcome === "no" && (words.tie || verdict.pos.length)) nos.push({ at: time(e.receivedAt) ?? Infinity, tied: Boolean(words.tie), pos: verdict.pos });
  }
  const takenBack = (s: AcceptanceSuggestion) => {
    const at = time(s.receivedAt) ?? -Infinity;
    const po = s.po ? normalisePo(s.po) : null;
    return nos.some((no) => no.at > at && (po ? no.pos.includes(po) || (no.tied && !no.pos.length) : no.tied));
  };
  const kept = unique.map((e) => acceptanceSuggestion(e, quote)).filter((s): s is AcceptanceSuggestion => s !== null && !takenBack(s));
  const newest = (a: AcceptanceSuggestion, b: AcceptanceSuggestion) => (time(b.receivedAt) ?? 0) - (time(a.receivedAt) ?? 0);
  const yes = kept.filter((s) => s.outcome === "yes").sort((a, b) => (a.po ? 0 : 1) - (b.po ? 0 : 1) || newest(a, b));
  const unsure = kept.filter((s) => s.outcome === "unsure").sort(newest);
  const latestYes = Math.max(-Infinity, ...yes.map((s) => time(s.receivedAt) ?? -Infinity));
  return unsure.length && (time(unsure[0].receivedAt) ?? Infinity) > latestYes ? [unsure[0], ...yes, ...unsure.slice(1)] : [...yes, ...unsure];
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

/** The banner's words: "Looks like an acceptance / PO 12345: Accept QUO-0012?", or "Unsure: … check the email". */
export function acceptanceHeadline(s: Pick<AcceptanceSuggestion, "po" | "quoteRef"> & Partial<Pick<AcceptanceSuggestion, "outcome" | "reason">>): string {
  if (s.outcome === "unsure") return `Unsure: ${s.reason ?? "this email is unclear"}, check the email`;
  return s.po ? `Looks like an acceptance / PO ${s.po}: Accept ${s.quoteRef}?` : `Looks like an acceptance: Accept ${s.quoteRef}?`;
}
