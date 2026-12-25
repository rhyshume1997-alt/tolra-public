/**
 * BOUNDARY (Needs Approval): asks everything the Needs Approval page shows, all at once and in as few steps as the answers allow.
 * Inputs: the signed-in person's Supabase client (the database decides which rows it may read).
 * Outputs: four answers that arrive on their own. `list`: the drafts waiting, which of them are chase drafts and which records had a
 * send refused before (two steps: the drafts, then both lookups side by side), with the change count it was read under. `held`: emails
 * whose outcome isn't known. `sent`: the last five sent, with their delivery marks. `options`: may Resend be offered, is this an admin.
 * Must not change: reads only. The list never arrives before its chase lookup has been answered, because a chase draft is approved
 * through /api/chase/approve and any other through /api/email/approve. A lookup that fails finds nothing, as before (a long queue is
 * looked up 100 drafts at a time, and one group that fails is the lookup's failure). Only `list` can
 * fail (the drafts or the last sent can't be read), and it waits for none of `held`, the delivery marks and `options`. A list that was
 * being read while a change was saved (lib/approval-cache.ts) is read again, never handed over.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { NeedsCheckingItem } from "@/components/approval-recovery";
import { approvalChanges } from "@/lib/approval-cache";
import { awaitingApproval, needsChecking } from "@/lib/approval-queue";
import { fmtDate, fmtDateTime } from "@/lib/dates";
import { PRODUCT } from "@/lib/product";
import { readByIds } from "@/lib/read-by-ids";

type Client = Pick<SupabaseClient, "from">;

export type DraftRow = {
  id: string;
  to_email: string | null;
  to_name: string | null;
  subject: string | null;
  body: string | null;
  related_to_type: string | null;
  related_to_id: string | null;
  drafted_by: string | null;
  drafted_at: string | null;
};

export type ApprovalTone = "red" | "amber" | "blue";

/** A draft as the page shows it. */
export type ApprovalItem = {
  id: string;
  badge: string;
  tone: ApprovalTone;
  customer: string;
  detail: string;
  drafted: string;
  to: string;
  subject: string;
  body: string;
  /** 138: a chase step's draft (a chase_sends row points at it): it can be approved and sent from here. */
  chase: boolean;
  canApprove: boolean;
  type: string;
  /** An earlier send of this record was refused for certain (a 'failed' history row): the admin may choose Resend for it. */
  failedBefore: boolean;
  related: string;
};

export type SentItem = { id: string; customer: string; when: string; status: string };

export type ApprovalList = {
  rows: DraftRow[];
  /** 138: the ids of the drafts a chase step made (a chase_sends row points at them). */
  chase: ReadonlySet<string>;
  /** The records an earlier send was refused for (a 'failed' history row). */
  refused: ReadonlySet<string>;
  /** approvalChanges() from before it was read. */
  asOf: number;
};

export type ApprovalAnswers = {
  list: Promise<ApprovalList>;
  held: Promise<NeedsCheckingItem[]>;
  sent: Promise<SentItem[]>;
  options: Promise<{ resend: boolean; admin: boolean }>;
};

async function readDrafts(client: Client): Promise<Omit<ApprovalList, "asOf">> {
  const { data, error } = await awaitingApproval(client.from("email_history").select("id, to_email, to_name, subject, body, related_to_type, related_to_id, drafted_by, drafted_at, skipped_until"))
    .order("drafted_at", { ascending: false });
  if (error) throw error;
  const rows: DraftRow[] = data ?? [];
  if (!rows.length) return { rows, chase: new Set(), refused: new Set() };
  const [chase, failed] = await Promise.all([
    // Before 138 the table is missing and no draft is a chase draft.
    readByIds(rows.map((row) => String(row.id)), (ids) => client.from("chase_sends").select("draft_history_id").in("draft_history_id", ids)),
    readByIds(rows.map((row) => String(row.related_to_id ?? "")).filter(Boolean), (ids) => client.from("email_history").select("related_to_id").eq("status", "failed").in("related_to_id", ids)),
  ]);
  return {
    rows,
    chase: new Set(chase.error ? [] : (chase.data ?? []).map((row) => String(row.draft_history_id))),
    refused: new Set(failed.error ? [] : (failed.data ?? []).map((row) => String(row.related_to_id))),
  };
}

async function readHeld(client: Client): Promise<NeedsCheckingItem[]> {
  const { data, error } = await needsChecking(client.from("email_history").select("id, to_email, subject, status, related_to_type, drafted_at")).order("drafted_at", { ascending: false });
  return error ? [] : (data ?? []).map((row) => ({ id: String(row.id), to: row.to_email || "Recipient", subject: row.subject || "", status: String(row.status), related: String(row.related_to_type ?? ""), drafted: row.drafted_at ? fmtDate(row.drafted_at) : "" }));
}

type Mark = { id: string; delivery_status: string | null; delivery_reason: string | null };

/** p184's delivery marks, read separately so a database without p184 still shows the last sent. */
async function readMarks(client: Client, ids: string[]): Promise<Mark[]> {
  const { data, error } = await client.from("email_history").select("id, delivery_status, delivery_reason").in("id", ids);
  return error ? [] : data ?? [];
}

async function readOptions(): Promise<{ resend: boolean; admin: boolean }> {
  const response = await fetch("/api/email/provider-options");
  const answer = response.ok ? await response.json() : {};
  return { resend: answer.resend === true, admin: answer.admin === true };
}

/** Everything is asked at once, here. Take `list` first; the others never fail, and `held` and `sent` answer with nothing when they can't be read. */
export function askApprovals(client: Client): ApprovalAnswers {
  // A query is only sent once something waits for it: this sends it now, beside the drafts.
  const lastSent = Promise.resolve(
    client
      .from("email_history")
      .select("id, to_email, to_name, status, sent_at, drafted_at")
      .in("status", ["sent_manually", "sent_via_system"])
      .order("sent_at", { ascending: false, nullsFirst: false })
      .limit(5),
  );

  async function readList(): Promise<ApprovalList> {
    for (;;) {
      const asOf = approvalChanges();
      const list = await readDrafts(client);
      const { error } = await lastSent;
      if (error) throw error;
      if (approvalChanges() === asOf) return { ...list, asOf };
    }
  }

  async function readSent(): Promise<SentItem[]> {
    const rows = (await lastSent).data ?? [];
    const marks = new Map<string, Mark>();
    if (rows.length) for (const mark of await readMarks(client, rows.map((row) => String(row.id))).catch(() => [])) marks.set(String(mark.id), mark);
    return rows.map((row) => {
      const mark = marks.get(String(row.id));
      const notDelivered = mark?.delivery_status === "not_delivered" ? `Not delivered${mark.delivery_reason ? `: ${mark.delivery_reason}` : ""}` : null;
      return {
        id: String(row.id),
        customer: row.to_name || row.to_email || "Recipient",
        when: fmtDateTime(row.sent_at || row.drafted_at),
        status: row.status === "sent_via_system" ? notDelivered ?? `Submitted by ${PRODUCT.name}` : "Sent manually",
      };
    });
  }

  return {
    list: readList(),
    held: readHeld(client).catch(() => []),
    sent: readSent().catch(() => []),
    options: readOptions().catch(() => ({ resend: false, admin: false })),
  };
}
