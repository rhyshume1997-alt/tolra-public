import "server-only";

/**
 * E-mail attachments in Tolra (plan "email to invoice", PR 6), server side. Behind the company switch `inbox-flow:on` (off by default).
 * INPUTS: the signed-in admin or office person (their own session and company), a stored inbound e-mail id and a Graph attachment id.
 * OUTPUTS: the e-mail's attachment list, one file's bytes, or the file copied into today's quote attachments (quote-attachments bucket +
 * quote_attachments row) or job drawings (job-drawings bucket + job_files row) as that person, so the existing row rules decide.
 * Microsoft is only read (GET, Mail.Read). Until proposal p187 is applied every list and file comes live from Microsoft; once it is, a
 * file fetched outside read-only analysis is kept (server side, service role) in the private inbound-email-attachments bucket and served from there.
 * MUST NOT CHANGE: the company is always the session's (never a parameter); support sessions are refused; nothing in the mailbox changes.
 */
import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { missingDbObject } from "@/lib/integrations/app-credentials";
import { getDelegatedAccessToken } from "@/lib/integrations/microsoft/token-source";
import { GraphError, type MailAttachment, type MailConfig, MAX_MAIL_ATTACHMENT_BYTES, getMessageAttachment, listMessageAttachments, mailConfig, openMessageAttachment } from "@/lib/m365/graph";
import { type QuoteAttachmentUploader, uploadQuoteAttachment } from "@/lib/quote-attachments";
import { baseQuoteRef } from "@/lib/quote-versions";
import { type AuthContext, jsonError } from "@/lib/server/auth";
import { createSupabaseAdminClient } from "@/lib/server/supabase-admin";
import { ValidationError } from "@/lib/validation/schemas";
import { type StorableType, safeFileName, sniffType, storeRefusal } from "@/lib/rfq-intake/attachment-files";
import { holdsAdmin } from "@/lib/mfa-policy";
import { compareRevisions } from "@/lib/rfq-intake/revisions";

/** The company switch (proposal p183's inbox_flow_on() checks the same text). Exact text only; anything else is off. */
export const INBOX_FLOW_ON_MARKER = "inbox-flow:on";
/** p187's private bucket (proposal only until Rhys applies it). */
export const INBOUND_ATTACHMENTS_BUCKET = "inbound-email-attachments";
const JOB_DRAWINGS_BUCKET = "job-drawings";

type Db = AuthContext["supabase"];
/** `config` is null when Microsoft can't be read for this company right now: `unavailable` says why, and only kept copies can be served. */
export type ReadContext = { auth: AuthContext; config: MailConfig | null; unavailable?: { message: string; status: number } };
export type FetchedFile = { name: string; contentType: string | null; bytes: Uint8Array };

/** Is the switch on for the session's company (its own settings row, read with its own session)? A failed read is off. */
export async function inboxFlowOn(db: Db, org: string): Promise<boolean> {
  try {
    const { data, error } = await db.from("organization_settings").select("hidden_nav").eq("organization_id", org).maybeSingle();
    if (error || !data) return false;
    const list = (data as { hidden_nav?: unknown }).hidden_nav;
    return Array.isArray(list) && list.includes(INBOX_FLOW_ON_MARKER);
  } catch {
    return false;
  }
}

/**
 * Admin or office of the session's company, same origin, not a support session, the switch on, and a mailbox Tolra can read (the
 * company's own Microsoft 365 connection, else the legacy app-only mailbox when it belongs to this company). Nothing is read before.
 */
/** Who may use e-mail attachments: each route calls requireProfile(ATTACHMENT_ROLES) itself first (tests/unit/api-route-guards). */
export const ATTACHMENT_ROLES = ["admin", "office"];

