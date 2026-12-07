import "server-only";

// LEGACY (C1, migration 127): the app-only path, kept working behind its env vars and never removed here. A company that has connected
// Microsoft 365 with the one-click delegated sign-in and allowed reading mail is read through lib/integrations/microsoft/inbox.ts (its
// own mailbox through /me, no tenant id, mailbox or Exchange step); /api/mail/poll prefers that connection when it exists.
//
// One Microsoft 365 mailbox through Microsoft Graph, with the app's own (client credentials) identity.
//
// Access is granted to the app in Exchange Online (RBAC for Applications: "Application Mail.Read" and "Application
// Mail.Send" with a management scope on the one mailbox), so the token carries no Mail roles claim and none is checked.
// Reply and forward use the one-call /reply and /forward endpoints (Mail.Send only); createReply and createForward
// (they create drafts, Mail.ReadWrite) are never used. Messages are only ever read with GET: nothing here changes,
// moves or deletes anything in the mailbox, and reading does not mark a message read.
//
// Configuration (all of these, or the feature is off): MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MS_MAILBOX and
// MS_ORGANIZATION_ID, the one company (uuid) that owns the mailbox: no other company's admin can use it.
// MS_MAILBOX_DENY_DOMAINS (comma separated) refuses a mailbox on those domains; MS_PAGE_SIZE (default 50) is the
// inbox page size. Production must not be configured until the connection has been approved (docs/M365-MAIL.md):
// use a test tenant first. Errors carry a safe message only: never the secret, a token, or any message content.

const GRAPH = "https://graph.microsoft.com/v1.0";
const TIMEOUT_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Message ids that stay the same when a message moves folder, so a stored id keeps working. */
const IMMUTABLE_IDS = 'IdType="ImmutableId"';

export type MailConfig = { delegatedAccessToken?: string; tenantId: string; clientId: string; clientSecret: string; mailbox: string; organizationId: string; pageSize: number };

/**
 * outcome says what is known about a failed call that may have changed something: "failed" (Microsoft refused it, or the
 * request never went out) or "unknown" (it may have reached Microsoft: a timeout, a network error, a 5xx).
 */
export class GraphError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly outcome: "failed" | "unknown" = "failed") {
    super(message);
    this.name = "GraphError";
  }
}

/** null when Microsoft 365 mail isn't configured (feature off). Throws if the mailbox is on a denied domain. */
export function mailConfig(env: Record<string, string | undefined> = process.env): MailConfig | null {
  const tenantId = env.MS_TENANT_ID?.trim();
  const clientId = env.MS_CLIENT_ID?.trim();
  const clientSecret = env.MS_CLIENT_SECRET?.trim();
  const mailbox = env.MS_MAILBOX?.trim().toLowerCase();
  const organizationId = env.MS_ORGANIZATION_ID?.trim().toLowerCase();
  if (!tenantId || !clientId || !clientSecret || !mailbox || !organizationId || !UUID.test(organizationId)) return null;
  const domain = mailbox.split("@")[1] ?? "";
  const denied = (env.MS_MAILBOX_DENY_DOMAINS || "").split(",").map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
  if (!domain || denied.includes(domain)) throw new GraphError("This mailbox is not allowed for Microsoft 365 mail", 403, "mailbox_denied");
  const pageSize = Math.min(Math.max(Math.trunc(Number(env.MS_PAGE_SIZE)) || 50, 1), 100);
  return { tenantId, clientId, clientSecret, mailbox, organizationId, pageSize };
}

type CachedToken = { key: string; token: string; expiresAt: number };
let cached: CachedToken | null = null;

/** Forgets the cached token (tests). */
export function resetTokenCache() {
  cached = null;
}

