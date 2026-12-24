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

export type ThrownAwayDraft = { id: string; subject: string | null; related_to_type: string | null; related_to_id: string | null };

/** The activity log entry for a deleted draft (email_history keeps no history of its own). The subject goes under a name the Activity page shows. */
export const thrownAwayEntry = (row: ThrownAwayDraft) => ({
  action: "DELETE" as const, entityTable: "email_history" as const, entityId: row.id, oldData: { description: row.subject ?? "", status: "drafted" },
  metadata: { thrown_away: true, related_to_type: row.related_to_type, related_to_id: row.related_to_id },
});

/** A draft as the person saw it when they chose to throw it away. */
export type SeenDraft = { id: string; to: string; subject: string; body: string };

/**
 * Throws drafts away: each is deleted for good and never sent. Only one still waiting goes, so a draft that is being sent, has been sent or was
 * marked as sent is never touched, and only one that still reads as the person saw it, so nobody's correction is lost with it.
 * `gone`: the rows that were deleted, for the activity log; the caller says how many weren't. When a delete's answer is lost they are looked for
 * again, and the ones no longer there count as gone. `unknown`: how many it couldn't even look for, so nobody knows whether they went.
 * A chase step or quote follow-up isn't drafted again: chase_sends and quote_followup_sends keep their own row.
 */
export async function throwAwayDrafts(client: Pick<SupabaseClient, "from">, drafts: readonly SeenDraft[]): Promise<{ gone: ThrownAwayDraft[]; unknown: number; error: unknown }> {
  const gone: ThrownAwayDraft[] = [];
  const add = (rows: ThrownAwayDraft[]) => gone.push(...rows.map((row) => ({ ...row, id: String(row.id) })));
  for (let at = 0; at < drafts.length; at += 100) {
    const lot = new Map(drafts.slice(at, at + 100).map((draft) => [draft.id, draft]));
    const now = await client.from("email_history").select("id, to_email, subject, body, related_to_type, related_to_id").in("id", [...lot.keys()]).eq("status", "drafted");
    if (now.error) return { gone, unknown: 0, error: now.error };
    const same = (now.data ?? []).filter((row) => {
      const seen = lot.get(String(row.id));
      return seen && (row.to_email ?? "") === seen.to && (row.subject ?? "") === seen.subject && (row.body ?? "") === seen.body;
    });
    if (!same.length) continue;
    const ids = same.map((row) => String(row.id));
    const { data, error } = await client.from("email_history").delete().in("id", ids).eq("status", "drafted").select("id, subject, related_to_type, related_to_id");
    if (!error) {
      add((data ?? []) as ThrownAwayDraft[]);
      continue;
    }
    const after = await client.from("email_history").select("id").in("id", ids);
    if (after.error) return { gone, unknown: ids.length, error };
    const still = new Set((after.data ?? []).map((row) => String(row.id)));
    // One delete goes through for all of its drafts or for none: any that went means it did, and only its answer was lost.
    if (still.size === ids.length) return { gone, unknown: 0, error };
    add(same.filter((row) => !still.has(String(row.id))).map(({ id, subject, related_to_type, related_to_id }) => ({ id, subject, related_to_type, related_to_id })));
  }
  return { gone, unknown: 0, error: null };
}

/** Said when nobody knows whether they went. `kept`: how many others certainly didn't. */
export function throwAwayUnknown(unknown: number, kept: number): string {
  return `The connection was lost, so it isn't known whether ${unknown === 1 ? "this email was" : `${unknown} emails were`} thrown away.${kept ? ` ${kept} more ${kept === 1 ? "wasn't" : "weren't"}.` : ""} Check the list before you try again.`;
}

/** What the person is asked before drafts are thrown away. The list can't tell a quote follow-up from any other quote e-mail, so every quote draft says "if". */
export function throwAwayQuestion(drafts: ReadonlyArray<{ customer: string; subject: string; chase: boolean; type: string }>): string {
  if (drafts.length !== 1) return `Throw away these ${drafts.length} emails? They will be deleted and will not be sent. Chase steps and quote follow-ups among them won't be drafted again. This can't be undone.`;
  const [{ customer, subject, chase, type }] = drafts;
  const after = chase ? " This chase step won't be drafted again for this invoice. Later steps still will." : type === "quote" ? " If this is an automatic follow-up, the quote won't get another one." : "";
  return `Throw away the email to ${customer}? "${subject}" will be deleted and will not be sent. This can't be undone.${after}`;
}