/** After the route's own same-origin check and requireProfile(ATTACHMENT_ROLES): no support session, the switch on, a mailbox to read. */
export async function attachmentAccess(auth: AuthContext): Promise<ReadContext | NextResponse> {
  if (auth.session?.support) return jsonError("Support access can't read company mail.", 403);
  const org = auth.profile.organization_id;
  if (!(await inboxFlowOn(auth.supabase, org))) return jsonError("Email attachments are off for this company.", 404);
  // Microsoft not being readable is no longer a refusal here: kept copies (p187) are still served, and anything that needs Microsoft
  // answers with this message and status instead (liveConfig).
  try {
    const token = await getDelegatedAccessToken(org);
    if (token) return { auth, config: { delegatedAccessToken: token, organizationId: org, mailbox: "me", pageSize: 50, tenantId: "", clientId: "", clientSecret: "" } };
  } catch {
    return { auth, config: null, unavailable: { message: "Microsoft 365 needs attention. Reconnect before using this mailbox.", status: 502 } };
  }
  let config: MailConfig | null;
  try {
    config = mailConfig();
  } catch {
    config = null;
  }
  if (!config || config.organizationId !== org) return { auth, config: null, unavailable: { message: "Tolra isn't reading this company's inbox. An admin can connect Microsoft 365 in Settings.", status: 503 } };
  return { auth, config };
}

/** The Microsoft connection, or the plain refusal (502 / 503) when there is none: used only where a file isn't kept. */
function liveConfig(ctx: ReadContext): MailConfig {
  if (ctx.config) return ctx.config;
  throw new AttachError(ctx.unavailable?.message ?? "Microsoft 365 can't be read just now.", ctx.unavailable?.status ?? 503);
}

/** The stored e-mail's Graph id, for the session's company only (its own RLS read). */
export async function storedMessageId(auth: AuthContext, inboundEmailId: string): Promise<string | null> {
  const { data } = await auth.supabase.from("inbound_emails").select("graph_message_id").eq("id", inboundEmailId)
    .eq("organization_id", auth.profile.organization_id).maybeSingle();
  const id = (data as { graph_message_id?: unknown } | null)?.graph_message_id;
  return typeof id === "string" && id ? id : null;
}

type StoredRow = { graph_attachment_id: string; file_name: string; content_type: string | null; size_bytes: number; is_inline: boolean; storage_path: string | null };
const STORED_COLUMNS = "graph_attachment_id, file_name, content_type, size_bytes, is_inline, storage_path";

/** p187's rows for this e-mail (the caller's own read), or null when p187 isn't applied or the read failed. */
async function storedRows(db: Db, inboundEmailId: string): Promise<StoredRow[] | null> {
  try {
    const { data, error } = await db.from("inbound_email_attachments").select(STORED_COLUMNS).eq("inbound_email_id", inboundEmailId).order("created_at");
    if (error) return null;
    return (data ?? []) as StoredRow[];
  } catch {
    return null;
  }
}

export type ListedAttachment = MailAttachment & { kept: boolean };

/**
 * The e-mail's attachments, always the full list from Microsoft, each marked `kept` when p187 holds a copy. p187's rows are only the
 * files someone has opened or attached, never the whole list, so they are used on their own only when Microsoft can't be read (the
 * mail was deleted or the connection lapsed): then `source` is "stored" and the list may be partial (the panel says so).
 */
export async function listEmailAttachments(ctx: ReadContext, inboundEmailId: string): Promise<{ attachments: ListedAttachment[]; source: "stored" | "live" } | null> {
  const messageId = await storedMessageId(ctx.auth, inboundEmailId);
  if (!messageId) return null;
  const rows = (await storedRows(ctx.auth.supabase, inboundEmailId)) ?? [];
  const kept = new Set(rows.filter((r) => r.storage_path).map((r) => r.graph_attachment_id));
  try {
    const live = await listMessageAttachments(messageId, liveConfig(ctx));
    return { source: "live", attachments: live.map((a) => ({ ...a, kept: kept.has(a.id) })) };
  } catch (err) {
    if (!kept.size) throw err;
    return {
      source: "stored",
      attachments: rows.filter((r) => r.storage_path).map((r) => ({ id: r.graph_attachment_id, name: r.file_name, contentType: r.content_type, size: Number(r.size_bytes) || 0, isInline: r.is_inline, downloadable: true, kept: true })),
    };
  }
}

