/**
 * Which inbox e-mails have been answered (Inbox: the "Replied" mark and the Replied box; request by Rhys, 23 Dec 2026). Pure, except for the
 * one read of GET /api/mail/replied at the end.
 * Inputs: the stored inbox e-mails and the e-mails that went out: sent from Tolra (email_history) or from Outlook (the connected mailbox's Sent
 * Items). Outputs: for each answered e-mail, when it was answered and from where.
 * RULE. An e-mail is answered only by something sent AFTER it arrived AND sent to the person who wrote it, that is also one of:
 *   - in the same conversation (Microsoft's conversation id),
 *   - on the same RFQ, or carrying the quote made for it, or
 *   - "Re: <its subject>" to exactly the sender's address, when neither the conversation nor the RFQ can tell the two apart.
 * So forwarding a customer's e-mail is not a reply, answering one of two e-mails with the same subject marks only that one, and a customer who
 * writes again is waiting again.
 * Must not change: it is worked out on each read and stored nowhere; nothing here sends, marks or moves an e-mail; when it can't be known, the
 * caller is told (checkedFrom), so "Needs a reply" is never said on a guess.
 */
import { SHARED_MAIL_DOMAINS } from "@/lib/po-capture";

export type RepliedVia = "tolra" | "outlook";
export type Reply = { at: string; via: RepliedVia };
/** checkedFrom: Outlook's Sent Items were read back to this time; null = they could not be read (only replies sent from Tolra are known). */
export type RepliedState = { replied: Record<string, Reply>; checkedFrom: string | null };

export type Received = {
  id: string; receivedAt: string; from: string; subject: string; conversationId: string | null; rfqId: string | null;
  /** The quotes made for this e-mail: the one it is linked to, and those made from its RFQ. */
  quoteIds: readonly string[];
  /** When Tolra stored it. Nobody answering from Tolra before then had seen it (it crossed with an earlier reply). */
  storedAt?: string | null;
};
export type SentMail = { sentAt: string; to: readonly string[]; subject: string; conversationId: string | null; rfqId: string | null; quoteId: string | null; via: RepliedVia };

/** The addresses in a stored To ("a@x.example, B <b@y.example>"), lower case. */
export function addressesIn(to: string): string[] {
  return to.split(/[;,\s<>"]+/).map((a) => a.trim().toLowerCase()).filter((a) => /^[^@]+@[^@]+$/.test(a));
}

/** A subject without its Re:, Fw: and Fwd: beginnings, spaces evened out, lower case. */
export function bareSubject(subject: string): string {
  // Spaces first: the beginnings are then matched in one pass however long a stranger's subject is.
  return subject.replace(/\s+/g, " ").trim().replace(/^(?:(?:re|fw|fwd) ?(?:\[\d+\])? ?: ?)+/i, "").toLowerCase();
}

const isReplySubject = (subject: string) => /^re ?(?:\[\d+\])? ?:/i.test(subject.replace(/\s+/g, " ").trim());
const isForward = (subject: string) => /^\s*(?:fw|fwd)\s*:/i.test(subject);
const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1);

/** Whether a sent e-mail answers a received one (the rule above). */
export function answers(sent: SentMail, mail: Received): boolean {
  const sentAt = Date.parse(sent.sentAt);
  const receivedAt = Date.parse(mail.receivedAt);
  if (!Number.isFinite(sentAt) || !Number.isFinite(receivedAt) || sentAt < receivedAt) return false;
  if (sent.via === "tolra" && sentAt < Date.parse(mail.storedAt ?? "")) return false;
  const from = mail.from.trim().toLowerCase();
  if (!from.includes("@")) return false;
  const exact = sent.to.includes(from);
  // The same company counts inside one conversation, RFQ or quote: a reply often goes to a shared or colleague's address.
  // Not a forward, and not two strangers at gmail.com.
  if (!exact && (isForward(sent.subject) || SHARED_MAIL_DOMAINS.has(domainOf(from)) || !sent.to.some((a) => domainOf(a) === domainOf(from)))) return false;
  if (sent.conversationId && sent.conversationId === mail.conversationId) return true;
  if (sent.rfqId && sent.rfqId === mail.rfqId) return true;
  if (sent.quoteId && mail.quoteIds.includes(sent.quoteId)) return true;
  // Known to be another conversation or another RFQ: the same subject means nothing (many customers send every request as "RFQ").
  if ((sent.conversationId && mail.conversationId) || (sent.rfqId && mail.rfqId)) return false;
  if (!exact || !isReplySubject(sent.subject)) return false;
  const subject = bareSubject(mail.subject);
  return subject !== "" && bareSubject(sent.subject) === subject;
}

/** Every answered e-mail with its FIRST answer. */
export function findReplies(received: readonly Received[], sent: readonly SentMail[]): Record<string, Reply> {
  const oldestFirst = [...sent].sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt));
  const out: Record<string, Reply> = {};
  for (const mail of received) {
    const first = oldestFirst.find((s) => answers(s, mail));
    if (first) out[mail.id] = { at: first.sentAt, via: first.via };
  }
  return out;
}

/** The signed-in company's answered e-mails, or null when they could not be read. Never throws. */
export async function fetchReplied(fetchFn: typeof fetch = fetch): Promise<RepliedState | null> {
  try {
    const res = await fetchFn("/api/mail/replied", { method: "GET", cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { replied?: unknown; checkedFrom?: unknown } | null;
    if (!body || typeof body.replied !== "object" || body.replied === null) return null;
    const replied: Record<string, Reply> = {};
    for (const [id, r] of Object.entries(body.replied as Record<string, { at?: unknown; via?: unknown } | null>)) {
      if (typeof r?.at === "string" && (r.via === "tolra" || r.via === "outlook")) replied[id] = { at: r.at, via: r.via };
    }
    return { replied, checkedFrom: typeof body.checkedFrom === "string" ? body.checkedFrom : null };
  } catch {
    return null;
  }
}
