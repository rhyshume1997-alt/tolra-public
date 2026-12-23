import type { SupabaseClient } from "@supabase/supabase-js";

import { nowIso } from "@/lib/dates";

/**
 * What the approval queue shows: drafted e-mails that aren't snoozed (skipped_until empty or already passed).
 * Every count of "emails needing approval" uses this same rule, so the number matches the list (audit D28).
 */
type Filterable = { eq(column: string, value: string): Filterable; or(filters: string): Filterable; in(column: string, values: string[]): Filterable };

export function awaitingApproval<T>(query: T, now: string = nowIso()): T {
  return (query as unknown as Filterable).eq("status", "drafted").or(`skipped_until.is.null,skipped_until.lt.${now}`) as unknown as T;
}

/**
 * Messages whose outcome is not known: 'unknown' (a timeout, an answer that could not be trusted) or 'sending' (claimed, and the app
 * stopped before it recorded an answer). They are NOT in the queue to approve: a person checks and settles them first, and nothing is
 * retried or sent another way until then.
 */
export function needsChecking<T>(query: T): T {
  return (query as unknown as Filterable).in("status", ["unknown", "sending"]) as unknown as T;
}

/**
 * PR 10 (Track B): what "Approve and send" adds to its confirmation for a document draft (quote, invoice, purchase order, delivery
 * note). Such a draft was saved as text only, so its PDF isn't attached; the note says so and points at the document's own Send, which
 * attaches it. Input: the draft's type. Output: "" for any other draft, else the note. Sends nothing.
 */
export const DOCUMENT_DRAFT_TYPES = ["quote", "invoice", "purchase_order", "delivery_note"];

/**
 * Review fix (PR 10): after "Approve and send" was refused for certain (the draft is still queued, nothing went), the manual ways
 * (Copy / Open in email app / Mark as Sent Manually) come back for that draft, so it is never stuck. Only when the server says so
 * (`manual: true`, lib/email/approve-draft.ts), never from the status code: a 409 or 404 can mean another person already sent it or its
 * outcome is unknown, and a manual send then reaches the customer twice. Input: the route's JSON answer.
 */
export function manualAfterApproveFailure(answer: { manual?: unknown } | null | undefined): boolean {
  return answer?.manual === true;
}

export const MANUAL_AFTER_FAILURE_TEXT = " It wasn't sent. Fix it with Edit, or send it yourself: Copy or Open in email app, then Mark as Sent Manually.";

export function documentDraftNote(type: string): string {
  return DOCUMENT_DRAFT_TYPES.includes(type) ? "\n\nThe PDF is not attached to a saved draft. To send it with the PDF, cancel and use Send on the document itself." : "";
}

/**
 * Skips several drafts at once: each stays out of the queue for that many days, as "Skip" on one does. Only a draft still waiting is changed, and
 * nothing is sent or deleted. `skipped`: the ids the database says it changed; the caller says how many weren't.
 */
export async function skipDrafts(client: Pick<SupabaseClient, "from">, ids: string[], days: number, now: number = Date.now()): Promise<{ skipped: string[]; error: unknown }> {
  const until = new Date(now + days * 86_400_000).toISOString();
  const skipped: string[] = [];
  // The ids go in the address of the request, which has a length limit, so a long list goes in parts.
  for (let at = 0; at < ids.length; at += 100) {
    const { data, error } = await client.from("email_history").update({ skipped_until: until }).in("id", ids.slice(at, at + 100)).eq("status", "drafted").select("id");
    if (error) return { skipped, error };
    skipped.push(...(data ?? []).map((row) => String(row.id)));
  }
  return { skipped, error: null };
}
