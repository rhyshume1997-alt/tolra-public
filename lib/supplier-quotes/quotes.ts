/**
 * Supplier quotes (Track F, proposal p194): the quote as the screen uses it, the side-by-side comparison, and the plain-words sentence for each
 * database hint. Pure (no React, no I/O).
 *
 * Inputs: supplier_quotes and supplier_quote_lines rows as read. Outputs: SupplierQuote values; quotes grouped by the need they answer, each with
 * its total, cost per unit, lead time and whether it is still valid, cheapest per unit first (so 1,000 bolts at 10p beat 500 at 15p, though
 * their total is more). The comparison only shows the suppliers' own prices: it never sets one.
 * Must not change: money is summed in whole pence (BigInt); a row that does not look like a quote is never guessed into one.
 */
import { penceToPounds, toUnits } from "@/lib/supplier-bills/match";

export type QuoteStatus = "open" | "chosen" | "withdrawn";
export type SupplierQuoteLine = { id: string; lineNo: number; description: string; qty: string; unitPrice: string; net: string };
export type SupplierQuote = {
  id: string;
  supplierId: string | null;
  supplierName: string;
  supplierRef: string | null;
  quoteDate: string;
  validUntil: string | null;
  leadTimeDays: number | null;
  need: string;
  jobId: string | null;
  forPurchaseOrderId: string | null;
  filedDocumentId: string | null;
  inboundEmailId: string | null;
  status: QuoteStatus;
  chosenPoId: string | null;
  recordedAt: string;
  withdrawReason: string | null;
  lines: SupplierQuoteLine[];
};

export const QUOTE_COLUMNS = "id, supplier_id, supplier_name, supplier_ref, quote_date, valid_until, lead_time_days, need, job_id, for_purchase_order_id, filed_document_id, inbound_email_id, status, chosen_po_id, recorded_at, withdraw_reason";
export const QUOTE_LINE_COLUMNS = "id, supplier_quote_id, line_no, description, qty, unit_price, net";

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

export function rowToQuoteLine(row: Row | null | undefined): SupplierQuoteLine | null {
  if (!row || typeof row.id !== "string" || typeof row.line_no !== "number") return null;
  const net = toUnits(String(row.net ?? ""), 2);
  if (net === null) return null;
  return { id: row.id, lineNo: row.line_no, description: String(row.description ?? ""), qty: String(row.qty ?? ""), unitPrice: String(row.unit_price ?? ""), net: penceToPounds(net) };
}

export function rowToQuote(row: Row | null | undefined, lines: SupplierQuoteLine[]): SupplierQuote | null {
  if (!row || typeof row.id !== "string" || typeof row.supplier_name !== "string" || typeof row.need !== "string" || typeof row.quote_date !== "string" || typeof row.recorded_at !== "string") return null;
  if (row.status !== "open" && row.status !== "chosen" && row.status !== "withdrawn") return null;
  return {
    id: row.id, supplierId: str(row.supplier_id), supplierName: row.supplier_name, supplierRef: str(row.supplier_ref), quoteDate: row.quote_date,
    validUntil: str(row.valid_until), leadTimeDays: typeof row.lead_time_days === "number" ? row.lead_time_days : null, need: row.need, jobId: str(row.job_id),
    forPurchaseOrderId: str(row.for_purchase_order_id), filedDocumentId: str(row.filed_document_id), inboundEmailId: str(row.inbound_email_id), status: row.status,
    chosenPoId: str(row.chosen_po_id), recordedAt: row.recorded_at, withdrawReason: str(row.withdraw_reason), lines,
  };
}

/** The quote's total (ex VAT) in pence: the sum of its line nets. */
export function quoteTotalPence(quote: Pick<SupplierQuote, "lines">): bigint {
  return quote.lines.reduce((a, l) => a + (toUnits(l.net, 2) ?? BigInt(0)), BigInt(0));
}

/** Two quotes answer the same need when their need text matches, ignoring case and spaces. */
export const needKey = (need: string) => need.trim().replace(/\s+/g, " ").toLowerCase();

/** Whether the quote's valid-until date is before today. */
export const quoteExpired = (quote: Pick<SupplierQuote, "validUntil">, today: string) => Boolean(quote.validUntil && quote.validUntil < today);

/** The qty of the quote's main line, in thousandths: its largest qty (the goods; carriage and extras are usually 1). Null with no usable line. */
export function mainQtyThousandths(quote: Pick<SupplierQuote, "lines">): bigint | null {
  let best: bigint | null = null;
  for (const l of quote.lines) {
    const qty = toUnits(l.qty, 3);
    if (qty !== null && qty > BigInt(0) && (best === null || qty > best)) best = qty;
  }
  return best;
}