/**
 * Open: one attachment as a stream, so a large file is never held whole on the server. p187's kept copy when there is one, else straight
 * from Microsoft (capped at 30 MB as it arrives). Nothing is kept by Open: a copy is kept when the file is attached or read.
 */
export async function openEmailAttachment(ctx: ReadContext, inboundEmailId: string, attachmentId: string): Promise<{ name: string; size: number | null; stream: ReadableStream<Uint8Array> } | null> {
  const messageId = await storedMessageId(ctx.auth, inboundEmailId);
  if (!messageId) return null;
  const kept = (await storedRows(ctx.auth.supabase, inboundEmailId))?.find((r) => r.graph_attachment_id === attachmentId && r.storage_path);
  if (kept?.storage_path) {
    const { data, error } = await ctx.auth.supabase.storage.from(INBOUND_ATTACHMENTS_BUCKET).download(kept.storage_path);
    if (!error && data) return { name: kept.file_name, size: data.size, stream: data.stream() as ReadableStream<Uint8Array> };
  }
  const file = await openMessageAttachment(messageId, attachmentId, liveConfig(ctx));
  // Microsoft's `size` counts the attachment's own metadata too, so it is not the byte length: no length is promised for a live file.
  return { name: file.name, size: null, stream: file.stream };
}

/** The stream's first `n` bytes (fewer only when the file is shorter) to sniff the type, and the same stream whole, nothing lost. */
export async function peekStream(stream: ReadableStream<Uint8Array>, n = 16): Promise<{ head: Uint8Array; stream: ReadableStream<Uint8Array> }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let done = false;
  while (length < n && !done) {
    const next = await reader.read();
    done = next.done;
    if (next.value?.byteLength) { chunks.push(next.value); length += next.value.byteLength; }
  }
  const head = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) { head.set(c, at); at += c.byteLength; }
  const rest = new ReadableStream<Uint8Array>({
    start(controller) { if (head.byteLength) controller.enqueue(head); if (done) controller.close(); },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  return { head: head.slice(0, n), stream: rest };
}

/** One attachment's bytes: p187's kept copy when there is one, else from Microsoft. Drawing analysis never writes a copy. */
export async function fetchEmailAttachment(ctx: ReadContext, inboundEmailId: string, attachmentId: string, maxBytes = MAX_MAIL_ATTACHMENT_BYTES, mode: "keep" | "read-only" = "keep"): Promise<FetchedFile | null> {
  const messageId = await storedMessageId(ctx.auth, inboundEmailId);
  if (!messageId) return null;
  const kept = (await storedRows(ctx.auth.supabase, inboundEmailId))?.find((r) => r.graph_attachment_id === attachmentId && r.storage_path);
  if (kept?.storage_path) {
    const { data, error } = await ctx.auth.supabase.storage.from(INBOUND_ATTACHMENTS_BUCKET).download(kept.storage_path);
    if (!error && data) {
      if (data.size > maxBytes) throw new GraphError("This attachment is too large to fetch.", 413, "too_large");
      return { name: kept.file_name, contentType: kept.content_type, bytes: new Uint8Array(await data.arrayBuffer()) };
    }
  }
  const file = await getMessageAttachment(messageId, attachmentId, liveConfig(ctx), maxBytes);
  if (mode === "keep") await keepCopy(ctx.auth.profile.organization_id, inboundEmailId, attachmentId, file);
  return file;
}

/**
 * p187: keeps the fetched file in the private bucket and records it, server side (the browser roles can't write either). Best effort:
 * before p187 (no table or bucket) or on any failure nothing is kept and the person still gets their file.
 */
export async function keepCopy(org: string, inboundEmailId: string, attachmentId: string, file: FetchedFile, service = createSupabaseAdminClient()): Promise<boolean> {
  if (!service) return false;
  try {
    const sha = createHash("sha256").update(file.bytes).digest("hex");
    const path = `${org}/${inboundEmailId}/${sha.slice(0, 16)}-${safeFileName(file.name)}`;
    // Only tests that p187 is there; scoped to the company like every other query.
    const probe = await service.from("inbound_email_attachments").select("id").eq("organization_id", org).limit(1);
    if (probe.error) return false; // p187 not applied (missingDbObject) or not readable: keep nothing
    const up = await service.storage.from(INBOUND_ATTACHMENTS_BUCKET).upload(path, file.bytes, { contentType: "application/octet-stream", upsert: false });
    if (up.error && !/exists|duplicate/i.test(up.error.message ?? "")) return false;
    const { error } = await service.from("inbound_email_attachments").upsert({
      organization_id: org, inbound_email_id: inboundEmailId, graph_attachment_id: attachmentId, file_name: file.name.slice(0, 255),
      content_type: file.contentType, size_bytes: file.bytes.byteLength, is_inline: false, storage_path: path, sha256: sha,
    }, { onConflict: "inbound_email_id,graph_attachment_id", ignoreDuplicates: true });
    if (error) {
      if (!missingDbObject(error)) console.error("[mail/attachments] copy not recorded", error.code);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[mail/attachments] copy not kept", err instanceof Error ? err.name : "error");
    return false;
  }
}

/** A refusal shown to the person (400/404/409), never a database or Microsoft message. */
export class AttachError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "AttachError";
  }
}