/** App token for Graph, reused until 60 seconds before it expires. */
async function accessToken(config: MailConfig): Promise<string> {
  if (config.delegatedAccessToken) return config.delegatedAccessToken;
  const key = `${config.tenantId}/${config.clientId}`;
  if (cached && cached.key === key && Date.now() < cached.expiresAt - 60_000) return cached.token;
  let res: Response;
  try {
    res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: config.clientId, client_secret: config.clientSecret, scope: "https://graph.microsoft.com/.default" }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Nothing has been sent to the mailbox yet, so this is a definite failure.
    throw new GraphError("Could not reach Microsoft sign-in", 502, "token_unreachable");
  }
  const json = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown; error?: unknown } | null;
  if (!res.ok || typeof json?.access_token !== "string") {
    // Microsoft's error code (invalid_client, ...) is safe to keep; its description can echo identifiers, so it is dropped.
    const code = typeof json?.error === "string" ? json.error.slice(0, 64) : "token_failed";
    throw new GraphError("Microsoft 365 sign-in failed. Check the app registration and secret.", 502, code);
  }
  const seconds = Number(json.expires_in);
  cached = { key, token: json.access_token, expiresAt: Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000 };
  return cached.token;
}

/** Plain-English message for a Graph failure; from the status and error code only. */
function safeMessage(status: number, code: string): string {
  if (status === 401) return "Microsoft 365 rejected the app's sign-in.";
  if (status === 403 || code === "ErrorAccessDenied") return "The app isn't allowed to do this on the mailbox (check Mail.Read / Mail.Send permissions or reconnect).";
  if (status === 404 || code === "ErrorItemNotFound" || code === "MailboxNotFound") return "Mailbox or message not found.";
  if (status === 400 || status === 422) return "Microsoft 365 refused the request.";
  if (status === 429) return "Microsoft 365 is busy. Try again shortly.";
  return "Microsoft 365 mail is unavailable. Try again shortly.";
}

async function graphUrl(config: MailConfig, url: string, init: { method: "GET" | "POST"; body?: unknown; prefer?: string[] }): Promise<unknown> {
  const token = await accessToken(config);
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        // One Prefer header with comma separated values.
        Prefer: [IMMUTABLE_IDS, ...(init.prefer ?? [])].join(", "),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // The request may have reached Microsoft before the connection failed or timed out.
    throw new GraphError("Could not reach Microsoft 365", 502, "unreachable", "unknown");
  }
  if (res.status === 401) cached = null; // The token was refused: fetch a new one next time.
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as { error?: { code?: unknown } } | null;
    const code = typeof json?.error?.code === "string" ? json.error.code.slice(0, 64) : `http_${res.status}`;
    // A definite 4xx means Microsoft refused it. A 5xx (or 408) may have been acted on before it failed.
    const unknown = res.status >= 500 || res.status === 408 || res.status === 409;
    throw new GraphError(safeMessage(res.status, code), res.status === 429 ? 429 : 502, code, unknown ? "unknown" : "failed");
  }
  return res.status === 202 || res.status === 204 ? null : res.json().catch(() => null);
}

const graph = (config: MailConfig, path: string, init: { method: "GET" | "POST"; body?: unknown; prefer?: string[] }) =>
  graphUrl(config, `${GRAPH}${config.delegatedAccessToken ? "/me" : `/users/${encodeURIComponent(config.mailbox)}`}${path}`, init);

export type InboxMessage = {
  id: string;
  internetMessageId: string | null;
  subject: string | null;
  from: string | null;
  fromName: string | null;
  receivedAt: string;
  bodyPreview: string | null;
  bodyText: string | null;
  isRead: boolean;
  parentFolderId: string | null;
  hasAttachments: boolean;
};

export type GraphMessage = {
  id: string;
  internetMessageId?: string;
  subject?: string;
  from?: { emailAddress?: { address?: string; name?: string } };
  receivedDateTime: string;
  bodyPreview?: string;
  body?: { content?: string };
  isRead?: boolean;
  parentFolderId?: string;
  hasAttachments?: boolean;
};

