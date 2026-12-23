import "server-only";

// Reads what GET /api/mail/replied needs to say which inbox e-mails were answered (the rule: lib/inbox/replied.ts).
// Inputs: the signed-in person's own database session (company RLS decides every row) and the company's Microsoft token, if any.
// Outputs: RepliedState: e-mail ids, times and "tolra" or "outlook" only. No address, subject or text of a sent e-mail leaves the server.
// Must not change: GET only on the mailbox, with the Mail.Read permission the inbox check already uses (sent-ids.ts listSentSince); nothing is
// written to the database or the mailbox. Sent Items that can't be read give checkedFrom null, never a guess.
import type { SupabaseClient } from "@supabase/supabase-js";

import { addressesIn, findReplies, type Received, type RepliedState, type SentMail } from "@/lib/inbox/replied";
import { listSentSince } from "@/lib/integrations/microsoft/sent-ids";

const DAY_MS = 24 * 3600_000;
/** Stored e-mails this old are looked at. */
export const REPLIED_WINDOW_MS = 90 * DAY_MS;
/** Outlook's Sent Items are read back as far (or to the oldest stored e-mail, if that is newer), at most this many. */
const OUTLOOK_PAGES = 10;
const OUTLOOK_PAGE_SIZE = 100;
const OUTLOOK_BUDGET_MS = 8_000;
/** Below PostgREST's 1000-row cap, so a short page really is the end. */
const PAGE = 500;
const MAX_ROWS = 2000;

const str = (v: unknown) => (typeof v === "string" ? v : "");
const id = (v: unknown) => (typeof v === "string" && v ? v : null);
type Row = Record<string, unknown>;
type OutlookMail = SentMail & { messageId: string; ref: string | null };
type Answer = PromiseLike<{ data: unknown; error: { code?: string } | null }>;

/** Every row of one read, a page at a time, up to MAX_ROWS. Throws when a page can't be read. */
async function readRows(page: (from: number, to: number) => Answer): Promise<Row[]> {
  const out: Row[] = [];
  while (out.length < MAX_ROWS) {
    const { data, error } = await page(out.length, out.length + PAGE - 1);
    if (error || !Array.isArray(data)) throw new Error(`replied read failed (${error?.code ?? "no data"})`);
    out.push(...(data as Row[]));
    if (data.length < PAGE) break;
  }
  return out;
}

