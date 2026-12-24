import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { type CompanyEmailKind, onRecipientAllowlist } from "@/lib/email/send-company-email";
import { isCancelledJob } from "@/lib/job-status";
import { isCancelledPurchaseOrder } from "@/lib/purchase-order-update";
import { isClosedOrder } from "@/lib/sales-order-convert";

/**
 * PR 10 (Track B): the current-data check for an Needs Approval draft that is neither a customer statement nor an automatic invoice
 * reminder (lib/email/approve-draft.ts handles those two itself): a quote, invoice, sales order, purchase order, delivery note, RFQ,
 * job or general draft that was saved for Approvals because no provider was connected when it was made.
 *
 * Inputs: the caller's session client, the company, the draft row and the environment (EMAIL_RECIPIENT_DOMAINS).
 * Output: { kind } (the ledger label to send under) or { status, error } (nothing may be sent).
 * Rules:
 *   - a chase step's draft is refused here: it keeps its own approve controls (#233 / 138); if that can't be checked, refused too;
 *   - the draft's record must still exist in this company (read through the caller's session, so row level security applies);
 *   - a sales order cancelled or closed since, or a purchase order or job cancelled since, sends nothing: the same rule as POST /api/email/send and /api/send-job;
 *   - every address on the draft must be the record's customer (supplier for a purchase order) address on file, one of the company's
 *     own people, or on EMAIL_RECIPIENT_DOMAINS: the same rule as POST /api/email/send. A customer known only by a name that two
 *     customer records share is ambiguous, so neither address counts. A general draft may only go to the team or the allowlist.
 * Must not change: this sends nothing and changes nothing; approve-draft runs it before the claim and again after it.
 */
export type QueuedDraft = { id: string; to_email: string; related_to_type: string; related_to_id: string | null };

/** A queued draft's "a@x, b@y" (or ";"-separated) address list, trimmed, in order. Each one is validated by the mailer's checkInput. */
export function draftRecipients(toEmail: string | null | undefined): string[] {
  return String(toEmail ?? "").split(/[,;]/).map((address) => address.trim()).filter(Boolean);
}
/** `final`: the document is cancelled, so sending it by hand is not offered either. */
export type QueuedDraftCheck = { kind: CompanyEmailKind } | { status: number; error: string; final?: true };

/** The ledger label for each draft type. `recordType` keeps the real type, so the label only names the send in the ledger's digest. */
export const QUEUED_DRAFT_KIND: Record<string, CompanyEmailKind> = {
  invoice: "invoice", quote: "quote", sales_order: "sales_order", purchase_order: "purchase_order", delivery_note: "delivery_note", rfq: "rfq", job: "job", general: "alert",
};

type Spec = { table: string; columns: string; party: "customer" | "supplier" };
const RECORD: Record<string, Spec> = {
  invoice: { table: "invoices", columns: "id, organization_id, customer", party: "customer" },
  quote: { table: "quotes", columns: "id, organization_id, customer", party: "customer" },
  sales_order: { table: "sales_orders", columns: "id, organization_id, customer, customer_id, status", party: "customer" },
  purchase_order: { table: "purchase_orders", columns: "id, organization_id, supplier, status", party: "supplier" },
  delivery_note: { table: "delivery_notes", columns: "id, organization_id, customer, customer_id, customer_email", party: "customer" },
  rfq: { table: "rfqs", columns: "id, organization_id, customer, email", party: "customer" },
  job: { table: "jobs", columns: "id, organization_id, customer, status, finished_at", party: "customer" },
};
const MISSING_TABLE = ["42P01", "PGRST205", "PGRST204"];
const lower = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");

export async function checkQueuedDraft(db: SupabaseClient, org: string, draft: QueuedDraft, env: Record<string, string | undefined>): Promise<QueuedDraftCheck> {
  const kind = QUEUED_DRAFT_KIND[draft.related_to_type];
  if (!kind) return { status: 400, error: "This kind of draft can't be sent from here. Send it from its own screen." };
  const chase = await db.from("chase_sends").select("id").eq("draft_history_id", draft.id).eq("organization_id", org).limit(1);
  if (chase.error ? !MISSING_TABLE.includes(chase.error.code) : (chase.data ?? []).length > 0) return { status: 409, error: "Use the chase approval controls for this reminder." };

  const recipients = draftRecipients(draft.to_email).map(lower);
  if (!recipients.length) return { status: 400, error: "This draft has no address. Edit it before sending." };
  const allowed = new Set<string>();
  const spec = RECORD[draft.related_to_type];
  if (spec) {
    if (!draft.related_to_id) return { status: 404, error: "The document this draft is for wasn't found." };
    const { data, error } = await db.from(spec.table).select(spec.columns).eq("id", draft.related_to_id).eq("organization_id", org).maybeSingle();
    const row = data as Record<string, unknown> | null;
    if (error || !row || row.organization_id !== org) return { status: 404, error: "The document this draft is for wasn't found." };
    if (kind === "sales_order" && isClosedOrder(row)) return { status: 409, error: "This sales order was cancelled or closed, so this can't be sent. Throw the draft away.", final: true };
    if (kind === "purchase_order" && isCancelledPurchaseOrder(row.status as string | null)) return { status: 409, error: "This purchase order was cancelled, so this can't be sent. Throw the draft away.", final: true };
    if (kind === "job" && isCancelledJob(row)) return { status: 409, error: "This job was cancelled, so this can't be sent. Throw the draft away.", final: true };
    for (const column of ["customer_email", "email"]) if (lower(row[column])) allowed.add(lower(row[column]));
    const partyTable = spec.party === "customer" ? "customers" : "suppliers";
    const name = String(row[spec.party] ?? "").trim();
    const { data: parties, error: partyError } = row.customer_id
      ? await db.from(partyTable).select("email").eq("organization_id", org).eq("id", String(row.customer_id)).limit(1)
      : await db.from(partyTable).select("email").eq("organization_id", org).eq("name", name || "\u0000none").limit(2);
    const matched = (partyError ? [] : parties ?? []) as Array<{ email?: unknown }>;
    if (row.customer_id || matched.length <= 1) for (const p of matched) if (lower(p.email)) allowed.add(lower(p.email));
  }
  const outside = () => recipients.filter((address) => !allowed.has(address) && !onRecipientAllowlist(address, env.EMAIL_RECIPIENT_DOMAINS));
  if (outside().length) {
    const { data: people } = await db.from("user_profiles").select("email, workshop_email").eq("organization_id", org);
    for (const p of (people ?? []) as Array<{ email?: unknown; workshop_email?: unknown }>) {
      if (lower(p.email)) allowed.add(lower(p.email));
      if (lower(p.workshop_email)) allowed.add(lower(p.workshop_email));
    }
  }
  if (outside().length) {
    const who = !spec ? "your team" : spec.party === "supplier" ? "the supplier's address on file or your team" : "the customer's address on file or your team";
    return { status: 409, error: `This draft can only be sent to ${who}. Edit the address, or update the record's e-mail first.` };
  }
  return { kind };
}
