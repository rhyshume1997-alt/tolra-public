import "server-only";

// Sent-mail ids (plan "email to invoice", Track A, PR 2; module 6). Graph's sendMail answers 202 with no ids, so a reply, a PO or a bounce
// can't be tied back to the quote or invoice it answers. Two halves, both only while the company's switch inbox-flow:on is on:
//   1. On send (lib/email/send-company-email.ts, Microsoft 365 only): the e-mail carries one custom header, X-Tolra-Ref = its email_history
//      id (Graph allows custom x- headers on sendMail; Mail.Send only). Nothing else about the e-mail changes.
//   2. On the inbox check (lib/integrations/microsoft/inbox.ts, before new mail is stored): the company's recently sent e-mails that have
//      no ids yet are found in its Sent Items (Mail.Read only; GET) by that header, or else by one unique match of subject, recipient and
//      time, and their internetMessageId / conversationId / message id are stored through p184's record_sent_ids (service role; that
//      company's row only; never overwrites).
//   Review #776 hardening: (1) the subject / recipient / time fallback is used only for e-mails sent since the company's current Microsoft 365
//   connection was made (connected_at): while connected, every company e-mail goes through Microsoft (selectProvider never switches by
//   itself), so an older Resend row can't pair with a manual Outlook copy; a connection that can't be read means header matches only.
//   (2) Newest first: the newest pending e-mails and the newest Sent Items are read first, so an old row that never matches (its Sent Items
//   copy moved or deleted) can't keep newer ones from being reached. (3) The whole catch-up has a 10 s budget (CATCH_UP_BUDGET_MS) so a
//   slow Graph can't use up the inbox check's route: past it, what was read so far is matched and the rest waits for the next check.
//   Follow-up to #776: a fallback copy must fit exactly one pending e-mail (and that e-mail exactly one copy), and a copy already stored on
//   another e-mail by an earlier check is never offered again (alreadyStored); if that can't be read, header matches only.
// Inputs: the service client, one company, its delegated token. Outputs: counts only. Never throws and never fails the inbox check.
// Must not change: GET only on the mailbox (no new Microsoft permission, nothing in the mailbox changes); one company per call; a sent
// e-mail's ids are only ever filled, never changed; nothing is sent from here.
import type { SupabaseClient } from "@supabase/supabase-js";

import { GRAPH_BASE } from "@/lib/integrations/microsoft/client";
import { missingDbObject } from "@/lib/db-missing";

export const TRACKING_HEADER = "X-Tolra-Ref";
export const SENT_SELECT = "id,internetMessageId,conversationId,subject,sentDateTime,toRecipients,internetMessageHeaders";
/** Sent e-mails older than this are not looked for (two days: a missed check or two still catches up). */
export const SENT_LOOKBACK_MS = 2 * 24 * 3600_000;
export const MAX_PENDING = 50;
const MAX_PAGES = 4;
const TIMEOUT_MS = 15_000;
/** The whole catch-up (token, Sent Items pages) has this long; the inbound poll comes after it. */
export const CATCH_UP_BUDGET_MS = 10_000;
/** The subject / recipient / time fallback: the sent copy must be within this of the time Tolra recorded. */
const TIME_WINDOW_MS = 5 * 60_000;

/** The custom header for one sent e-mail (Graph sendMail's internetMessageHeaders). */
export function trackingHeaders(historyId: string): Array<{ name: string; value: string }> {
  return [{ name: TRACKING_HEADER, value: historyId }];
}

export type PendingSent = { id: string; subject: string; to: string; sentAt: string };
export type SentCopy = { id: string; internetMessageId: string | null; conversationId: string | null; subject: string; to: string[]; sentAt: string; ref: string | null };
export type SentIds = { internetMessageId: string | null; conversationId: string | null; sentMessageId: string };

type GraphSent = {
  id?: unknown; internetMessageId?: unknown; conversationId?: unknown; subject?: unknown; sentDateTime?: unknown;
  toRecipients?: Array<{ emailAddress?: { address?: unknown } }>; internetMessageHeaders?: Array<{ name?: unknown; value?: unknown }>;
};

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** One Sent Items message, whitelisted: only our own header is kept from its headers. */
export function toSentCopy(m: GraphSent): SentCopy | null {
  const id = str(m.id);
  const sentAt = str(m.sentDateTime);
  if (!id || !sentAt) return null;
  const header = Array.isArray(m.internetMessageHeaders)
    ? m.internetMessageHeaders.find((h) => typeof h?.name === "string" && h.name.toLowerCase() === TRACKING_HEADER.toLowerCase())
    : undefined;
  return {
    id, sentAt, internetMessageId: str(m.internetMessageId)?.slice(0, 998) ?? null, conversationId: str(m.conversationId)?.slice(0, 512) ?? null,
    subject: str(m.subject) ?? "", ref: str(header?.value)?.slice(0, 64) ?? null,
    to: (Array.isArray(m.toRecipients) ? m.toRecipients : []).map((r) => str(r?.emailAddress?.address)?.toLowerCase()).filter((a): a is string => Boolean(a)),
  };
}