/** The message fields read (shared with the delegated reader, lib/integrations/microsoft/inbox.ts). */
export const INBOX_SELECT = "id,internetMessageId,subject,from,receivedDateTime,bodyPreview,body,isRead,parentFolderId,hasAttachments";
const SELECT = INBOX_SELECT;
const MAX_BODY = 20_000;

/** One Graph message as stored (the body as text, cut to 20,000 characters). */
export function toInboxMessage(m: GraphMessage): InboxMessage {
  return {
    id: m.id,
    internetMessageId: m.internetMessageId ?? null,
    subject: m.subject ?? null,
    from: m.from?.emailAddress?.address?.toLowerCase() ?? null,
    fromName: m.from?.emailAddress?.name ?? null,
    receivedAt: m.receivedDateTime,
    bodyPreview: m.bodyPreview ?? null,
    bodyText: m.body?.content ? m.body.content.slice(0, MAX_BODY) : null,
    isRead: m.isRead === true,
    parentFolderId: m.parentFolderId ?? null,
    hasAttachments: m.hasAttachments === true,
  };
}
export const MAX_PAGES = 20;
/** A paging link is only followed when it points at Microsoft Graph itself. */
export const isGraphLink = (link: unknown): link is string => typeof link === "string" && link.startsWith(`${GRAPH}/`);
const notConfigured = () => new GraphError("Microsoft 365 mail is not configured", 503, "not_configured");

/**
 * Inbox messages received at or after `sinceIso`, oldest first, following the paging links (GET only: the mailbox is not
 * changed). Stops after `maxPages` pages and then reports more = true with the link to continue from (`nextLink`, to pass
 * back as `resumeLink`, which replaces the filter). Ids are immutable ids.
 */
export async function listInboxSince(
  sinceIso: string,
  top?: number,
  config: MailConfig | null = mailConfig(),
  maxPages = MAX_PAGES,
  resumeLink?: string | null,
): Promise<{ messages: InboxMessage[]; more: boolean; nextLink: string | null }> {
  if (!config) throw notConfigured();
  const since = new Date(sinceIso);
  if (Number.isNaN(since.getTime())) throw new GraphError("Invalid date", 400, "invalid_since");
  const limit = Math.min(Math.max(Math.trunc(top ?? config.pageSize) || config.pageSize, 1), 100);
  const query = `$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}&$orderby=${encodeURIComponent("receivedDateTime asc")}&$select=${SELECT}&$top=${limit}`;
  const messages: InboxMessage[] = [];
  if (resumeLink && !isGraphLink(resumeLink)) throw new GraphError("Unexpected response from Microsoft 365", 502, "bad_next_link");
  let url: string | null = resumeLink || `${GRAPH}${config.delegatedAccessToken ? "/me" : `/users/${encodeURIComponent(config.mailbox)}`}/mailFolders/inbox/messages?${query}`;
  let pages = 0;
  while (url) {
    if (pages >= maxPages) return { messages, more: true, nextLink: url };
    // Ask for the body as text so no HTML is stored.
    const json = (await graphUrl(config, url, { method: "GET", prefer: ['outlook.body-content-type="text"'] })) as { value?: GraphMessage[]; "@odata.nextLink"?: unknown } | null;
    pages += 1;
    for (const m of json?.value ?? []) messages.push(toInboxMessage(m));
    const next = json?.["@odata.nextLink"];
    if (next === undefined || next === null || next === "") url = null;
    else if (isGraphLink(next)) url = next;
    else throw new GraphError("Unexpected response from Microsoft 365", 502, "bad_next_link");
  }
  return { messages, more: false, nextLink: null };
}

