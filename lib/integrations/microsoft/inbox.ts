import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAll } from "@/lib/fetch-all";
import { missingDbObject } from "@/lib/integrations/app-credentials";
import { GRAPH_BASE, type MicrosoftReady, microsoftTokenSource } from "@/lib/integrations/microsoft/client";
import { type MailSyncCode, mailSyncReason } from "@/lib/integrations/overview";
import { DbError } from "@/lib/integrations/server";
import { inboxFlowOnFor } from "@/lib/integrations/microsoft/inbox-flow-switch";
import { catchUpSentIds } from "@/lib/integrations/microsoft/sent-ids";
import { type InboxKind, NEVER_RFQ_KINDS, THREAD_SELECT, type ThreadFields, type Triage, type TriageContext, readThreadFields, triageMessage } from "@/lib/integrations/microsoft/inbox-triage";
import { type GraphMessage, INBOX_SELECT, type InboxMessage as GraphInboxMessage, isGraphLink, toInboxMessage } from "@/lib/m365/graph";
import { type PoCaptureSummary, type StoredMessage, suggestPoLinks } from "@/lib/po-capture-load";
import { attachmentNamesFor } from "@/lib/integrations/microsoft/attachment-names";

// Reading the company's own inbox with its delegated Microsoft 365 sign-in (C1, migration 127). No tenant id, mailbox setting or Exchange
// step: the connected user's own mailbox through /me, with delegated Mail.Read. Read only: GET requests only (reading does not mark a
// message read; nothing is moved, flagged or deleted; Mail.ReadWrite is never asked for).
//
// ISOLATION: one company at a time. Its token comes from its own connection (decrypted only under its own context), every message read
// with it is recorded for that company only, and its cursor and status are saved for that company only. A failure is stored as a fixed
// code (overview.ts turns it into plain words): never Microsoft's text, a token or a message.
// IDEMPOTENT: 031's UNIQUE (organization_id, graph_message_id) through 127's mailbox_record_inbound (the browser check, the Check inbox
// button and the server's pass alike): the same page read twice stores nothing new.
// THROTTLED: one real check per company per MIN_CHECK_INTERVAL_S (127's mailbox_sync_claim), whoever asks.
// PO CAPTURE (125): after a check, the messages it stored for the first time go through the same suggest-only PO matching as the legacy
// check (lib/po-capture-load), for that company only (every read filtered to it; 127's mailbox_suggest_email_link, which cannot link).
// It never fails the check and nothing is linked until a person clicks Link.
// SENT IDS (PR 2): with the switch on, each check first stores the ids of what Tolra sent lately (sent-ids.ts; GET on Sent Items only).
// ATTACHMENT NAMES (addendum b): with the inbox flow switched on, the PO step also reads the stored messages' attachment FILE NAMES
// (attachment-names.ts: names only, GET only, never the files) so a PO sent as "PO-4471.pdf" with an empty e-mail is still suggested.
// INBOX FLOW (plan "email to invoice", PR 1; company switch inbox-flow:on, off by default): with the switch ON, the check also reads each
// message's thread fields (conversationId and a few headers: Mail.Read only) and triages it (inbox-triage.ts). With proposal p184 applied
// the message is stored through mailbox_record_inbound_v2 (an RFQ only for a new customer request; replies linked to their thread;
// bounces mark the sent e-mail not delivered; unsure mail goes to sort). Without p184 every message is stored exactly as before (127).
// BUSINESS INBOX (p200): after a message is newly stored with the flow on, the company's inbox rules run on it (apply_inbox_rules_server: hide or set
// the label, with the database's own limits). Tolerant: without p200 or on any failure nothing happens; it never touches the mailbox.
// EVERY message read is kept (owner, 7 Dec 2026: "it should still read all emails"): bounces, auto-replies, system and vendor mail too,
// filed under their label for the Inbox page; NEVER_RFQ_KINDS only stops them becoming RFQs (p184). Nothing is skipped on purpose:
// a message is either stored, already stored (a duplicate), or the check stops and reads it again next time. With the switch OFF
// nothing here changes. With it on (review #773 M-D), a message is cleaned before storing (no NUL or control characters, capped
// lengths); if the database still refuses that one message, a short copy is stored for a person to sort ("Couldn't read this e-mail
// fully"); if that is refused too, the check stops as before, so the cursor never moves past an e-mail that was not stored.