/** What one unit of the main line costs with everything else on the quote spread over it: total / main qty, as "0.1000" (pounds, 4 places). */
export function unitCost(quote: Pick<SupplierQuote, "lines">): string | null {
  const qty = mainQtyThousandths(quote);
  if (qty === null) return null;
  const n = quoteTotalPence(quote) * BigInt(100000);
  const tenThousandths = (n * BigInt(2) + qty) / (qty * BigInt(2));
  return `${tenThousandths / BigInt(10000)}.${String(tenThousandths % BigInt(10000)).padStart(4, "0")}`;
}

/** a's cost per unit against b's, exactly (cross-multiplied): negative when a is cheaper per unit. A quote with no usable qty goes last. */
function byUnitCost(a: SupplierQuote, b: SupplierQuote): number {
  const qa = mainQtyThousandths(a);
  const qb = mainQtyThousandths(b);
  if (qa === null || qb === null) return Number(qa === null) - Number(qb === null);
  const left = quoteTotalPence(a) * qb;
  const right = quoteTotalPence(b) * qa;
  return left < right ? -1 : left > right ? 1 : 0;
}

export type ComparedQuote = { quote: SupplierQuote; total: string; unitCost: string | null; expired: boolean; cheapest: boolean; fastest: boolean };
/** qtyDiffers: the live quotes quote different quantities, so their totals are not like for like (the badge compares cost per unit). */
export type NeedGroup = { need: string; quotes: ComparedQuote[]; qtyDiffers: boolean };

/** Quotes (not withdrawn) grouped by need, newest need first; within a need, cheapest per unit first, then the shorter lead time. */
export function compareQuotes(quotes: readonly SupplierQuote[], today: string): NeedGroup[] {
  const groups = new Map<string, SupplierQuote[]>();
  for (const q of quotes) if (q.status !== "withdrawn") groups.set(needKey(q.need), [...(groups.get(needKey(q.need)) ?? []), q]);
  return [...groups.values()].map((list) => {
    const live = list.filter((q) => !quoteExpired(q, today) && mainQtyThousandths(q) !== null);
    const best = live.length ? live.reduce((m, q) => (byUnitCost(q, m) < 0 ? q : m), live[0]) : null;
    const leads = live.map((q) => q.leadTimeDays).filter((d): d is number => d !== null);
    const fastestLead = leads.length ? Math.min(...leads) : null;
    const qtys = new Set(live.map((q) => String(mainQtyThousandths(q))));
    const compared = list.map((quote) => {
      const expired = quoteExpired(quote, today);
      return {
        quote, total: penceToPounds(quoteTotalPence(quote)), unitCost: unitCost(quote), expired,
        cheapest: !expired && best !== null && live.includes(quote) && byUnitCost(quote, best) === 0 && live.length > 1,
        fastest: !expired && fastestLead !== null && quote.leadTimeDays === fastestLead && leads.length > 1,
      };
    }).sort((a, b) => Number(a.expired) - Number(b.expired) || byUnitCost(a.quote, b.quote) || (a.quote.leadTimeDays ?? 9999) - (b.quote.leadTimeDays ?? 9999));
    return { need: list[0].need, quotes: compared, qtyDiffers: qtys.size > 1, latest: list.reduce((m, q) => (q.recordedAt > m ? q.recordedAt : m), "") };
  }).sort((a, b) => b.latest.localeCompare(a.latest)).map(({ need, quotes, qtyDiffers }) => ({ need, quotes, qtyDiffers }));
}

export const QUOTE_HINTS: Readonly<Record<string, string>> = {
  request_reused: "Something went wrong with that request. Refresh and try again.",
  bad_supplier: "Enter the supplier.",
  bad_ref: "The supplier's quote number is too long (100 characters at most).",
  bad_need: "Say what the quote is for (300 characters at most).",
  bad_date: "Check the dates: the quote date must be within the last year, and valid until on or after it.",
  bad_lead_time: "Lead time is 0 to 365 days.",
  bad_job: "That job wasn't found.",
  bad_po: "That purchase order wasn't found (or is cancelled).",
  bad_lines: "Add 1 to 50 lines, each with a description.",
  bad_qty: "Each quantity must be more than 0 (up to 3 decimal places).",
  bad_price: "Each unit price must be 0 or more (up to 4 decimal places).",
  bad_file: "The file must be a filed supplier quote.",
  bad_email: "That email isn't one of your company's.",
  bad_attachment: "That email attachment isn't linked to its email. Open the quote from the email again.",
  wrong_state: "This quote has already been dealt with. Refresh to see it.",
  bad_reason: "Give a reason (3 to 500 characters).",
};