/** Where /reply would go: the message's replyTo addresses when it has any, otherwise its sender. */
export async function replyRecipients(messageId: string, config: MailConfig | null = mailConfig()): Promise<string[]> {
  if (!config) throw notConfigured();
  const json = (await graph(config, `/messages/${encodeURIComponent(messageId)}?$select=from,replyTo,toRecipients,subject`, { method: "GET" })) as {
    from?: { emailAddress?: { address?: string } };
    replyTo?: Array<{ emailAddress?: { address?: string } }>;
  } | null;
  const addresses = (list: Array<{ emailAddress?: { address?: string } }> | undefined) => (list ?? []).map((r) => r.emailAddress?.address?.trim().toLowerCase()).filter((a): a is string => Boolean(a));
  const replyTo = addresses(json?.replyTo);
  const effective = replyTo.length ? replyTo : addresses(json?.from ? [json.from] : []);
  if (!effective.length) throw new GraphError("This message has no sender to reply to", 422, "no_reply_recipient");
  return [...new Set(effective)];
}

const recipients = (addresses: string | string[]) => (Array.isArray(addresses) ? addresses : [addresses]).map((address) => ({ emailAddress: { address } }));

/** New message from the mailbox (plain text), kept in its Sent Items. Resolves when Microsoft accepts it (202). */
export async function sendMail({ to, subject, body, replyTo }: { to: string | string[]; subject: string; body: string; replyTo?: string }, config: MailConfig | null = mailConfig()) {
  if (!config) throw notConfigured();
  await graph(config, "/sendMail", {
    method: "POST",
    body: { message: { subject, body: { contentType: "Text", content: body }, toRecipients: recipients(to), ...(replyTo ? { replyTo: recipients(replyTo) } : {}) }, saveToSentItems: true },
  });
}

/**
 * Replies in one call (Mail.Send only). Resolves when Microsoft accepts it (202). `toRecipients` is for ADDING people: Microsoft documents it
 * as adding a recipient to the reply and never says it replaces the default, so callers pass the default's addresses too (the route
 * refuses a To that leaves one out) and nothing here relies on it replacing anything.
 */
export async function replyToMessage(messageId: string, comment: string, config: MailConfig | null = mailConfig(), toRecipients?: string[], subject?: string) {
  if (!config) throw notConfigured();
  // `subject`, when given, is the reply's own subject (the person's Subject box); it stays on the same thread.
  const message = { ...(toRecipients ? { toRecipients: recipients(toRecipients) } : {}), ...(subject ? { subject } : {}) };
  await graph(config, `/messages/${encodeURIComponent(messageId)}/reply`, {
    method: "POST",
    body: Object.keys(message).length ? { message, comment } : { comment },
  });
}

// ---- Attachments (read only; Mail.Read is enough, delegated /me or the app's one mailbox) --------------------------------------------
// INPUTS: a stored message's Graph id and an attachment id from listMessageAttachments. OUTPUTS: the attachment list, or one file's bytes.
// GET only: nothing in the mailbox changes. Only file attachments are fetched (an attached e-mail or a cloud link is listed, never
// downloaded). Up to SMALL_ATTACHMENT_BYTES the bytes come inline (contentBytes); above it from /$value, Microsoft's raw stream. Anything
// over MAX_MAIL_ATTACHMENT_BYTES is refused before the bytes are asked for. Must not change: read only, file attachments only, the size cap.

/** The largest attachment Tolra will fetch (30 MB). */
export const MAX_MAIL_ATTACHMENT_BYTES = 30 * 1024 * 1024;
/** Above this, Microsoft's advice is to read /$value rather than the base64 contentBytes. */
export const SMALL_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const ATTACHMENT_TIMEOUT_MS = 60_000;
const FILE_ATTACHMENT = "#microsoft.graph.fileAttachment";

export type MailAttachment = {
  id: string;
  name: string;
  contentType: string | null;
  size: number;
  isInline: boolean;
  /** A file Tolra can fetch (a file attachment within the size cap); an attached e-mail or a cloud link is not. */
  downloadable: boolean;
};

type GraphAttachment = { "@odata.type"?: string; id?: string; name?: string; contentType?: string; size?: number; isInline?: boolean; contentBytes?: string };