const firstAddress = (to: string) => to.split(/[;,\s]+/).map((a) => a.trim().toLowerCase()).find((a) => a.includes("@")) ?? "";

/**
 * Which Sent Items copy is which pending e-mail. By our header first (exact); else, only for an e-mail sent at or after `fallbackFrom` (the
 * current Microsoft 365 connection's start; null: never), one copy, not already used, with the same subject, the same first recipient and
 * a sent time within five minutes. A fallback copy is accepted only when it fits exactly ONE pending e-mail and that e-mail fits exactly
 * ONE copy (never a guess: two like e-mails sent minutes apart, or a manual Outlook copy beside a Tolra one, match nothing). `taken` are
 * Sent Items ids already stored on another e-mail (an earlier check): never offered again.
 */
export function matchSentIds(pending: readonly PendingSent[], copies: readonly SentCopy[], fallbackFrom: number | null, taken: ReadonlySet<string> = new Set()): Map<string, SentIds> {
  const out = new Map<string, SentIds>();
  const used = new Set<string>(taken);
  const ids = (c: SentCopy): SentIds => ({ internetMessageId: c.internetMessageId, conversationId: c.conversationId, sentMessageId: c.id });
  for (const p of pending) {
    const tagged = copies.find((c) => c.ref === p.id);
    if (tagged) { out.set(p.id, ids(tagged)); used.add(tagged.id); }
  }
  const fits = (p: PendingSent, c: SentCopy) => {
    const to = firstAddress(p.to);
    const at = Date.parse(p.sentAt);
    return !used.has(c.id) && !c.ref && c.subject.trim() === p.subject.trim() && Boolean(to) && c.to.includes(to)
      && Number.isFinite(at) && Math.abs(Date.parse(c.sentAt) - at) <= TIME_WINDOW_MS;
  };
  const open = pending.filter((p) => {
    const at = Date.parse(p.sentAt);
    return !out.has(p.id) && fallbackFrom !== null && Number.isFinite(fallbackFrom) && at >= fallbackFrom; // else maybe not sent through Microsoft
  });
  for (const p of open) {
    const candidates = copies.filter((c) => fits(p, c));
    if (candidates.length !== 1) continue;
    if (open.filter((q) => fits(q, candidates[0])).length !== 1) continue; // the copy fits another pending e-mail too
    out.set(p.id, ids(candidates[0]));
  }
  return out;
}

/**
 * The connected mailbox's Sent Items since `since`, NEWEST first, at most four pages. GET only. Each page has its own timeout and all of
 * them share `budget`: once the budget is spent, the pages read so far are returned. Any other failure throws (the caller catches).
 * `limits` (the Inbox's Replied mark, replied.ts): another number of pages or page size, and a call when older e-mails were left unread.
 */
export async function listSentSince(accessToken: string, since: string, fetchImpl: typeof fetch = fetch, budget?: AbortSignal,
                                    limits: { maxPages?: number; pageSize?: number; onCutShort?: () => void } = {}): Promise<SentCopy[]> {
  const query = `$filter=${encodeURIComponent(`sentDateTime ge ${new Date(since).toISOString()}`)}&$orderby=${encodeURIComponent("sentDateTime desc")}&$select=${SENT_SELECT}&$top=${limits.pageSize ?? 50}`;
  let url: string | null = `${GRAPH_BASE}/me/mailFolders/sentitems/messages?${query}`;
  const out: SentCopy[] = [];
  for (let page = 0; url && page < (limits.maxPages ?? MAX_PAGES); page += 1) {
    if (budget?.aborted) break;
    const signal = budget ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), budget]) : AbortSignal.timeout(TIMEOUT_MS);
    let json: { value?: GraphSent[]; "@odata.nextLink"?: unknown } | null;
    try {
      const res: Response = await fetchImpl(url, {
        method: "GET",
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json", Prefer: 'IdType="ImmutableId"' },
        signal,
      });
      if (!res.ok) throw new Error(`sent items ${res.status}`);
      json = (await res.json().catch(() => null)) as typeof json;
    } catch (e) {
      if (budget?.aborted) break; // out of time: keep what was read
      throw e;
    }
    for (const m of json?.value ?? []) {
      const copy = toSentCopy(m);
      if (copy) out.push(copy);
    }
    const next = json?.["@odata.nextLink"];
    url = typeof next === "string" && next.startsWith(`${GRAPH_BASE}/`) ? next : null;
    // A page that broke off, or a next page that isn't Microsoft's (never followed), is not the end of the list either.
    if (!url && (!json || next)) limits.onCutShort?.();
  }
  if (url) limits.onCutShort?.();
  return out;
}

