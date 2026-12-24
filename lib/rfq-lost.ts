/**
 * BOUNDARY (module 3, Quotes / RFQ / Sales Orders): "Mark as lost" on an RFQ with no quote, and "Put back".
 * Inputs: the RFQ as the person saw it (its status and when it was last changed) and their own signed-in client.
 * Outputs: rfqs.status 'lost', or 'new' again, with the row the database returned; or why nothing was saved.
 * Must not change: only a row that is still as the person saw it is written (never a blind update), no e-mail is ever sent, nothing
 * else on the RFQ is touched, and an RFQ with a quote is left alone: its quote says where it stands (lib/rfq-stage rfqStage).
 * Who may: whoever may already edit RFQs under the database's own row rules (admin and office, 006 / 131). Anyone else's update
 * matches no row, so it reads as not saved.
 */
import { canMoveRfq } from "@/lib/rfq-edit";
import { type LinkedQuote, rfqStage } from "@/lib/rfq-stage";

/** Outstanding with no quote, and a status this version knows (the same rule as "Move to"): it can be marked as lost. */
export const canMarkLost = (rfq: { status: string }, quote: LinkedQuote | undefined) => !quote && canMoveRfq(rfq.status, quote);
/** Marked as lost by hand, with no quote since: it can be put back. */
export const canPutBack = (rfq: { status: string }, quote: LinkedQuote | undefined) => !quote && rfqStage(rfq, quote) === "lost";

export type SeenRfq = {
  id: string;
  status: string;
  /** rfqs.status (may be blank, shown as New) and rfqs.updated_at as read. Missing after a change made on this screen: `status` alone is then checked. */
  stored?: { status: string | null; updatedAt?: string };
};
export type RfqMove = "lost" | "new";
export type RfqMoveResult = { saved: true; status: RfqMove; updatedAt?: string } | { saved: false; reason: "quoted" | "changed" };

type Answer = { data: unknown[] | null; error: unknown };
type Filter = PromiseLike<Answer> & {
  eq: (column: string, value: string) => Filter;
  is: (column: string, value: null) => Filter;
  limit: (count: number) => Filter;
  select: (columns: string) => Filter;
};
/** The part of the signed-in Supabase client this uses. */
export type RfqLostDb = {
  from: (table: string) => { select: (columns: string) => Filter; update: (values: { status: RfqMove }) => Filter };
};

/** Marks the RFQ as lost, or puts a lost one back to New. Throws the database's error (for friendlyError); a refusal is an answer. */
export async function moveRfq(db: RfqLostDb, rfq: SeenRfq, to: RfqMove): Promise<RfqMoveResult> {
  // Never from the wrong place: only an outstanding RFQ is lost, only a lost one goes back.
  if (!(to === "lost" ? canMarkLost(rfq, undefined) : canPutBack(rfq, undefined))) return { saved: false, reason: "changed" };
  const quotes = await db.from("quotes").select("id").eq("rfq_id", rfq.id).limit(1);
  if (quotes.error) throw quotes.error;
  if (quotes.data?.length) return { saved: false, reason: "quoted" };
  // Exactly the stored status, never .or("status.eq.new,status.is.null"): the database's API applies an "or" to the returned row as
  // well, whose status has just changed, so a saved change would come back empty and read as not saved.
  const stored = rfq.stored ? rfq.stored.status : rfq.status;
  let update = db.from("rfqs").update({ status: to }).eq("id", rfq.id);
  update = stored === null ? update.is("status", null) : update.eq("status", stored);
  if (rfq.stored?.updatedAt) update = update.eq("updated_at", rfq.stored.updatedAt);
  const { data, error } = await update.select("id, status, updated_at");
  if (error) throw error;
  type Row = { status?: unknown; updated_at?: unknown } | undefined;
  let row = data?.[0] as Row;
  if (!row) {
    // Nothing matched. It may already be there: the answer to the first press was lost, and this is the second. That is saved, not refused.
    const now = await db.from("rfqs").select("id, status, updated_at").eq("id", rfq.id).limit(1);
    if (now.error) throw now.error;
    row = now.data?.[0] as Row;
  }
  if (!row || row.status !== to) return { saved: false, reason: "changed" };
  return { saved: true, status: to, updatedAt: typeof row.updated_at === "string" ? row.updated_at : undefined };
}

/** What the person is told: saved, or plainly that it wasn't and why. */
export function rfqMoveWords(result: RfqMoveResult, to: RfqMove, customer: string): string {
  const who = customer.trim() || "This RFQ";
  if (result.saved) return to === "lost" ? `${who}: marked as lost. It's under Lost if you need it back.` : `${who}: put back. It's under Outstanding as New.`;
  const why = result.reason === "quoted" ? "This RFQ has a quote now, so the quote says where it stands." : "This RFQ was changed or removed since your list loaded.";
  return `Not saved. ${why} The list has been refreshed.`;
}