const TIMEOUT_MS = 15_000;
export const MAX_PAGES = 20;
const PAGE_SIZE = 50;
/** With no cursor yet, the first check looks back this far (24 hours), as the legacy check does. */
export const FIRST_LOOKBACK_MS = 24 * 3600_000;
const IMMUTABLE_IDS = 'IdType="ImmutableId"';

/** An inbox message, with its thread fields when the company's inbox flow is on. */
export type InboxMessage = GraphInboxMessage & { thread?: ThreadFields };

/** A failed inbox read: code is what is stored and shown; refused = Microsoft answered 4xx (not 401, 403, 429): a paging link it dropped. */
export class MailReadError extends Error {
  constructor(readonly code: MailSyncCode, readonly refused = false) {
    super(`Microsoft 365 inbox read failed (${code})`);
    this.name = "MailReadError";
  }
}

/**
 * The connected user's inbox, messages received at or after `since`, oldest first, following Microsoft's paging links (only ones that
 * point at Graph itself) for at most `maxPages` pages; more = true then, with the link to carry on from. GET only.
 */
export async function listMyInbox(accessToken: string, opts: { since: string; resumeLink?: string | null; pageSize?: number; maxPages?: number; threaded?: boolean },
                                  fetchImpl: typeof fetch = fetch): Promise<{ messages: InboxMessage[]; more: boolean; nextLink: string | null }> {
  const since = new Date(opts.since);
  if (Number.isNaN(since.getTime())) throw new MailReadError("unavailable");
  if (opts.resumeLink && !isGraphLink(opts.resumeLink)) throw new MailReadError("unavailable", true);
  const top = Math.min(Math.max(Math.trunc(opts.pageSize ?? PAGE_SIZE) || PAGE_SIZE, 1), 100);
  const query = `$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}&$orderby=${encodeURIComponent("receivedDateTime asc")}&$select=${opts.threaded ? `${INBOX_SELECT},${THREAD_SELECT}` : INBOX_SELECT}&$top=${top}`;
  let url: string | null = opts.resumeLink || `${GRAPH_BASE}/me/mailFolders/inbox/messages?${query}`;
  const maxPages = opts.maxPages ?? MAX_PAGES;
  const messages: InboxMessage[] = [];
  let pages = 0;
  while (url) {
    if (pages >= maxPages) return { messages, more: true, nextLink: url };
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json", Prefer: `${IMMUTABLE_IDS}, outlook.body-content-type="text"` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new MailReadError("unavailable");
    }
    if (!res.ok) {
      // Only the status decides; Microsoft's body (which can echo identifiers) is never read into a message.
      if (res.status === 401) throw new MailReadError("signin");
      if (res.status === 403) throw new MailReadError("consent");
      if (res.status === 429) throw new MailReadError("busy");
      throw new MailReadError("unavailable", res.status >= 400 && res.status < 500 && res.status !== 408);
    }
    const json = (await res.json().catch(() => null)) as { value?: GraphMessage[]; "@odata.nextLink"?: unknown } | null;
    pages += 1;
    for (const m of json?.value ?? []) {
      if (!m || typeof m.id !== "string" || typeof m.receivedDateTime !== "string") continue;
      messages.push(opts.threaded ? { ...toInboxMessage(m), thread: readThreadFields(m as GraphMessage & { conversationId?: unknown; internetMessageHeaders?: unknown }) } : toInboxMessage(m));
    }
    const next = json?.["@odata.nextLink"];
    if (next === undefined || next === null || next === "") url = null;
    else if (isGraphLink(next)) url = next;
    else throw new MailReadError("unavailable");
  }
  return { messages, more: false, nextLink: null };
}

/**
 * A saved paging link carries the fields it was made with. A link saved with the switch in the other position (review #773 N4) is not
 * resumed: the check starts again from the checkpoint, so every message after the switch is read with the fields the switch needs.
 */
export function resumeMatchesMode(link: string, threaded: boolean): boolean {
  let decoded = link;
  try {
    decoded = decodeURIComponent(link);
  } catch {
    return false;
  }
  return /internetMessageHeaders/i.test(decoded) === threaded;
}