function storable(file: FetchedFile): { type: StorableType; blob: File } {
  const type = sniffType(file.bytes);
  const refusal = storeRefusal(type, file.bytes.byteLength, file.name);
  if (refusal || !type) throw new AttachError(refusal ?? "This file can't be kept in Tolra.", 400);
  // The type is the sniffed one: what the bucket checks is what the bytes really are.
  return { type, blob: new File([Buffer.from(file.bytes)], safeFileName(file.name), { type }) };
}

/** Copies the file into the quote's attachments (quote-attachments + quote_attachments), as the person, with the existing cleanup. */
export async function attachToQuote(auth: AuthContext, quoteId: string, file: FetchedFile, kind: "file" | "customer_po"): Promise<{ quoteRef: string; path: string }> {
  const org = auth.profile.organization_id;
  const { data: quote } = await auth.supabase.from("quotes").select("id, quote_ref, version").eq("id", quoteId).eq("organization_id", org).maybeSingle();
  if (!quote) throw new AttachError("That quote couldn't be found.", 404);
  const { blob } = storable(file);
  const quoteRef = baseQuoteRef(String((quote as { quote_ref: unknown }).quote_ref ?? ""), Number((quote as { version?: unknown }).version ?? 1));
  if (!quoteRef) throw new AttachError("That quote has no reference yet.", 409);
  const { path } = await uploadQuoteAttachment(auth.supabase as unknown as QuoteAttachmentUploader, { organizationId: org, quoteRef, file: blob, uploadedBy: auth.user.id, kind });
  return { quoteRef, path };
}

/**
 * Copies the file into the job's drawings (job-drawings bucket + a job_files 'drawing' row, as uploadDrawing does in the browser), as
 * the person, or, with `supersede`, as the next revision of one of the job's current drawings (bump_drawing_revision, admin only). When
 * the row can't be written the uploaded file is removed again.
 */