/** One Graph attachment as Tolra lists it, or null when it has no id. */
export function toMailAttachment(a: GraphAttachment): MailAttachment | null {
  if (!a || typeof a.id !== "string" || !a.id) return null;
  const size = typeof a.size === "number" && Number.isFinite(a.size) && a.size >= 0 ? Math.trunc(a.size) : 0;
  const isFile = a["@odata.type"] === undefined || a["@odata.type"] === FILE_ATTACHMENT;
  return {
    id: a.id,
    name: (typeof a.name === "string" && a.name.trim() ? a.name.trim() : "attachment").slice(0, 255),
    contentType: typeof a.contentType === "string" && a.contentType ? a.contentType.slice(0, 255) : null,
    size,
    isInline: a.isInline === true,
    downloadable: isFile && size <= MAX_MAIL_ATTACHMENT_BYTES,
  };
}

/** The attachments of one message (GET only), following Graph's own paging links for at most 5 pages. */
export async function listMessageAttachments(messageId: string, config: MailConfig | null = mailConfig()): Promise<MailAttachment[]> {
  if (!config) throw notConfigured();
  const base = `${GRAPH}${config.delegatedAccessToken ? "/me" : `/users/${encodeURIComponent(config.mailbox)}`}`;
  let url: string | null = `${base}/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size,isInline`;
  const out: MailAttachment[] = [];
  for (let page = 0; url && page < 5; page += 1) {
    const json = (await graphUrl(config, url, { method: "GET" })) as { value?: GraphAttachment[]; "@odata.nextLink"?: unknown } | null;
    for (const a of json?.value ?? []) {
      const item = toMailAttachment(a);
      if (item) out.push(item);
    }
    const next = json?.["@odata.nextLink"];
    url = isGraphLink(next) ? next : null;
  }
  return out;
}

/** Raw bytes from Graph (the /$value stream): same token, headers and safe errors as graphUrl, a longer timeout, a hard size cap. */
/** The body with a running byte cap: it errors (413 too_large) as soon as more than maxBytes have arrived, never after buffering them. */
export function cappedStream(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > maxBytes) controller.error(new GraphError("This attachment is too large to fetch.", 413, "too_large"));
      else controller.enqueue(chunk);
    },
  }));
}

/** Reads a capped stream into one buffer (it stops at the cap, so at most maxBytes are ever held). */
async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.byteLength; }
  return out;
}

async function graphBytes(config: MailConfig, url: string, maxBytes: number): Promise<Uint8Array> {
  return readAll(await graphStream(config, url, maxBytes));
}

/** A GET of raw bytes from Graph as a capped stream (content-length over the cap is refused before anything is read). */
async function graphStream(config: MailConfig, url: string, maxBytes: number): Promise<ReadableStream<Uint8Array>> {
  const token = await accessToken(config);
  let res: Response;
  try {
    res = await fetch(url, { method: "GET", headers: { authorization: `Bearer ${token}`, Prefer: IMMUTABLE_IDS }, signal: AbortSignal.timeout(ATTACHMENT_TIMEOUT_MS) });
  } catch {
    throw new GraphError("Could not reach Microsoft 365", 502, "unreachable");
  }
  if (res.status === 401) cached = null;
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as { error?: { code?: unknown } } | null;
    const code = typeof json?.error?.code === "string" ? json.error.code.slice(0, 64) : `http_${res.status}`;
    throw new GraphError(safeMessage(res.status, code), res.status === 429 ? 429 : 502, code);
  }
  const length = Number(res.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes) throw new GraphError("This attachment is too large to fetch.", 413, "too_large");
  if (!res.body) return new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
  return cappedStream(res.body, maxBytes);
}

/**
 * One file attachment's name, declared type and bytes (GET only). Refuses an attached e-mail or cloud link (422 not_a_file) and anything
 * over maxBytes (413 too_large) before its bytes are read.
 */