/** inserted false means already stored (a duplicate). There is no "skipped": every message read is kept. kind: what triage decided. */
export type Recorded = {
  inserted: boolean; inboundEmailId: string | null; kind?: InboxKind;
  /** Only a short copy could be stored (review #773 M-D): it is "unsure", in To sort, with a note to open it in Outlook. */
  partial?: boolean;
};
export type PollDeps = {
  /** Where this company's check is up to (127's mailbox_sync_due). */
  cursor: { checkpoint: string | null; nextLink: string | null };
  /** THIS company's access token (renewed when due); null when it must connect again (the connection is then needs_reconnect). */
  accessToken(opts?: { force?: boolean }): Promise<string | null>;
  /** Store one message for THIS company (idempotent). */
  record(message: InboxMessage): Promise<Recorded>;
  /** Save THIS company's outcome (127's mailbox_sync_result). */
  saveResult(result: { error: MailSyncCode | null; nextLink: string | null; checkpoint: string | null }): Promise<void>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  pageSize?: number;
  maxPages?: number;
  /** Read the thread fields too (the company's inbox flow is on). */
  threaded?: boolean;
};
export type PollOutcome = {
  read: number; inserted: number; duplicates: number; more: boolean; error: MailSyncCode | null;
  /** The messages stored for the first time (for later steps such as PO capture). */
  stored: Array<{ inboundEmailId: string; message: InboxMessage; kind?: InboxKind }>;
  /** How many of them were stored only as a short copy (Recorded.partial). */
  partial?: number;
};

/** One company's inbox check, start to finish. Never throws: a failure is saved (as a code) and returned. */
export async function pollMailbox(deps: PollDeps): Promise<PollOutcome> {
  const now = deps.now ?? Date.now;
  const out: PollOutcome = { read: 0, inserted: 0, duplicates: 0, more: false, error: null, stored: [] };
  const fail = async (code: MailSyncCode) => {
    out.error = code;
    await save({ error: code, nextLink: null, checkpoint: null });
    return out;
  };
  const save = async (r: { error: MailSyncCode | null; nextLink: string | null; checkpoint: string | null }) => {
    try {
      await deps.saveResult(r);
    } catch (err) {
      console.error("[mail/delegated] status not saved", err instanceof DbError ? err.code : err instanceof Error ? err.name : "error");
    }
  };

  const since = deps.cursor.checkpoint ?? new Date(now() - FIRST_LOOKBACK_MS).toISOString();
  const resume = deps.cursor.nextLink && isGraphLink(deps.cursor.nextLink) && resumeMatchesMode(deps.cursor.nextLink, deps.threaded === true) ? deps.cursor.nextLink : null;
  const read = async (force: boolean, link: string | null) => {
    let token: string | null;
    try {
      token = await deps.accessToken(force ? { force: true } : undefined);
    } catch {
      throw new MailReadError("unavailable");
    }
    if (!token) throw new MailReadError("reconnect");
    return listMyInbox(token, { since, resumeLink: link, pageSize: deps.pageSize, maxPages: deps.maxPages, threaded: deps.threaded }, deps.fetchImpl);
  };

  let page: Awaited<ReturnType<typeof listMyInbox>>;
  try {
    try {
      page = await read(false, resume);
    } catch (err) {
      if (!(err instanceof MailReadError)) throw err;
      if (err.code === "signin") page = await read(true, resume); // a token Graph refused: renew it once
      else if (resume && err.refused) page = await read(false, null); // a paging link Microsoft dropped: start again from the checkpoint
      else throw err;
    }
  } catch (err) {
    return fail(err instanceof MailReadError ? err.code : "unavailable");
  }

  out.read = page.messages.length;
  out.more = page.more;
  for (const m of page.messages) {
    let r: Recorded;
    try {
      r = await deps.record(m);
    } catch (err) {
      console.error("[mail/delegated] store failed", err instanceof DbError ? err.code : err instanceof Error ? err.name : "error");
      // The cursor is not moved: the next check reads these again and 031's UNIQUE skips the ones already stored.
      return fail("store_failed");
    }
    if (r.inserted) {
      out.inserted += 1;
      if (r.partial) out.partial = (out.partial ?? 0) + 1;
      if (r.inboundEmailId) out.stored.push({ inboundEmailId: r.inboundEmailId, message: m, ...(r.kind ? { kind: r.kind } : {}) });
    } else out.duplicates += 1;
  }
  const newest = page.messages.length ? page.messages[page.messages.length - 1].receivedAt : null;
  await save({ error: null, nextLink: page.more ? page.nextLink : null, checkpoint: newest });
  return out;
}