/** Throws when the database can't be read; a mailbox that can't be read only gives checkedFrom null. */
export async function loadReplied(deps: { db: SupabaseClient; org: string; accessToken: () => Promise<string | null>; fetchImpl?: typeof fetch; now?: () => number }): Promise<RepliedState> {
  const now = (deps.now ?? Date.now)();
  const since = new Date(now - REPLIED_WINDOW_MS).toISOString();
  const [mails, history] = await Promise.all([
    readRows((a, b) => deps.db.from("inbound_emails").select("id, received_at, created_at, from_address, subject, conversation_id, rfq_id, linked_quote_id")
      .eq("organization_id", deps.org).gte("received_at", since).order("received_at", { ascending: false }).order("id").range(a, b)),
    // Only what really went out. An e-mail that came back undelivered answered nobody.
    readRows((a, b) => deps.db.from("email_history").select("id, to_email, subject, sent_at, conversation_id, sent_message_id, related_to_type, related_to_id, delivery_status")
      .eq("organization_id", deps.org).in("status", ["sent_via_system", "sent_manually"]).gte("sent_at", since).order("sent_at", { ascending: false }).order("id").range(a, b)),
  ]);
  if (!mails.length) return { replied: {}, checkedFrom: since };

  // The quotes made from these e-mails' RFQs: sending one answers the request.
  const rfqIds = [...new Set(mails.map((m) => id(m.rfq_id)).filter((r): r is string => r !== null))];
  const quotesByRfq = new Map<string, string[]>();
  for (let i = 0; i < rfqIds.length; i += 100) {
    const rows = await readRows((a, b) => deps.db.from("quotes").select("id, rfq_id").eq("organization_id", deps.org).in("rfq_id", rfqIds.slice(i, i + 100)).order("id").range(a, b));
    for (const q of rows) quotesByRfq.set(str(q.rfq_id), [...(quotesByRfq.get(str(q.rfq_id)) ?? []), str(q.id)]);
  }
  const received: Received[] = mails.map((m) => ({
    id: str(m.id), receivedAt: str(m.received_at), storedAt: id(m.created_at), from: str(m.from_address), subject: str(m.subject), conversationId: id(m.conversation_id), rfqId: id(m.rfq_id),
    quoteIds: [...(id(m.linked_quote_id) ? [str(m.linked_quote_id)] : []), ...(quotesByRfq.get(str(m.rfq_id)) ?? [])],
  }));
  // An order acknowledgement answers the customer PO the order's quote belongs to.
  const orderIds = [...new Set(history.filter((h) => h.related_to_type === "sales_order").map((h) => id(h.related_to_id)).filter((o): o is string => o !== null))];
  const quoteByOrder = new Map<string, string | null>();
  for (let i = 0; i < orderIds.length; i += 100) {
    const rows = await readRows((a, b) => deps.db.from("sales_orders").select("id, quote_id").eq("organization_id", deps.org).in("id", orderIds.slice(i, i + 100)).order("id").range(a, b));
    for (const o of rows) quoteByOrder.set(str(o.id), id(o.quote_id));
  }
  const fromTolra: SentMail[] = history.filter((h) => h.delivery_status !== "not_delivered").map((h) => ({
    sentAt: str(h.sent_at), to: addressesIn(str(h.to_email)), subject: str(h.subject), conversationId: id(h.conversation_id),
    rfqId: h.related_to_type === "rfq" ? id(h.related_to_id) : null, via: "tolra",
    quoteId: h.related_to_type === "quote" ? id(h.related_to_id) : h.related_to_type === "sales_order" ? (quoteByOrder.get(str(h.related_to_id)) ?? null) : null,
  }));

  const oldest = Math.min(...received.map((m) => Date.parse(m.receivedAt)).filter(Number.isFinite));
  const outlook = await sentFromOutlook(deps, new Date(Math.max(oldest, now - REPLIED_WINDOW_MS)).toISOString());
  // Tolra's own e-mails are in Sent Items too. Tolra's record decides those (it knows which came back undelivered), so their copies are left out.
  const ours = new Set(history.flatMap((h) => [str(h.id), str(h.sent_message_id)]).filter(Boolean));
  const typed = outlook.sent.filter((s) => !ours.has(s.messageId) && !(s.ref && ours.has(s.ref)));
  const replied = findReplies(received, [...fromTolra, ...typed]);
  return { replied, checkedFrom: outlook.checkedFrom };
}

async function sentFromOutlook(deps: { accessToken: () => Promise<string | null>; fetchImpl?: typeof fetch }, since: string): Promise<{ sent: OutlookMail[]; checkedFrom: string | null }> {
  try {
    const token = await deps.accessToken();
    if (!token) return { sent: [], checkedFrom: null };
    let cutShort = false;
    const copies = await listSentSince(token, since, deps.fetchImpl, AbortSignal.timeout(OUTLOOK_BUDGET_MS), { maxPages: OUTLOOK_PAGES, pageSize: OUTLOOK_PAGE_SIZE, onCutShort: () => { cutShort = true; } });
    const sent = copies.map((c): OutlookMail => ({ messageId: c.id, ref: c.ref, sentAt: c.sentAt, to: c.to, subject: c.subject, conversationId: c.conversationId, rfqId: null, quoteId: null, via: "outlook" }));
    // Newest first: when it stopped early, only what is newer than the last one read was really checked.
    return { sent, checkedFrom: cutShort ? (copies.at(-1)?.sentAt ?? null) : since };
  } catch (err) {
    console.error("[mail/replied] sent items not read", err instanceof Error ? err.name : "error");
    return { sent: [], checkedFrom: null };
  }
}