export async function attachToJob(auth: AuthContext, jobId: string, file: FetchedFile,
                                  supersede?: { drawingId: string; revision: string }): Promise<{ jobNo: string; fileId: string; path: string; superseded: boolean }> {
  const org = auth.profile.organization_id;
  const { data: job } = await auth.supabase.from("jobs").select("id, job_no").eq("id", jobId).eq("organization_id", org).maybeSingle();
  if (!job) throw new AttachError("That job couldn't be found.", 404);
  const { type, blob } = storable(file);
  if (supersede) {
    // Everything 034's bump_drawing_revision would refuse, found out BEFORE anything is uploaded, so a refusal never leaves a file in the
    // drawings bucket (after release 159 a cleanup remove by the person can't be relied on): an admin only, a current drawing of THIS job
    // with room for the label, and not the same or a plainly OLDER revision (ChatGPT web review #770, Neon #770). Labels that can't be
    // ordered (letters against digits) are left to the person and the database.
    if (!holdsAdmin(auth.profile)) throw new AttachError("Only an admin approves a drawing revision. Add it as a separate drawing, or ask an admin.", 403);
    const label = supersede.revision.trim();
    if (!label || label.length > 20) throw new AttachError("Give the new revision (up to 20 characters).", 400);
    const { data: old, error: oldError } = await auth.supabase.from("job_files").select("job_id, kind, revision, superseded_at").eq("id", supersede.drawingId).eq("organization_id", org).maybeSingle();
    if (oldError) throw oldError;
    const row = old as { job_id?: unknown; kind?: unknown; revision?: unknown; superseded_at?: unknown } | null;
    if (!row || row.kind !== "drawing" || row.job_id !== jobId) throw new AttachError("That drawing couldn't be found on this job.", 404);
    if (row.superseded_at) throw new AttachError("That revision has already been replaced by a newer one. Reload the job's drawings.", 409);
    const now = row.revision;
    if (typeof now === "string" && now.trim().toLowerCase() === label.toLowerCase()) throw new AttachError(`The drawing is already at revision ${now.trim()}.`, 400);
    const order = typeof now === "string" && now.trim() ? compareRevisions(supersede.revision, now) : null;
    if (order !== null && order < 0) throw new AttachError(`Rev ${supersede.revision} is older than the drawing's Rev ${String(now).trim()}. Add it as a separate drawing instead.`, 400);
  }
  const name = blob.name;
  const path = `${org}/${jobId}/drawings/${randomUUID()}-${name}`;
  const bucket = auth.supabase.storage.from(JOB_DRAWINGS_BUCKET);
  const { error } = await bucket.upload(path, blob, { contentType: type });
  if (error) throw error;
  if (supersede) {
    // A newer revision of a current drawing (addendum j): 034's bump_drawing_revision makes it current and keeps the old one listed as
    // replaced. Admin only, in the database; any refusal removes the uploaded file again and is shown to the person.
    const { data: newId, error: bumpError } = await auth.supabase.rpc("bump_drawing_revision", { p_file: supersede.drawingId, p_revision: supersede.revision, p_file_name: name, p_storage_path: path });
    if (bumpError || !newId) {
      // The answer may be lost after the database saved it: only remove the file when no row points at it (Codex #770).
      const { data: saved, error: savedError } = await auth.supabase.from("job_files").select("id").eq("organization_id", org).eq("storage_path", path).maybeSingle();
      const savedId = (saved as { id?: unknown } | null)?.id;
      if (savedId) return { jobNo: String((job as { job_no?: unknown }).job_no ?? ""), fileId: String(savedId), path, superseded: true };
      // That check failed too: it can't be known whether the revision was saved, so the file is kept rather than risk removing a saved
      // drawing's file (ChatGPT web review #770). At worst an unused copy stays in storage.
      if (savedError) throw new AttachError("The revision may not have been saved. Check the job's drawings before trying again.", 503);
      await bucket.remove([path]).catch(() => undefined);
      throw new AttachError(bumpError?.code === "42501" ? "Only an admin approves a drawing revision. Add it as a separate drawing, or ask an admin." : (bumpError?.message || "The revision couldn't be saved.").slice(0, 200), bumpError?.code === "42501" ? 403 : 400);
    }
    return { jobNo: String((job as { job_no?: unknown }).job_no ?? ""), fileId: String(newId), path, superseded: true };
  }
  const { data, error: rowError } = await auth.supabase.from("job_files").insert({
    organization_id: org, job_id: jobId, kind: "drawing", ref: (name.replace(/\.[^.]*$/, "") || name).slice(0, 200), file_name: name,
    storage_bucket: JOB_DRAWINGS_BUCKET, storage_path: path,
  }).select("id").single();
  if (rowError || !data) {
    await bucket.remove([path]).catch(() => undefined);
    throw rowError ?? new Error("The drawing couldn't be registered.");
  }
  return { jobNo: String((job as { job_no?: unknown }).job_no ?? ""), fileId: String((data as { id: unknown }).id), path, superseded: false };
}