const recordArgs = (m: InboxMessage) => ({
  p_graph_message_id: m.id, p_internet_message_id: m.internetMessageId, p_from_address: m.from, p_from_name: m.fromName, p_subject: m.subject,
  p_received_at: m.receivedAt, p_body_preview: m.bodyPreview, p_body_text: m.bodyText,
});

/** As the server, for this one company (its caller authorised for it): 127's mailbox_record_inbound. */
export function recordForCompany(service: SupabaseClient, org: string) {
  return async (m: InboxMessage): Promise<Recorded> => {
    const { data, error } = await service.rpc("mailbox_record_inbound", { p_org: org, ...recordArgs(m) });
    if (error) throw new DbError(error.message, error.code);
    const row = data as { inserted?: boolean; inbound_email_id?: string | null } | null;
    return { inserted: row?.inserted === true, inboundEmailId: row?.inbound_email_id ?? null };
  };
}

/** True when the database answered that v2 is absent (p184 not applied) or the company's switch is off in SQL: fall back to 127. */
function v2Unavailable(error: { code?: string | null; message?: string | null; hint?: string | null }) {
  return missingDbObject(error) || (error.code === "42501" && error.hint === "switch_off");
}

/**
 * As the server, for this one company, with the inbox flow ON: triage each message, then store it through p184's mailbox_record_inbound_v2.
 * Without p184 (or with the switch off in SQL) it falls back to 127 for the rest of this check and stores EVERY message exactly as before
 * (nothing is dropped; stopping machine mail becoming RFQs needs p184).
 */
export function recordTriagedForCompany(service: SupabaseClient, org: string, ctx: TriageContext) {
  const legacy = recordForCompany(service, org);
  let v2 = true;
  const storeV2 = async (m: InboxMessage, triage: Triage) => {
    const trimmed = (m.subject ?? "").trim();
    return service.rpc("mailbox_record_inbound_v2", {
      p_org: org, ...recordArgs(m), p_kind: triage.kind, p_conversation_id: m.thread?.conversationId ?? null, p_in_reply_to: m.thread?.inReplyTo ?? null,
      p_reference_ids: m.thread?.references.length ? m.thread.references : null, p_has_attachments: m.hasAttachments,
      // the subject fallback only for a subject that had a reply / bounce / auto-reply prefix taken off
      p_thread_subject: triage.threadSubject && triage.threadSubject !== trimmed ? triage.threadSubject : null,
      p_bounce_reason: triage.bounceReason,
      // what the bounce report names (review #772 M1 / M5): the failed address, the failed e-mail's ids and its permanent or delay status
      p_failed_recipient: triage.failedRecipient, p_original_message_id: triage.originalMessageId, p_tolra_ref: triage.tolraRef,
      p_bounce_status: triage.bounceStatus,
    });
  };
  // p200 (Business inbox): a newly stored message goes through the company's rules (hide / set label). Tolerant: without p200, or on any
  // failure, nothing happens and the check goes on. It only changes Tolra's own record; it never touches the mailbox.
  let rules = true;
  const applyRules = async (r: Recorded) => {
    if (!rules || !r.inserted || !r.inboundEmailId) return;
    try {
      const { error } = await service.rpc("apply_inbox_rules_server", { p_org: org, p_email: r.inboundEmailId });
      if (error && missingDbObject(error)) rules = false;
    } catch {
      // never fails the check
    }
  };
  const recorded = (data: unknown, kind: InboxKind): Recorded => {
    const row = data as { inserted?: boolean; inbound_email_id?: string | null } | null;
    return { inserted: row?.inserted === true, inboundEmailId: row?.inbound_email_id ?? null, kind };
  };
  return async (raw: InboxMessage): Promise<Recorded> => {
    // Cleaned first (review #773 M-D): a NUL or a stray control character must not stop the inbox. Triage reads the same clean text.
    const m = storableMessage(raw);
    const triage = triageMessage({ subject: m.subject, from: m.from, fromName: m.fromName, bodyText: m.bodyText, hasAttachments: m.hasAttachments, thread: m.thread }, ctx);
    if (v2) {
      const { data, error } = await storeV2(m, triage);
      if (!error) {
        const done = recorded(data, triage.kind);
        await applyRules(done);
        return done;
      }
      if (messageOnlyFailure(error.code)) {
        // The database refused this one message: store a short copy, unsure and in To sort, for a person to open in Outlook. Never
        // skipped: if the short copy is refused too, the check stops and the cursor stays before this message.
        const copy = shortCopy(raw);
        const second = await storeV2(copy, SHORT_COPY_TRIAGE);
        if (second.error) throw new DbError(second.error.message, second.error.code);
        console.error("[mail/delegated] stored a short copy", raw.id, error.code);
        return { ...recorded(second.data, "unsure"), partial: true };
      }
      if (!v2Unavailable(error)) throw new DbError(error.message, error.code);
      v2 = false;
    }
    return { ...(await legacy(raw)), kind: triage.kind };
  };
}