/** Which of these Sent Items ids this company's e-mails already hold (sent_message_id), or null when that can't be read. */
async function alreadyStored(service: SupabaseClient, org: string, ids: readonly string[]): Promise<Set<string> | null> {
  const taken = new Set<string>();
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await service.from("email_history").select("sent_message_id").eq("organization_id", org).in("sent_message_id", ids.slice(i, i + 100));
      if (error || !Array.isArray(data)) return null;
      for (const r of data as Array<{ sent_message_id?: unknown }>) if (typeof r.sent_message_id === "string") taken.add(r.sent_message_id);
    }
    return taken;
  } catch {
    return null;
  }
}

/** When the company's current Microsoft 365 connection was made, or null (not connected, or it can't be read: header matches only). */
async function connectedSince(service: SupabaseClient, org: string): Promise<number | null> {
  try {
    const { data, error } = await service.from("integration_connections").select("status, connected_at").eq("organization_id", org).eq("provider", "microsoft").maybeSingle();
    const row = data as { status?: unknown; connected_at?: unknown } | null;
    if (error || !row || row.status !== "connected" || typeof row.connected_at !== "string") return null;
    const at = Date.parse(row.connected_at);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/** `work`, or null once `budget` is spent (the work is left to finish or fail on its own; its answer is ignored). */
function withinBudget<T>(work: Promise<T>, budget: AbortSignal): Promise<T | null> {
  if (budget.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve, reject) => {
    const stop = () => resolve(null);
    budget.addEventListener("abort", stop, { once: true });
    work.then((v) => { budget.removeEventListener("abort", stop); resolve(v); }, (e) => { budget.removeEventListener("abort", stop); reject(e); });
  });
}

export type SentIdsOutcome = { status: "recorded" | "nothing_pending" | "not_applied" | "no_token" | "failed"; pending: number; recorded: number };

/**
 * For ONE company (the caller has checked its switch is on): find its recently sent e-mails with no ids, look them up in its Sent Items and
 * store what is found. Never throws.
 */
export async function catchUpSentIds(deps: { service: SupabaseClient; org: string; accessToken: () => Promise<string | null>; fetchImpl?: typeof fetch; now?: () => number; budget?: AbortSignal }): Promise<SentIdsOutcome> {
  const now = deps.now ?? Date.now;
  const budget = deps.budget ?? AbortSignal.timeout(CATCH_UP_BUDGET_MS);
  const none = (status: SentIdsOutcome["status"], pending = 0): SentIdsOutcome => ({ status, pending, recorded: 0 });
  let pending: PendingSent[];
  try {
    const { data, error } = await deps.service.from("email_history").select("id, subject, to_email, sent_at")
      .eq("organization_id", deps.org).eq("status", "sent_via_system").is("internet_message_id", null)
      .gte("sent_at", new Date(now() - SENT_LOOKBACK_MS).toISOString()).order("sent_at", { ascending: false }).limit(MAX_PENDING);
    if (error) return none(missingDbObject(error) ? "not_applied" : "failed");
    pending = ((data ?? []) as Array<Record<string, unknown>>)
      .map((r) => ({ id: str(r.id) ?? "", subject: typeof r.subject === "string" ? r.subject : "", to: typeof r.to_email === "string" ? r.to_email : "", sentAt: str(r.sent_at) ?? "" }))
      .filter((p) => p.id && p.sentAt);
  } catch {
    return none("failed");
  }
  if (!pending.length) return none("nothing_pending");
  try {
    const token = await withinBudget(deps.accessToken(), budget);
    if (budget.aborted) return none("failed", pending.length);
    if (!token) return none("no_token", pending.length);
    const oldest = Math.min(...pending.map((p) => Date.parse(p.sentAt)).filter(Number.isFinite));
    const since = new Date(oldest - TIME_WINDOW_MS).toISOString();
    const [copies, connected] = await Promise.all([listSentSince(token, since, deps.fetchImpl, budget), connectedSince(deps.service, deps.org)]);
    // Copies already stored on another e-mail (an earlier check) are never offered again; if that can't be read, header matches only.
    const taken = await alreadyStored(deps.service, deps.org, copies.filter((c) => !c.ref).map((c) => c.id));
    const found = matchSentIds(pending, copies, taken ? connected : null, taken ?? new Set());
    let recorded = 0;
    for (const [history, ids] of found) {
      const { data, error } = await deps.service.rpc("record_sent_ids", {
        p_org: deps.org, p_history: history, p_internet_message_id: ids.internetMessageId, p_conversation_id: ids.conversationId, p_sent_message_id: ids.sentMessageId,
      });
      if (error) return { status: missingDbObject(error) ? "not_applied" : "failed", pending: pending.length, recorded };
      if (data === true) recorded += 1;
    }
    return { status: "recorded", pending: pending.length, recorded };
  } catch {
    return none("failed", pending.length);
  }
}