/** The route's answer for a Graph failure: Microsoft's safe message only. */
export function attachmentFailure(route: string, err: unknown): NextResponse {
  if (err instanceof AttachError) return jsonError(err.message, err.status);
  if (err instanceof ValidationError) return jsonError(err.message, 400);
  if (err instanceof GraphError) {
    console.error(`[${route}] graph error`, err.code);
    return jsonError(err.message, err.status === 413 ? 413 : err.status === 422 ? 422 : err.status === 429 ? 429 : 502);
  }
  const code = (err as { code?: unknown } | null)?.code;
  console.error(`[${route}] failed`, typeof code === "string" ? code : err instanceof Error ? err.name : "error");
  return jsonError("Couldn't do that just now. Try again shortly.", 500);
}

/**
 * Carries the documents an RFQ arrived with onto the quote made from it, once, so nobody re-attaches the same drawing. Reads the quote's
 * RFQ (quotes.rfq_id), that RFQ's e-mails and their (non-inline) attachments, and attaches each as a quote file, as the person. A file
 * already on the quote (same name) is skipped, so running it twice adds nothing; a file Tolra can't keep (type, size) is reported, not
 * guessed. From there the existing quote-to-job copy (a reference to the same stored file) carries it onto the job. Nothing is sent.
 */
export async function carryRfqDocumentsToQuote(ctx: ReadContext, quoteRef: string): Promise<{ attached: string[]; skipped: Array<{ name: string; reason: string }>; alreadyThere: string[] }> {
  const auth = ctx.auth;
  const org = auth.profile.organization_id;
  const { data: quote } = await auth.supabase.from("quotes").select("id, quote_ref, version, rfq_id").eq("organization_id", org).eq("quote_ref", quoteRef).order("version", { ascending: false }).limit(1).maybeSingle();
  const q = quote as { id?: string; rfq_id?: string | null } | null;
  if (!q?.id) throw new AttachError("That quote couldn't be found.", 404);
  const out = { attached: [] as string[], skipped: [] as Array<{ name: string; reason: string }>, alreadyThere: [] as string[] };
  if (!q.rfq_id) return out;
  const { data: emails } = await auth.supabase.from("inbound_emails").select("id").eq("organization_id", org).eq("rfq_id", q.rfq_id).limit(10);
  const base = baseQuoteRef(quoteRef, 1) || quoteRef;
  const { data: have } = await auth.supabase.from("quote_attachments").select("file_name").eq("organization_id", org).eq("quote_ref", base);
  const names = new Set(((have ?? []) as Array<{ file_name?: string }>).map((r) => String(r.file_name ?? "").toLowerCase()));
  for (const e of (emails ?? []) as Array<{ id: string }>) {
    const listed = await listEmailAttachments(ctx, e.id);
    for (const a of listed?.attachments ?? []) {
      if (a.isInline || !a.downloadable) continue;
      const clean = safeFileName(a.name).toLowerCase();
      if (names.has(clean) || names.has(a.name.toLowerCase())) { out.alreadyThere.push(a.name); continue; }
      try {
        const file = await fetchEmailAttachment(ctx, e.id, a.id);
        if (!file) continue;
        await attachToQuote(auth, q.id, file, "file");
        names.add(clean);
        out.attached.push(a.name);
      } catch (err) {
        out.skipped.push({ name: a.name, reason: err instanceof AttachError ? err.message : "Couldn't be kept." });
      }
    }
  }
  return out;
}
