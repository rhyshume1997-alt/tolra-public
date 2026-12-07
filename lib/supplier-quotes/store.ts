/**
 * Supplier quotes (Track F, proposal p194): every database read and write the quotes screen makes. Reads go through the person's own session
 * (row security: admin and office of the company); every change goes through record_supplier_quote, choose_supplier_quote,
 * link_supplier_quote_po or withdraw_supplier_quote. Nothing here writes a table directly.
 *
 * Inputs: a Supabase-shaped client (injected, so tests use a fake). Outputs: Loaded<T> / MutationResult values, never a throw.
 * Must not change: the function and argument names (the contract with p194); prices are sent exactly as the person typed them.
 */
import { fetchAll } from "@/lib/fetch-all";
import { QUOTE_COLUMNS, QUOTE_HINTS, QUOTE_LINE_COLUMNS, type SupplierQuote, type SupplierQuoteLine, rowToQuote, rowToQuoteLine } from "@/lib/supplier-quotes/quotes";
import { callRpc, type Db, type Loaded, type MutationResult, readFailure } from "@/lib/supplier-side/db";

export const READ_ERROR = "Supplier quotes can't be read right now.";
type Row = Record<string, unknown>;

/** Every supplier quote (with lines), oldest first. */
export async function loadQuotes(db: Db): Promise<Loaded<SupplierQuote[]>> {
  try {
    const { rows } = await fetchAll<Row>((from, to) => db.from("supplier_quotes").select(QUOTE_COLUMNS).order("recorded_at").order("id").range(from, to) as never);
    const ids = rows.map((r) => String(r.id));
    const lines = new Map<string, SupplierQuoteLine[]>();
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const { rows: lineRows } = await fetchAll<Row>((from, to) => db.from("supplier_quote_lines").select(QUOTE_LINE_COLUMNS).in("supplier_quote_id", chunk).order("line_no").order("id").range(from, to) as never);
      for (const row of lineRows) {
        const line = rowToQuoteLine(row);
        if (!line) return { status: "error", message: READ_ERROR };
        lines.set(String(row.supplier_quote_id), [...(lines.get(String(row.supplier_quote_id)) ?? []), line]);
      }
    }
    const quotes: SupplierQuote[] = [];
    for (const row of rows) {
      const quote = rowToQuote(row, (lines.get(String(row.id)) ?? []).sort((a, b) => a.lineNo - b.lineNo));
      if (!quote) return { status: "error", message: READ_ERROR };
      quotes.push(quote);
    }
    return { status: "ready", value: quotes };
  } catch (error) {
    return readFailure(error, READ_ERROR);
  }
}

export type RecordQuoteInput = {
  supplierName: string;
  supplierRef: string;
  quoteDate: string;
  validUntil: string | null;
  leadTimeDays: string;
  need: string;
  jobId: string | null;
  purchaseOrderId: string | null;
  lines: { description: string; qty: string; unitPrice: string }[];
  filedDocumentId: string | null;
  inboundEmailId?: string | null;
  inboundAttachmentId?: string | null;
  requestId: string;
};
export type QuoteAnswer = { supplier_quote_id: string; status: string; chosen_po_id?: string | null; repeat?: boolean };

export function recordQuote(db: Db, input: RecordQuoteInput): Promise<MutationResult<QuoteAnswer>> {
  const lead = input.leadTimeDays.trim();
  return callRpc<QuoteAnswer>(db, "record_supplier_quote", {
    p_supplier: null,
    p_supplier_name: input.supplierName.trim() || null,
    p_supplier_ref: input.supplierRef.trim() || null,
    p_quote_date: input.quoteDate,
    p_valid_until: input.validUntil || null,
    p_lead_time_days: /^[0-9]{1,3}$/.test(lead) ? Number(lead) : null,
    p_need: input.need.trim(),
    p_job: input.jobId || null,
    p_po: input.purchaseOrderId || null,
    p_lines: input.lines.map((l) => ({ description: l.description.trim(), qty: l.qty.trim(), unit_price: l.unitPrice.trim() })),
    p_filed_document: input.filedDocumentId || null,
    p_inbound_email: input.inboundEmailId || null,
    p_inbound_attachment: input.inboundAttachmentId || null,
    p_request_id: input.requestId,
  }, QUOTE_HINTS, "Couldn't save the quote. Nothing was changed; try again.");
}

export function chooseQuote(db: Db, quoteId: string): Promise<MutationResult<QuoteAnswer>> {
  return callRpc<QuoteAnswer>(db, "choose_supplier_quote", { p_quote: quoteId }, QUOTE_HINTS, "Couldn't choose the quote. Try again.");
}

export function linkQuotePo(db: Db, quoteId: string, purchaseOrderId: string): Promise<MutationResult<QuoteAnswer>> {
  return callRpc<QuoteAnswer>(db, "link_supplier_quote_po", { p_quote: quoteId, p_po: purchaseOrderId }, QUOTE_HINTS, "Couldn't link the purchase order to the quote. Try again.");
}

export function withdrawQuote(db: Db, quoteId: string, reason: string): Promise<MutationResult<QuoteAnswer>> {
  return callRpc<QuoteAnswer>(db, "withdraw_supplier_quote", { p_quote: quoteId, p_reason: reason.trim() }, QUOTE_HINTS, "Couldn't withdraw the quote. Try again.");
}