export async function getMessageAttachment(messageId: string, attachmentId: string, config: MailConfig | null = mailConfig(),
                                           maxBytes = MAX_MAIL_ATTACHMENT_BYTES): Promise<{ name: string; contentType: string | null; bytes: Uint8Array }> {
  if (!config) throw notConfigured();
  const { path, item } = await fileAttachmentMeta(messageId, attachmentId, config, maxBytes);
  if (item.size > SMALL_ATTACHMENT_BYTES) return { name: item.name, contentType: item.contentType, bytes: await graphBytes(config, rawUrl(config, path), maxBytes) };
  return { name: item.name, contentType: item.contentType, bytes: await smallBytes(config, path, maxBytes) };
}

/**
 * The same file as a capped stream, for Open: nothing over SMALL_ATTACHMENT_BYTES is buffered on the server, so a 5 to 30 MB drawing is
 * passed through to the browser as it arrives (a function's buffered response is capped well below 30 MB on Vercel).
 */
export async function openMessageAttachment(messageId: string, attachmentId: string, config: MailConfig | null = mailConfig(),
                                            maxBytes = MAX_MAIL_ATTACHMENT_BYTES): Promise<{ name: string; contentType: string | null; size: number; stream: ReadableStream<Uint8Array> }> {
  if (!config) throw notConfigured();
  const { path, item } = await fileAttachmentMeta(messageId, attachmentId, config, maxBytes);
  if (item.size > SMALL_ATTACHMENT_BYTES) return { name: item.name, contentType: item.contentType, size: item.size, stream: await graphStream(config, rawUrl(config, path), maxBytes) };
  const bytes = await smallBytes(config, path, maxBytes);
  return { name: item.name, contentType: item.contentType, size: bytes.byteLength, stream: new ReadableStream({ start: (controller) => { controller.enqueue(bytes); controller.close(); } }) };
}

const rawUrl = (config: MailConfig, path: string) => `${GRAPH}${config.delegatedAccessToken ? "/me" : `/users/${encodeURIComponent(config.mailbox)}`}${path}/$value`;

/** The attachment's metadata, refusing an attached e-mail or cloud link (422 not_a_file) and anything over maxBytes (413) first. */
async function fileAttachmentMeta(messageId: string, attachmentId: string, config: MailConfig, maxBytes: number) {
  const path = `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`;
  const meta = (await graph(config, `${path}?$select=id,name,contentType,size,isInline`, { method: "GET" })) as GraphAttachment | null;
  const item = meta ? toMailAttachment(meta) : null;
  if (!item) throw new GraphError("Mailbox or message not found.", 502, "ErrorItemNotFound");
  if (meta?.["@odata.type"] !== undefined && meta["@odata.type"] !== FILE_ATTACHMENT) throw new GraphError("Only attached files can be opened here.", 422, "not_a_file");
  if (item.size > maxBytes) throw new GraphError("This attachment is too large to fetch.", 413, "too_large");
  return { path, item };
}

/** A small attachment (at most SMALL_ATTACHMENT_BYTES as listed): its contentBytes, decoded and capped. */
async function smallBytes(config: MailConfig, path: string, maxBytes: number): Promise<Uint8Array> {
  const full = (await graph(config, path, { method: "GET" })) as GraphAttachment | null;
  if (typeof full?.contentBytes !== "string") throw new GraphError("Only attached files can be opened here.", 422, "not_a_file");
  const bytes = new Uint8Array(Buffer.from(full.contentBytes, "base64"));
  if (bytes.byteLength > maxBytes) throw new GraphError("This attachment is too large to fetch.", 413, "too_large");
  return bytes;
}

/** Forwards the message in one call (Mail.Send only). Resolves when Microsoft accepts it (202). */
export async function forwardMessage(messageId: string, to: string | string[], comment: string, config: MailConfig | null = mailConfig()) {
  if (!config) throw notConfigured();
  await graph(config, `/messages/${encodeURIComponent(messageId)}/forward`, { method: "POST", body: { comment, toRecipients: recipients(to) } });
}