/**
 * A database refusal of this ONE message's content (bad data, a constraint, a raised check: SQLSTATE class 22 or 23, or P0001), not of
 * the check as a whole. Used only to try a short copy (review #773 M-D); the message is never skipped.
 */
export function messageOnlyFailure(code: string | null | undefined): boolean {
  return /^(22|23)[0-9A-Z]{3}$/.test(code ?? "") || code === "P0001";
}

/** NUL (Postgres refuses it in text), the other control characters except tab and line breaks, and half surrogate pairs. */
// eslint-disable-next-line no-control-regex
const UNSTORABLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const MAX_STORED_BODY = 20_000;
const clean = (v: string | null, max: number): string | null => (v === null || v === undefined ? null : v.slice(0, max).replace(UNSTORABLE, ""));

/** The message as it is stored with the inbox flow on: cleaned and capped (review #773 M-D). The 127 path (switch off) is not changed. */
export function storableMessage(m: InboxMessage): InboxMessage {
  const thread = m.thread
    ? { ...m.thread, conversationId: clean(m.thread.conversationId, 500), inReplyTo: clean(m.thread.inReplyTo, 998),
        references: m.thread.references.map((r) => clean(r, 998) ?? "").filter(Boolean) }
    : undefined;
  return {
    ...m, internetMessageId: clean(m.internetMessageId, 998), subject: clean(m.subject, 998), from: clean(m.from, 320), fromName: clean(m.fromName, 300),
    bodyPreview: clean(m.bodyPreview, 1000), bodyText: clean(m.bodyText, MAX_STORED_BODY), ...(thread ? { thread } : {}),
  };
}

export const SHORT_COPY_NOTE = "Couldn't read this e-mail fully – open it in Outlook.";
/** A short copy is never threaded, linked or marked: unsure, so p184 files it in To sort for a person. */
const SHORT_COPY_TRIAGE: Triage = {
  kind: "unsure", reason: "could not be stored in full", threadSubject: null, bounceReason: null, bounceStatus: null, failedRecipient: null,
  originalMessageId: null, tolraRef: null,
};

/** The short copy stored when the full message is refused: sender, subject, date, ids, the note and the start of the body; no thread fields. */
export function shortCopy(m: InboxMessage): InboxMessage {
  const s = storableMessage(m);
  const start = (s.bodyText ?? "").slice(0, 2000).replace(UNSTORABLE, "");
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { thread: _thread, ...rest } = s;
  return {
    ...rest, subject: clean(s.subject, 200), fromName: clean(s.fromName, 100), bodyPreview: SHORT_COPY_NOTE,
    bodyText: start ? `${SHORT_COPY_NOTE}\n\n${start}` : SHORT_COPY_NOTE,
  };
}

/**
 * What triage knows about senders, read for that company only: its customer and supplier addresses, its own connected mailbox (the
 * Microsoft connection's address: mail from it is the company writing to itself) and its staff's addresses (never an RFQ by themselves).
 * Never throws: a failed read is an empty list.
 */
