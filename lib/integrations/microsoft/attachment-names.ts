import "server-only";

import { GRAPH_BASE } from "@/lib/integrations/microsoft/client";

// Attachment FILE NAMES for PO capture (plan "email to invoice", Track A addendum b). A customer often sends its PO only as a file
// called "PO-4471.pdf" with an empty e-mail; po-capture.ts already reads attachmentNames, this fills them in.
//
// INPUTS: the company's delegated access token (the same Mail.Read token the inbox check used) and the messages that check stored.
// OUTPUT: message's stored inbound e-mail id -> its attachment file names (never the files, never their contents).
// READ ONLY: one GET per message, /me/messages/{id}/attachments with $select=name,isInline: names only, no content bytes are asked
// for (contentBytes is not selected). Nothing is moved, flagged, marked read or downloaded.
// LIMITS: only messages Microsoft marks hasAttachments, at most MAX_MESSAGES per check, at most MAX_NAMES names of MAX_NAME_LENGTH each.
// Inline pictures (logos in signatures) are left out.
// NEVER FAILS THE CHECK: any refusal, timeout or odd answer gives no names for that message; nothing here throws.
// TIME (review #777 N1): at most CONCURRENCY reads at once, all inside one NAMES_BUDGET_MS budget, so a stalled Graph can't use up the
// inbox check's route; whatever names arrived in time go on to the PO step.
// The caller only uses this with the company's inbox flow switched on (inbox-flow:on). Track C owns downloading attachments
// (lib/m365/graph.ts); this file never downloads one.

export const MAX_MESSAGES = 25;
export const MAX_NAMES = 20;
export const MAX_NAME_LENGTH = 200;
const TIMEOUT_MS = 10_000;
/** All the name reads of one check share this budget. */
export const NAMES_BUDGET_MS = 15_000;
export const CONCURRENCY = 5;
const IMMUTABLE_IDS = 'IdType="ImmutableId"';

/** The URL read for one message's attachment names (exported for tests). GET only. */
export function attachmentNamesUrl(messageId: string): string {
  return `${GRAPH_BASE}/me/messages/${encodeURIComponent(messageId)}/attachments?$select=name,isInline`;
}

/** One message's attachment file names (inline pictures left out), or [] on any failure. Never throws. */
export async function listAttachmentNames(accessToken: string, messageId: string, fetchImpl: typeof fetch = fetch, budget?: AbortSignal): Promise<string[]> {
  try {
    if (budget?.aborted) return [];
    const res = await fetchImpl(attachmentNamesUrl(messageId), {
      method: "GET",
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json", Prefer: IMMUTABLE_IDS },
      signal: budget ? AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), budget]) : AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { value?: unknown };
    if (!Array.isArray(body.value)) return [];
    const names: string[] = [];
    for (const a of body.value as Array<{ name?: unknown; isInline?: unknown }>) {
      if (names.length >= MAX_NAMES) break;
      if (!a || a.isInline === true || typeof a.name !== "string") continue;
      const name = a.name.trim().slice(0, MAX_NAME_LENGTH);
      if (name) names.push(name);
    }
    return names;
  } catch {
    return [];
  }
}

type StoredLike = { inboundEmailId: string; message: { id: string; hasAttachments: boolean } };

/**
 * Attachment names for the stored messages that have attachments (at most MAX_MESSAGES), keyed by stored inbound e-mail id. CONCURRENCY
 * reads at a time under one shared budget (NAMES_BUDGET_MS unless given); a read still going when it runs out gives no names. No token: no
 * names. Never throws.
 */
export async function attachmentNamesFor(stored: readonly StoredLike[], accessToken: string | null, fetchImpl: typeof fetch = fetch, budget?: AbortSignal): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!accessToken) return out;
  const signal = budget ?? AbortSignal.timeout(NAMES_BUDGET_MS);
  const queue = stored.filter((x) => x.message.hasAttachments).slice(0, MAX_MESSAGES);
  let next = 0;
  const worker = async () => {
    while (next < queue.length && !signal.aborted) {
      const s = queue[next++];
      const names = await listAttachmentNames(accessToken, s.message.id, fetchImpl, signal);
      if (names.length) out.set(s.inboundEmailId, names);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return out;
}
