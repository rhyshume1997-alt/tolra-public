// Inbox triage (plan "email to invoice", PR 1; module 6). PURE: no I/O, no database, no AI, no clock.
// Inputs: one inbox message as read from Microsoft Graph (subject, sender, body text, the few headers in THREAD_HEADERS) and what the
// company's records say about the sender (its customers' and suppliers' addresses, its own mailbox address).
// Outputs: the message's kind (inbox-kinds.ts: the same fixed list as proposal p184's CHECK), the subject of the thread it answers (for
// the subject fallback) and a short plain bounce reason. A kind is a LABEL only: it never acts; every action on it is a suggestion a
// person confirms (other tracks build those on these labels).
// Must not change: a bounce, an auto-reply or system mail is NEVER an RFQ; anything that does not clearly match a kind is "unsure" (a
// person sorts it), never silently dropped. Rules only: no AI here (an AI classifier, if ever added, may only refine "unsure").
// Review #773: known customers and suppliers are read before the machine-sender rules (whole local parts only); only "auto-replied" is an
// automatic reply ("auto-generated" ERP mail is read normally); the label comes from the sender's own new words (no quoted history,
// signature or legal footer); a 4.x.x delay is not a bounce; mail from the company's own mailbox is system and its staff's is never an RFQ.
// Re-review of #773: a bounce status comes from the report's DSN "Status:"/"Action:" lines (or a code beside "status"/"error" in the
// report's own text), never from part numbers, dates or IPs; a subject alone never makes a bounce or system label (a bounce needs a
// machine sender, an empty return path or DSN lines); a no-reply or bulk sender is read for PO/remittance wording first and only lowers
// confidence; signature, sign-off and disclaimer cuts happen only at real blocks.
import { INBOX_KINDS, type InboxKind, NEVER_RFQ_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";

export { INBOX_KINDS, NEVER_RFQ_KINDS, type InboxKind };

/** The extra Graph fields read when the company's inbox flow is on (Mail.Read is enough; no new permission). */
export const THREAD_SELECT = "conversationId,internetMessageHeaders";
/** The only headers kept from internetMessageHeaders (everything else is dropped at once). */
export const THREAD_HEADERS = ["in-reply-to", "references", "auto-submitted", "content-type", "precedence", "list-unsubscribe", "x-autoreply",
  "x-autorespond", "x-auto-response-suppress", "return-path"] as const;

export type ThreadFields = {
  conversationId: string | null;
  inReplyTo: string | null;
  references: string[];
  /** Lower-cased header name to its (trimmed, at most 500 characters) value, THREAD_HEADERS only. */
  headers: Record<string, string>;
};

type GraphThreadPart = { conversationId?: unknown; internetMessageHeaders?: unknown };

const MAX_REFERENCES = 50;
const MAX_HEADER = 500;

/** The thread fields of one Graph message (only the headers above; ids are kept as Graph gives them). */
export function readThreadFields(m: GraphThreadPart): ThreadFields {
  const headers: Record<string, string> = {};
  if (Array.isArray(m.internetMessageHeaders)) {
    for (const h of m.internetMessageHeaders as Array<{ name?: unknown; value?: unknown }>) {
      const name = typeof h?.name === "string" ? h.name.trim().toLowerCase() : "";
      if (!name || !(THREAD_HEADERS as readonly string[]).includes(name) || typeof h.value !== "string") continue;
      if (headers[name] === undefined) headers[name] = h.value.trim().slice(0, name === "references" ? 20_000 : MAX_HEADER);
    }
  }
  const ids = (value: string | undefined) => (value ? value.match(/<[^<>\s]+>/g) ?? [] : []);
  const inReplyTo = ids(headers["in-reply-to"])[0] ?? null;
  const references = [...new Set(ids(headers["references"]))].slice(-MAX_REFERENCES);
  if (headers["references"]) headers["references"] = headers["references"].slice(0, MAX_HEADER);
  return {
    conversationId: typeof m.conversationId === "string" && m.conversationId.trim() ? m.conversationId.trim().slice(0, 512) : null,
    inReplyTo,
    references,
    headers,
  };
}

export type TriageInput = {
  subject: string | null;
  from: string | null;
  fromName?: string | null;
  bodyText: string | null;
  hasAttachments?: boolean;
  thread?: ThreadFields | null;
};

export type TriageContext = {
  /** The company's own connected mailbox address(es), lower case: mail from it is the company writing to itself (system). */
  ownAddresses?: readonly string[];
  /** The company's staff addresses, lower case: mail they send or forward in is never made an RFQ by itself (a person sorts it). */
  staffAddresses?: readonly string[];
  customerEmails?: readonly string[];
  supplierEmails?: readonly string[];
};

export type Triage = {
  kind: InboxKind;
  /** Why, in a few plain words (for logs and the "Inbox to sort" list; never message text). */
  reason: string;
  /** The subject with reply, forward, bounce and auto-reply prefixes taken off: the sent e-mail's subject, for the subject fallback. */
  threadSubject: string | null;
  /** For a bounce: a short plain reason ("Mailbox not found"), else null. */
  bounceReason: string | null;
  /** For a bounce: the DSN status read from the report (a permanent failure is 5.x.x), else null. */
  bounceStatus: string | null;
  /** For a bounce: the address that failed, when the report names it, else null. */
  failedRecipient: string | null;
  /** For a bounce: the Message-ID of the e-mail that failed, when the report quotes it, else null. */
  originalMessageId: string | null;
  /** For a bounce: Tolra's own X-Tolra-Ref (the e-mail history id it sent with), when the report quotes it, else null. */
  tolraRef: string | null;
};

const PREFIX = /^\s*(re|aw|sv|antw|vs|fw|fwd|wg|tr|rif|r|undeliverable|undelivered mail returned to sender|undelivered|delivery has failed|delivery status notification( \(failure\))?|mail delivery failed|returned mail|failure notice|message not delivered|unzustellbar|nicht zustellbar|non remis|impossible de remettre|non recapitabile|impossibile recapitare( il messaggio)?|no se puede entregar|no entregado|onbestelbaar|niet bezorgd|automatic reply|auto(matic)?[- ]?reply|autoreply|out of (the )?office( reply)?|abwesend|abwesenheitsnotiz|automatische antwort|réponse automatique|risposta automatica|respuesta automática|automatisch antwoord)\s*:\s*/i;

/** The subject without any number of reply / forward / bounce / auto-reply prefixes ("RE: Undeliverable: Invoice INV-1" -> "Invoice INV-1"). */
export function threadSubject(subject: string | null | undefined): string | null {
  let s = (subject ?? "").trim();
  for (let i = 0; i < 10; i += 1) {
    const next = s.replace(PREFIX, "").replace(/^\s*\[(ext|external)\]\s*/i, "").trim();
    if (next === s) break;
    s = next;
  }
  return s ? s.slice(0, 500) : null;
}

const BOUNCE_SUBJECT = /^\s*(undeliverable|undelivered mail|undelivered|delivery has failed|delivery status notification|mail delivery failed|mail delivery subsystem|returned mail|failure notice|message not delivered|delivery failure|non[- ]?delivery|delivery delayed|unzustellbar|nicht zustellbar|non remis|impossible de remettre|non recapitabile|impossibile recapitare|no se puede entregar|no entregado|onbestelbaar|niet bezorgd)\b/i;
const BOUNCE_SENDER = /^(postmaster|mailer-daemon|microsoftexchange[0-9a-f]*)@/i;
// A delivery report's subject that says the server is still trying (only read once the mail is known to be a report).
const DELAY_SUBJECT = /\b(delay(ed)?|verzögert|retard(é|e)e?|ritardat[oa]|retrasad[oa]|vertraagd)\b/i;
const NOT_ARRIVED = /\b(non[- ]?delivery of|(have|has)( still)? not (arrived|been (delivered|received))|(haven'?t|hasn'?t) (arrived|been delivered)|not (yet )?(arrived|received)|still (waiting for|not received))\b/i;
const AUTO_SUBJECT = /^\s*(automatic reply|auto(matic)?[- ]?reply|autoreply|out of (the )?office|ooo\b|abwesend|abwesenheitsnotiz|automatische antwort|réponse automatique|risposta automatica|respuesta automática|automatisch antwoord)/i;
// The WHOLE local part (an optional +tag or -suffix after it): "newsome@" or "newsdesk@" are people, not machines (review #773 M1).
const SYSTEM_SENDER = /^(do[-_.]?not[-_.]?reply|no[-_.]?reply|notifications?|alerts?|mailer|bounces?|newsletters?|marketing|news)([+._-][a-z0-9]{1,20})?@/i;
const SYSTEM_DOMAINS = /@([a-z0-9-]+\.)*(microsoft\.com|microsoftonline\.com|office\.com|office365\.com|accountprotection\.microsoft\.com|email\.microsoft\.com|linkedin\.com)$/i;
const SUPPLIER_INVOICE = /\b(invoice|statement of account|account statement|credit note|pro-?forma)\b/i;
const SUPPLIER_DN = /\b(delivery note|despatch note|dispatch note|advice note|goods (have been )?(despatched|dispatched|shipped)|shipping (notification|confirmation)|consignment|tracking number)\b/i;
const CERT = /\b(material cert(ificate)?s?|mill cert(ificate)?s?|test cert(ificate)?s?|inspection cert(ificate)?s?|en ?10204|3\.1 cert(ificate)?s?|cert(ificate)? of conformi?ty|c ?of ?c|coc|heat (no|number)|cast (no|number))\b/i;
const SUPPLIER_QUOTE = /\b(our (quote|quotation|price|offer)|please find (our|the) (quote|quotation)|quotation (no|number|ref)|price (list|breakdown)|lead ?time)\b/i;
const COMPLAINT = /\b(complaint|non[- ]?conform(ance|ing|ity)?|ncr|reject(ed|ion)? (of )?(the )?(parts|items|goods|batch|order)|faulty|defect(s|ive)?|out of tolerance|wrong (parts|size|dimensions?|material)|damaged|not (to|as per) (drawing|spec)|return(ing)? (the )?(parts|goods|items)|rma|credit (request|required))\b/i;
const CHASER = /\b(where('s| is) (my|our|the) (order|parts|delivery|job)|(any )?update on (my|our|the) (order|job|delivery|parts)|when (will|can|might) (we|i) (expect|receive|get|have) (my|our|the) (order|parts|delivery|goods)|chasing (up )?(the |our |my )?(order|parts|delivery)|status of (our|my|the) order|are (the parts|they) ready)\b/i;
// "Expected delivery date" or "ETA" alone is also how an RFQ asks for a lead time (review #773 N1): a chaser only with an order of ours named.
const DATE_ASK = /\b(expected (delivery|despatch|dispatch) date|eta)\b/i;
const ORDER_NAMED = /\b((our|my|the) order|order (no|number|ref)|purchase order|p\.?o\.? ?(no|number|#)|po[-\s]?\d{3,})\b/i;
const ACCEPTANCE = /\b(accept(ed)?( your| the)? (quote|quotation|price|offer)|please (go ahead|proceed)|happy to (go ahead|proceed)|go ahead (with|and)|we('d| would) like to (order|proceed|go ahead)|(confirm|place)(ed)? (an |the |our )?order|order (is )?confirmed|you have the order)\b/i;
const DRAWING_REV = /\b((updated|revised|new|latest) (drawing|drg|revision|rev)|(drawing|drg)s? (at |to |now )?rev(ision)?\.? ?[a-z0-9]{1,3}|supersedes)\b/i;
const REMITTANCE =/\b(remittance( advice)?|payment advice|payment notification|we have (now )?paid|has been paid|payment (has been |was )?(made|sent|processed|released)|paid (by|via) (bacs|faster payment|bank transfer))\b/i;
const CUSTOMER_PO = /\b(purchase order|our order( no| number)?|official order|p\.?o\.?\s*(no\.?|number|num|#)\s*[:#]?\s*[a-z0-9][a-z0-9/-]{2,}|po[-\s]?\d{3,})\b/i;
const REPLY_SUBJECT = /^\s*(re|aw|sv|antw|vs)\s*:/i;
// A request for a price from an automated sender (a procurement portal's no-reply or notifications address): never hidden as system.
// Broad on purpose (ChatGPT, #773 M1 re-review): a wrong "unsure" costs a click, a request hidden as system loses the job.
const AUTOMATED_RFQ = /\b(rfq|rfp|rfi|rfx|r\.f\.q|quot(e|es|ed|ing|ation|ations)|tender\w*|bids?|enquir\w*|inquir\w*|sourcing (event|request)|request for (proposal|information|pricing|price)|estimat\w*|cost(s|ing)?|pric(e|es|ing)|(submit|provide|send|enter|give|return) (your |a |the )?(price|prices|pricing|rates?|offer|bid))\b/i;
const RFQ_WORDS = /\b(rfq|r\.f\.q|quot(e|ation|ing)|price|pricing|cost(ing)?|estimate|enquiry|inquiry|tender|request for|can you (make|machine|supply|quote|do)|could you (make|machine|supply|quote|do)|drawing|drg|step file|\.step\b|\.stp\b|\.dxf\b|\.pdf\b|machin(e|ing)|cnc|turn(ed|ing)|mill(ed|ing)|fabricat|weld|qty|quantity|off\b|pcs\b|pieces|parts?)\b/i;

function header(t: ThreadFields | null | undefined, name: (typeof THREAD_HEADERS)[number]) {
  return t?.headers[name]?.toLowerCase() ?? "";
}

/** A short plain reason from the bounce's text (its DSN status code when there is one). Never the message text itself. */
export function bounceReason(text: string | null | undefined): string {
  return statusReason(reportDsn(text).status) ?? wordingReason(text);
}

/** The reason a DSN status stands for (review #814, Neon M5: the status the report was classified by, never a second read of the text). */
export function statusReason(status: string | null | undefined): string | null {
  const code = (status ?? "").match(/^([45])\.(\d{1,3})\.(\d{1,3})$/);
  if (!code) return null;
  const [, cls, sub, detail] = code;
  if (cls === "4") return "Delayed: the receiving server will try again";
  if (sub === "1" && (detail === "1" || detail === "10")) return "Mailbox not found";
  if (sub === "1") return "Address not recognised";
  if (sub === "2" && detail === "2") return "Mailbox full";
  if (sub === "2") return "Mailbox unavailable";
  if (sub === "4") return "Receiving server not found";
  if (sub === "7") return "Rejected by the receiving server";
  return "Not delivered";
}

/** The reason from a report's wording, only when it has no DSN status. */
function wordingReason(text: string | null | undefined): string {
  const t = text ?? "";
  if (/(recipient|address|mailbox|user)[^.\n]{0,40}(not found|unknown|does(n'?t| not) exist|wasn'?t found|no such)/i.test(t)) return "Mailbox not found";
  if (/mailbox (is )?full|quota exceeded|over quota/i.test(t)) return "Mailbox full";
  if (/(blocked|rejected|refused|spam|policy)/i.test(t)) return "Rejected by the receiving server";
  return "Not delivered";
}

// Where a delivery report's own words end (review #773 M-A): below them are the failed message's headers and text, with Received lines,
// IP addresses (52.5.12.34) and the customer's own words (a part "5.2.1-A", a date "5.12.26"). None of that is ever read for the status.
const REPORT_CUTS = [
  /^\s*original message headers\s*:?/im,
  /^\s*received:\s/im,
  /^\s*-{2,}\s*(original|forwarded) message/im,
  /^\s*-*\s*this is a copy of the message/im,
  /^\s*content-type:\s*(message|text)\/(rfc822|rfc822-headers)/im,
];
/** A real DSN code (RFC 3463: class 4 or 5, subject 0 to 7). */
const DSN_CODE = String.raw`[45]\.[0-7]\.\d{1,3}`;

/** The report's own words: the delivery report above the quoted original. */
export function reportOwnText(text: string | null | undefined): string {
  const t = (text ?? "").slice(0, 50_000).replace(/\r\n?/g, "\n");
  let end = t.length;
  for (const cut of REPORT_CUTS) {
    const at = t.search(cut);
    if (at >= 0 && at < end) end = at;
  }
  return t.slice(0, end);
}

/**
 * What the delivery report itself says (review #773 M-A): its DSN "Action:" (failed / delayed) and status, read ONLY from the report's own
 * words (never the subject, never the quoted original): a "Status: X.Y.Z" line, else an SMTP reply ("550 5.1.1", "451 4.4.7"), else a
 * code right beside "status" or "error". A permanent (5.x.x) one wins over a delay (4.x.x) when both appear (retries, then the failure).
 */
export function reportDsn(body: string | null | undefined): { action: "failed" | "delayed" | "delivered" | null; status: string | null } {
  const own = reportOwnText(body);
  // One report can cover several recipients: if ANY failed, the report is a failure (review #773, ChatGPT 3), even beside a delay.
  const action = /^\s*action:\s*failed\b/im.test(own) ? "failed" : /^\s*action:\s*delayed\b/im.test(own) ? "delayed"
    : /^\s*action:\s*(delivered|relayed|expanded)\b/im.test(own) ? "delivered" : null;
  // A code is never a piece of a longer dotted number (review #814, Neon M1): "52.5.4.10" and "5.2.3.4" are IP addresses, not statuses.
  const code = (cls: "4" | "5") => String.raw`(?<![\d.])(${DSN_CODE.replace("[45]", cls)})(?![\d.])`;
  const strict = (cls: "4" | "5") => own.match(new RegExp(String.raw`^\s*status:\s*${code(cls)}`, "im"))?.[1]
    ?? own.match(new RegExp(String.raw`\b${cls}\d\d[\s-]#?${code(cls)}`))?.[1]
    ?? null;
  // The loose "status ... code" / "error ... code" form is the last resort for either class, after both strict forms.
  const loose = (cls: "4" | "5") => own.match(new RegExp(String.raw`\b(?:status|error)\b[^\n]{0,30}?${code(cls)}`, "i"))?.[1] ?? null;
  return { action, status: strict("5") ?? strict("4") ?? loose("5") ?? loose("4") };
}

/** The blank-line-separated block of a multi-recipient report that says "Action: failed" (the first one), else null. */
function failedBlock(own: string): string | null {
  return own.split(/\n[ \t]*\n/).find((b) => /^\s*action:\s*failed\b/im.test(b)) ?? null;
}

/** The DSN status of a delivery report's body, as reportDsn reads it, else null. */
export function bounceStatus(text: string | null | undefined): string | null {
  return reportDsn(text).status;
}

const ADDRESS = String.raw`[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}`;
/** What a delivery report names: the address that failed, the failed e-mail's Message-ID and Tolra's X-Tolra-Ref. Never the message text. */
export function bounceFacts(text: string | null | undefined): { failedRecipient: string | null; originalMessageId: string | null; tolraRef: string | null } {
  const t = (text ?? "").slice(0, 50_000);
  const recipient = [
    new RegExp(String.raw`(?:final|original)-recipient:\s*rfc822;\s*<?(${ADDRESS})>?`, "i"),
    new RegExp(String.raw`(?:your message to|wasn't delivered to|was not delivered to|couldn't be delivered to|could not be delivered to|delivery to the following recipients? failed[^\n]*\n)\s*<?(${ADDRESS})>?`, "i"),
    new RegExp(String.raw`^\s*<(${ADDRESS})>\s*:`, "im"),
  ].map((re) => t.match(re)?.[1]).find(Boolean);
  const messageId = t.match(/^\s*(?:original-)?message-id:\s*(<[^<>\s]{3,900}>)/im)?.[1] ?? null;
  const ref = t.match(/^\s*x-tolra-ref:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/im)?.[1] ?? null;
  return { failedRecipient: recipient ? recipient.toLowerCase() : null, originalMessageId: messageId, tolraRef: ref ? ref.toLowerCase() : null };
}

// Where a reply's own new words end (review #773 M3): the quoted message, a forwarded one, the signature or a legal footer below must not
// decide the label. The same approach as Track D's lib/email-reply-text.ts (newReplyText), plus signature and disclaimer cuts.
const QUOTE_CUTS = [
  /^\s*-{2,}\s*(?:Original|Forwarded) Message\s*-{2,}/im,
  /^\s*On\b[^\n]{0,200}\bwrote:\s*$/im,
  /^\s*From:\s.+$/im,
  /^\s*_{8,}\s*$/m,
  /^\s*Sent from my\b/im,
];
const SIGNATURE_CUTS = [/^\s*--\s*$/m];
// A sign-off line ("Thanks", "Kind regards") ends the new words only when what follows is a signature block (review #773 re-review):
// "Hi John,\nThanks\nThe parts arrived damaged..." goes on to the complaint.
const SIGN_OFF = /^\s*((kind|best|warm|many)? ?(regards|wishes|thanks)|thank you|cheers|sincerely|yours sincerely|yours faithfully)[,.!]?\s*$/gim;
// A legal footer only: "This email is to confirm our order" is the sender's own words, not a disclaimer (review #773 S2).
const DISCLAIMER_CUTS = [
  /^\s*(disclaimer\b|confidential(ity)?\s*(notice|disclaimer|statement|warning)\b|confidential(ity)?\s*:?\s*$)/im,
  /^[^\n]{0,40}\bthis (e-?mail|message|communication)\b[^\n]*\b(confidential|privileged|intended (recipient|solely|only|for)|virus(es)?|unauthori[sz]ed|legally|prohibited|may not be used)\b/im,
  /^\s*the information (contained )?in this (e-?mail|message)\b/im,
  /^\s*if you (are not the intended recipient|have received this (e-?mail|message) in error)\b/im,
  /^\s*(registered (in|office)|company (registration|reg\.?) (no|number))\b/im,
];

function cutAt(text: string, cuts: readonly RegExp[], from = 0): string {
  let end = text.length;
  for (const cut of cuts) {
    const at = text.slice(from).search(cut);
    if (at >= 0 && from + at < end) end = from + at;
  }
  return text.slice(0, end);
}

/**
 * The sender's own new words: above the quoted or forwarded message, without "> " lines, the signature or a legal footer. A message with no
 * new words (a bare forward) is read in full. Only ever a prefix of the input (minus quoted lines).
 */
export function newMessageText(body: string | null | undefined): string {
  const text = (body ?? "").slice(0, 20_000).replace(/\r\n?/g, "\n");
  const reply = cutAt(text, QUOTE_CUTS).split("\n").filter((line) => !/^\s*>/.test(line)).join("\n");
  if (!reply.trim()) return text;
  // A signature or footer is cut only below some words of the sender's own ("Thanks." alone stays the whole reply).
  const firstWords = reply.search(/\S/);
  const footer = cutAt(reply, [...SIGNATURE_CUTS, ...DISCLAIMER_CUTS], firstWords + 1);
  const cleaned = footer.slice(0, signOffAt(footer, firstWords + 1));
  return cleaned.trim() ? cleaned : reply;
}

const CONTACT_LINE = /(@|https?:|www\.|\b(tel|phone|mob(ile)?|fax|direct|office)\b|\+?\d[\d\s().-]{6,})/i;
// Words a sentence has and a name, job title, company or address line doesn't ("The parts arrived damaged.", "Two are scratched").
const SENTENCE_WORDS = /\b(i|we|you|they|he|she|it|is|are|was|were|be|been|am|have|has|had|do|does|did|will|would|can|could|should|shall|may|might|must|please|our|my|your|their|this|that|these|those|not|arrived|need|want|sent|received)\b/i;
// A line ending a sentence; a company's "Ltd." or "Co." is not one.
const SENTENCE_END = /[.!?]$/;
const ABBREVIATION_END = /\b(ltd|inc|co|plc|llc|llp|corp|gmbh|bv|st|rd|ave|dept|eng|tech|mr|mrs|ms|dr)\.$/i;

/**
 * A signature block: name, job title, company, address or contact lines only (review #773, ChatGPT): each a contact line, or a short
 * line that is not a sentence (no sentence ending, no sentence words). Real sentences below a "Thanks" are never a signature.
 */
function signatureLike(tail: string): boolean {
  const lines = tail.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.length <= 15 && lines.every((l) => CONTACT_LINE.test(l)
    || (l.split(/\s+/).length <= 6 && !SENTENCE_WORDS.test(l) && (!SENTENCE_END.test(l) || ABBREVIATION_END.test(l))));
}

/** Where the first sign-off line followed by a signature block starts, else the end. */
function signOffAt(text: string, from: number): number {
  for (const m of text.matchAll(SIGN_OFF)) {
    const at = m.index ?? 0;
    if (at < from) continue;
    if (signatureLike(text.slice(at + m[0].length))) return at;
  }
  return text.length;
}

const lower = (list: readonly string[] | undefined) => new Set((list ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean));

/** One message's kind. The order matters: a bounce is checked before an auto-reply (both are machine-made), system mail before people. */
export function triageMessage(m: TriageInput, ctx: TriageContext = {}): Triage {
  const subject = (m.subject ?? "").trim();
  const from = (m.from ?? "").trim().toLowerCase();
  const fullBody = m.bodyText ?? "";
  const t = m.thread ?? null;
  const base = { threadSubject: threadSubject(subject), bounceReason: null as string | null, bounceStatus: null as string | null,
                 failedRecipient: null as string | null, originalMessageId: null as string | null, tolraRef: null as string | null };
  const out = (kind: InboxKind, reason: string): Triage => ({ ...base, kind, reason });

  // Known customers and suppliers first: "marketing@" or "notifications@" at a customer is that customer (review #773 M1), and their mail
  // never goes down the bounce or delay path without the report content type (review #773 M-B).
  const customer = lower(ctx.customerEmails).has(from);
  const supplier = !customer && lower(ctx.supplierEmails).has(from);
  // One address held for a customer AND a supplier: neither reading is safe (a supplier's invoice read as a customer's PO files the wrong paper), so a person decides.
  const bothSides = customer && lower(ctx.supplierEmails).has(from);

  // A delivery report needs MACHINE evidence (review #773 M-B): its content type (multipart/report, delivery-status), or a report sender
  // (postmaster, mailer-daemon, Exchange) or an empty return path or DSN lines in the body, together with delivery words in the subject.
  // A subject alone ("Delivery delayed? where is our order", "Non-delivery of PO 4512") is a person writing: read on.
  // Quotes and spaces in MIME parameters vary: report-type="delivery-status" is the same as report-type=delivery-status.
  const contentType = header(t, "content-type").replace(/["\s]/g, "");
  const returnPath = header(t, "return-path");
  // A read receipt (MDN) is a machine report too, never work (review #773, ChatGPT 4).
  if (contentType.includes("report-type=disposition-notification") || contentType.includes("message/disposition-notification")) {
    return out("system", "read receipt");
  }
  const reportType = contentType.includes("report-type=delivery-status") || contentType.includes("message/delivery-status");
  const own = reportOwnText(fullBody);
  // DSN lines (review #773 re-review): a "Status:" line holding a real code (4.x.x / 5.x.x) together with another DSN field ("Action:
  // failed|delayed", "Final-Recipient:", "Reporting-MTA:"). "Status: Dispatched" on a delivery note or "Status: rejected" on a parts
  // complaint is a person's word, not a report.
  const dsnStatusLine = new RegExp(String.raw`^\s*status:\s*(?:${DSN_CODE}|2\.[0-7]\.\d{1,3})(?![\d.])`, "im").test(own);
  const dsnField = /^\s*(?:action:\s*(?:failed|delayed|delivered|relayed|expanded)\b|final-recipient:|reporting-mta:)/im.test(own);
  const dsnBody = (dsnStatusLine && dsnField) || /\b(remote server returned|diagnostic information for administrators)\b/i.test(own);
  // An automatic reply wins over the bounce path unless the mail is a real delivery report (review #814, Neon M2): "Return-Path: <>" is
  // how out-of-office replies are sent too. "X-Autoreply: no" is a person's word, not an auto-reply (nice-to-have).
  const autoSubmitted = header(t, "auto-submitted").split(";")[0].trim();
  const precedence = header(t, "precedence");
  const flagged = (name: "x-autoreply" | "x-autorespond") => {
    const v = header(t, name).trim();
    return v !== "" && !/^(no|false|0|off)\b/.test(v);
  };
  const autoReply = autoSubmitted === "auto-replied" || AUTO_SUBJECT.test(subject) || flagged("x-autoreply") || flagged("x-autorespond")
    || precedence === "auto_reply";
  // A report sender or DSN lines in the body plus delivery words, or ONLY an empty return path plus a real bounce subject: an ERP's
  // "Purchase Order PO-9912 - Delivery Schedule" with Return-Path <> is a PO, not a bounce.
  const strongMachine = BOUNCE_SENDER.test(from) || dsnBody;
  const deliveryWords = BOUNCE_SUBJECT.test(subject) || /deliver|undeliver|fail|returned|zustell|recapit|entregar|bezorgd|delay|verzögert/i.test(subject);
  const bounceSignal = (strongMachine && deliveryWords) || (returnPath === "<>" && BOUNCE_SUBJECT.test(subject));
  if (reportType || (!customer && !supplier && !(autoReply && !strongMachine) && bounceSignal)) {
    const dsn = reportDsn(fullBody);
    // A delivery or relay receipt (Action: delivered / relayed / expanded, or a 2.x.x status and no failure) is a machine report, not a bounce.
    // "Delivered: <subject>" is Exchange's delivery receipt (nice-to-have), unless the report itself says it failed.
    if (dsn.action === "delivered" || (dsn.action !== "failed" && dsn.status === null && /^\s*(delivered|relayed)\s*:/i.test(subject))
        || (dsn.action === null && dsn.status === null && /^\s*status:\s*2\.[0-7]\.\d{1,3}\b/im.test(own))) {
      return out("system", "delivery receipt");
    }
    // A delay (the server is still trying) is not a failure (review #773 M4 / M-A): its own Action or status says so, or its subject does
    // ("Delivery delayed", "(Delay)", "Zustellung verzögert"). Kept as system mail; it never marks a sent e-mail.
    const permanent = dsn.status?.startsWith("5.") === true && dsn.action !== "delayed";
    if (dsn.action === "delayed" || dsn.status?.startsWith("4.")
        || (!permanent && (DELAY_SUBJECT.test(subject) || /\bdelivery (has been |is )?delayed\b/i.test(own)))) {
      return out("system", "delivery delayed: the server is still trying");
    }
    const report = `${subject}\n${fullBody.slice(0, 50_000)}`;
    // One report can cover several recipients: the failed recipient and the reason come from the failed block, not a delayed one beside it.
    const failed = failedBlock(own);
    const facts = bounceFacts(report);
    const blockRecipient = failed ? bounceFacts(failed).failedRecipient : null;
    // The reason comes from the DSN status the report was classified by (the failed block's own when it has one), wording only without one.
    const status = (failed ? reportDsn(failed).status : null) ?? dsn.status;
    return { ...out("bounce", "delivery failure report"), bounceReason: statusReason(status) ?? bounceReason(failed ?? own), bounceStatus: status, ...facts, failedRecipient: blockRecipient ?? facts.failedRecipient };
  }

  // Only "auto-replied" (an out-of-office or similar) is an automatic reply. "auto-generated" is how ERP and purchasing systems send POs
  // and RFQs: that mail goes on to be read like any other (review #773 M2). Only the first token counts ("no; x-comment=..." is "no").
  if (autoReply) return out("auto_reply", "automatic reply");

  if (from && lower(ctx.ownAddresses).has(from)) return out("system", "sent from the company's own mailbox");
  if (!customer && !supplier && SYSTEM_DOMAINS.test(from)) return out("system", "automated sender");

  // The sender's own new words only: quoted history, a forwarded message, the signature and legal footers never decide (review #773 M3).
  const body = newMessageText(fullBody).slice(0, 5000);
  const text = `${subject}\n${body}`;
  const head = `${subject}\n${body.slice(0, 1500)}`;

  if (bothSides) return out("unsure", "this address is held for both a customer and a supplier: a person decides");

  // Bulk or no-reply mail from someone we don't know (review #773 M-C): ERP purchase orders and accounts-payable remittances are sent
  // exactly this way, so the business kinds are still read; an automated sender only lowers confidence. Known customers and suppliers
  // are read as usual whatever headers their system adds (an AP platform's List-Unsubscribe).
  const bulk = precedence === "bulk" || precedence === "list" || precedence === "junk" || Boolean(header(t, "list-unsubscribe"));
  if (!customer && !supplier && (bulk || !from || SYSTEM_SENDER.test(from))) {
    if (CUSTOMER_PO.test(subject) || CUSTOMER_PO.test(head)) return out("customer_po", "purchase order wording (an automated sender)");
    if (REMITTANCE.test(text)) return out("remittance", "payment or remittance wording (an automated sender)");
    // Procurement portals send RFQs from no-reply / notifications addresses (review #773, ChatGPT): a person decides, never hidden.
    // (the subject and the whole cleaned body, 5,000 characters, not just the head: a request can come after a long greeting)
    if (AUTOMATED_RFQ.test(text)) return out("unsure", "request wording (an automated sender)");
    if (SUPPLIER_INVOICE.test(subject) || m.hasAttachments) return out("unsure", "an automated sender, but it may be business mail");
    return out("system", bulk ? "mailing list or bulk mail" : "automated sender");
  }
  if (supplier) {
    if (CERT.test(head)) return out("material_cert", "a supplier's certificate");
    if (SUPPLIER_DN.test(head)) return out("supplier_delivery_note", "a supplier's delivery note");
    if (SUPPLIER_INVOICE.test(subject) || /\binvoice (no|number|#)/i.test(head)) return out("supplier_invoice", "a supplier's invoice or statement");
    if (SUPPLIER_QUOTE.test(head) || /\bquot(e|ation)\b/i.test(subject)) return out("supplier_quote", "a supplier's quote");
    return out("supplier", "a supplier's address");
  }
  if (REMITTANCE.test(text)) return out("remittance", "payment or remittance wording");
  if (COMPLAINT.test(head)) return out("complaint", "complaint or return wording");
  // "Non-delivery of PO 4512" / "the parts have not arrived" is chasing an order, not a new PO (review #773 M-B).
  if (NOT_ARRIVED.test(head) || CHASER.test(subject)) return out("chaser", "asking about an order or its delivery");
  // A PO in the subject wins; "any update on our order?" in the body is a chaser, not a new PO.
  if (CUSTOMER_PO.test(subject)) return out("customer_po", "purchase order wording");
  if (CHASER.test(head) || (DATE_ASK.test(head) && ORDER_NAMED.test(head))) return out("chaser", "asking about an order or delivery date");
  if (customer && CUSTOMER_PO.test(head)) return out("customer_po", "purchase order wording");
  if (ACCEPTANCE.test(head)) return out("acceptance", "acceptance wording");
  if (DRAWING_REV.test(head)) return out("drawing_revision", "a new or revised drawing");
  if (CERT.test(subject)) return out("material_cert", "a certificate");
  if (t?.inReplyTo || REPLY_SUBJECT.test(subject)) return out("reply", "a reply");
  // Mail the company's own staff send or forward in is never made an RFQ by itself: a person sorts it (review #773 M5).
  if (lower(ctx.staffAddresses).has(from)) return out("unsure", "sent or forwarded by your own staff");
  if (customer || m.hasAttachments || RFQ_WORDS.test(text)) return out("rfq", customer ? "from a customer" : "request wording");
  return out("unsure", "doesn't clearly match a kind");
}