export async function loadTriageContext(service: SupabaseClient, org: string): Promise<TriageContext> {
  const emails = async (table: "customers" | "suppliers") => {
    try {
      // In pages: one answer holds 1,000 rows at most, and a customer beyond them would be taken for a stranger.
      const { rows } = await fetchAll((from, to) => service.from(table).select("id, email").eq("organization_id", org).not("email", "is", null).order("id").range(from, to));
      return (rows as Array<{ email?: string | null }>).flatMap((r) => (r.email ?? "").match(/[^\s<>;,"]+@[^\s<>;,"]+/g) ?? []).map((e) => e.trim().toLowerCase());
    } catch {
      return [];
    }
  };
  const addresses = async (read: () => PromiseLike<{ data: unknown; error: unknown }>, column: string) => {
    try {
      const { data, error } = await read();
      if (error || !Array.isArray(data)) return [];
      return (data as Array<Record<string, unknown>>).map((r) => (typeof r[column] === "string" ? (r[column] as string).trim().toLowerCase() : "")).filter((e) => e.includes("@"));
    } catch {
      return [];
    }
  };
  const [customerEmails, supplierEmails, ownAddresses, staffAddresses] = await Promise.all([
    emails("customers"), emails("suppliers"),
    addresses(() => service.from("integration_connections").select("tenant_name").eq("organization_id", org).eq("provider", "microsoft").limit(5), "tenant_name"),
    addresses(() => service.from("user_profiles").select("email").eq("organization_id", org).limit(1000), "email"),
  ]);
  return { customerEmails, supplierEmails, ownAddresses, staffAddresses };
}

/** How THIS company's messages are stored: triaged (inbox flow on) or exactly as before (off). */
async function storeFor(service: SupabaseClient, org: string): Promise<{ record: PollDeps["record"]; threaded: boolean }> {
  if (!(await inboxFlowOnFor(service, org))) return { record: recordForCompany(service, org), threaded: false };
  return { record: recordTriagedForCompany(service, org, await loadTriageContext(service, org)), threaded: true };
}

/** Save this one company's outcome. */
export function saveResultFor(service: SupabaseClient, org: string) {
  return async (r: { error: MailSyncCode | null; nextLink: string | null; checkpoint: string | null }) => {
    const { error } = await service.rpc("mailbox_sync_result", { p_org: org, p_error: r.error, p_next_link: r.nextLink, p_checkpoint: r.checkpoint });
    if (error) throw new DbError(error.message, error.code);
  };
}

/** One real inbox check per company per this long, whatever the number of open tabs, users or passes (127's mailbox_sync_claim). */
export const MIN_CHECK_INTERVAL_S = 90;

export type Claim =
  | { state: "claimed"; checkpoint: string | null; nextLink: string | null }
  | { state: "recent"; lastSyncAt: string | null; lastError: MailSyncCode | null }
  | { state: "not_readable" };

/**
 * Start one check of THIS company's inbox (127's mailbox_sync_claim): "claimed" with its cursor, "recent" when a check started within
 * minSeconds (two callers at once get one "claimed" between them: the row lock), "not_readable" when its mailbox can't be read now (or
 * 127 isn't applied). Any other database failure throws.
 */
export async function claimMailbox(service: SupabaseClient, org: string, minSeconds = MIN_CHECK_INTERVAL_S): Promise<Claim> {
  const { data, error } = await service.rpc("mailbox_sync_claim", { p_org: org, p_min_seconds: minSeconds });
  if (error) {
    if (missingDbObject(error)) return { state: "not_readable" };
    throw new DbError(error.message, error.code);
  }
  const row = (data ?? {}) as { state?: unknown; checkpoint?: unknown; next_link?: unknown; last_sync_at?: unknown; last_error?: unknown };
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  if (row.state === "claimed") return { state: "claimed", checkpoint: text(row.checkpoint), nextLink: text(row.next_link) };
  if (row.state === "recent") return { state: "recent", lastSyncAt: text(row.last_sync_at), lastError: text(row.last_error) as MailSyncCode | null };
  return { state: "not_readable" };
}

/** The PO step's input: the stored messages (machine mail left out), each with its attachment file names when read (addendum b). */
export function poCaptureInput(outcome: PollOutcome, attachmentNames?: ReadonlyMap<string, readonly string[]>): StoredMessage[] {
  return outcome.stored.filter((s) => !s.kind || !NEVER_RFQ_KINDS.includes(s.kind)).map((s) => {
    const names = attachmentNames?.get(s.inboundEmailId);
    return { inboundEmailId: s.inboundEmailId, email: { fromAddress: s.message.from, subject: s.message.subject, bodyText: s.message.bodyText, ...(s.kind ? { kind: s.kind } : {}), ...(names?.length ? { attachmentNames: names } : {}) } };
  });
}

/** 125's suggest-only PO matching on the messages one company's check stored for the first time, for that company only. Never throws. */
export function suggestForCompany(service: SupabaseClient, org: string, outcome: PollOutcome, attachmentNames?: ReadonlyMap<string, readonly string[]>): Promise<PoCaptureSummary> {
  return suggestPoLinks(service, poCaptureInput(outcome, attachmentNames), { org });
}

/** Attachment names for the PO step, only with the inbox flow on (store.threaded) and only for stored messages that have attachments. */
export async function namesForPoStep(threaded: boolean, outcome: PollOutcome, token: () => Promise<string | null>, fetchImpl?: typeof fetch): Promise<Map<string, string[]> | undefined> {
  const eligible = outcome.stored.filter((s) => s.message.hasAttachments && (!s.kind || !NEVER_RFQ_KINDS.includes(s.kind)));
  if (!threaded || !eligible.length) return undefined;
  let accessToken: string | null = null;
  try {
    accessToken = await token();
  } catch {
    return undefined;
  }
  return attachmentNamesFor(eligible, accessToken, fetchImpl);
}

/** What the browser is told about one company's inbox check (the browser check and the Check inbox button): nothing else. */
export type InboxCheckStatus = "checked" | "recent" | "needs_reconnect" | "failed" | "not_connected";
export type InboxCheckSummary = { checked_at: string | null; new: number; status: InboxCheckStatus; reason: string };

export const NOT_CONNECTED_REASON = "Tolra isn't reading this company's inbox. An admin can connect Microsoft 365 in Settings.";
const RECENT_REASON = "The inbox was checked a moment ago. Tolra checks it again in a few minutes.";
const needsReconnect = (code: MailSyncCode | null) => code === "reconnect" || code === "consent";

/** The summary for a check that failed with this code (a plain reason; never Microsoft's text). */
function failedSummary(code: MailSyncCode, at: string | null): InboxCheckSummary {
  return { checked_at: at, new: 0, status: needsReconnect(code) ? "needs_reconnect" : "failed", reason: `Couldn't check mail: ${mailSyncReason(code)}` };
}

/**
 * One company's inbox check for a signed-in office or admin user (the caller has already authorised them for THIS company): the same
 * delegated poll as the server's pass, throttled per company (claimMailbox), each message stored with 127's mailbox_record_inbound for
 * this company only (031's UNIQUE: a message read twice is stored once). Returns the browser's summary only.
 */
export async function checkCompanyInbox(deps: { service: SupabaseClient; ready: MicrosoftReady; org: string; fetchImpl?: typeof fetch; now?: () => number; minIntervalSeconds?: number }): Promise<InboxCheckSummary> {
  const now = deps.now ?? Date.now;
  const claim = await claimMailbox(deps.service, deps.org, deps.minIntervalSeconds ?? MIN_CHECK_INTERVAL_S);
  if (claim.state === "not_readable") return { checked_at: null, new: 0, status: "not_connected", reason: NOT_CONNECTED_REASON };
  if (claim.state === "recent") {
    if (claim.lastError) return failedSummary(claim.lastError, claim.lastSyncAt);
    return { checked_at: claim.lastSyncAt, new: 0, status: "recent", reason: RECENT_REASON };
  }
  const tokens = microsoftTokenSource(deps.service, deps.ready, deps.fetchImpl);
  const store = await storeFor(deps.service, deps.org);
  // Inbox flow on: first the ids of what Tolra sent lately (sent-ids.ts), so replies and bounces in this check find their thread.
  if (store.threaded) await catchUpSentIds({ service: deps.service, org: deps.org, accessToken: () => tokens(deps.org), fetchImpl: deps.fetchImpl, now });
  const outcome = await pollMailbox({
    cursor: { checkpoint: claim.checkpoint, nextLink: claim.nextLink },
    accessToken: (opts) => tokens(deps.org, opts),
    record: store.record,
    threaded: store.threaded,
    saveResult: saveResultFor(deps.service, deps.org),
    fetchImpl: deps.fetchImpl,
    now,
  });
  // Suggestions only, after the messages and the cursor are saved; the browser is told nothing more (the summary below only).
  const names = await namesForPoStep(store.threaded, outcome, () => tokens(deps.org), deps.fetchImpl);
  await suggestForCompany(deps.service, deps.org, outcome, names);
  const at = new Date(now()).toISOString();
  if (outcome.error) return failedSummary(outcome.error, at);
  const n = outcome.inserted;
  return { checked_at: at, new: n, status: "checked", reason: n ? `Inbox checked: ${n} new e-mail${n === 1 ? "" : "s"}.` : "Inbox checked: nothing new." };
}

/** poSuggested: PO suggestions saved (125, suggestions only); poFailed: companies whose PO step had a failure (their check still counts). */
export type MailboxPassSummary = {
  companies: number; checked: number; read: number; inserted: number; duplicates: number; failed: number; throttled: number;
  poSuggested: number; poFailed: number; skipped?: string;
  /** Sent e-mails whose ids were found and stored (inbox flow on, p184 applied). */
  sentIds?: number;
  /** Messages stored only as a short copy (review #773 M-D): in To sort, to be opened in Outlook. */
  partial?: number;
};

/**
 * The background pass: every connection whose inbox may be read now (127's mailbox_sync_due: connected, Mail.Read, the same mailbox),
 * one company at a time, each with only its own token, rows and cursor, each claimed first (claimMailbox: one check per company per
 * interval, so the pass and the browser checks never double up), then its new messages' PO suggestions (125, that company only). A
 * company that fails (or must reconnect) never stops the next.
 * Counts only in the result. Stops starting new companies after budgetMs.
 */
export async function runMailboxPollPass(deps: { service: SupabaseClient; ready: MicrosoftReady; fetchImpl?: typeof fetch; now?: () => number; budgetMs?: number; minIntervalSeconds?: number }): Promise<MailboxPassSummary> {
  const now = deps.now ?? Date.now;
  const started = now();
  const summary: MailboxPassSummary = { companies: 0, checked: 0, read: 0, inserted: 0, duplicates: 0, failed: 0, throttled: 0, poSuggested: 0, poFailed: 0 };
  const { data, error } = await deps.service.rpc("mailbox_sync_due", { p_org: null });
  if (error) {
    if (missingDbObject(error)) return { ...summary, skipped: "database update 127 is not applied" };
    throw new DbError(error.message, error.code);
  }
  const rows = (data ?? []) as Array<{ organization_id: string; checkpoint: string | null; next_link: string | null }>;
  summary.companies = rows.length;
  const tokens = microsoftTokenSource(deps.service, deps.ready, deps.fetchImpl);
  for (const row of rows) {
    if (deps.budgetMs !== undefined && now() - started > deps.budgetMs) break;
    const org = row.organization_id;
    // The same throttle as the browser check: a company checked within the interval (by a tab, a user or another pass) is left alone.
    const claim = await claimMailbox(deps.service, org, deps.minIntervalSeconds ?? MIN_CHECK_INTERVAL_S);
    if (claim.state !== "claimed") {
      summary.throttled += 1;
      continue;
    }
    const store = await storeFor(deps.service, org);
    if (store.threaded) {
      const sent = await catchUpSentIds({ service: deps.service, org, accessToken: () => tokens(org), fetchImpl: deps.fetchImpl, now });
      summary.sentIds = (summary.sentIds ?? 0) + sent.recorded;
    }
    const outcome = await pollMailbox({
      cursor: { checkpoint: claim.checkpoint, nextLink: claim.nextLink },
      accessToken: (opts) => tokens(org, opts),
      record: store.record,
      threaded: store.threaded,
      saveResult: saveResultFor(deps.service, org),
      fetchImpl: deps.fetchImpl,
      now,
    });
    summary.checked += 1;
    summary.read += outcome.read;
    summary.inserted += outcome.inserted;
    summary.duplicates += outcome.duplicates;
    if (outcome.error) summary.failed += 1;
    if (outcome.partial) summary.partial = (summary.partial ?? 0) + outcome.partial;
    const names = await namesForPoStep(store.threaded, outcome, () => tokens(org), deps.fetchImpl);
    const po = await suggestForCompany(deps.service, org, outcome, names);
    summary.poSuggested += po.suggested;
    if (po.status === "failed" || po.failed > 0) summary.poFailed += 1;
  }
  return summary;
}
