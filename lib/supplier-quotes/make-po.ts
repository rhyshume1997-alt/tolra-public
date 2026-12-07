/**
 * "Make PO from this quote" (Track F, proposal p194): saves a DRAFT purchase order from a chosen supplier quote through today's purchase order
 * path (the same line parsing and idempotent create as the New purchase order form), then links it to the quote. The draft still has to be
 * checked and issued by a person on the Purchase orders page; nothing is sent to the supplier here.
 *
 * Inputs: the quote, the company's VAT choice, a request id for this press, and the database steps (injected, so tests use fakes).
 * Outputs: the new PO's ref and id, and whether the quote link was saved (a failed link can be retried with the same PO).
 * Must not change: prices are the supplier's own, copied from the quote lines exactly; status is always "draft"; one PO per press (the
 * request id is re-sent on a retry, so a retry never makes a second PO); an expired quote needs the person's "make it anyway" first, and the
 * draft's notes say the quote had expired.
 */
import { parsePoLinesForSave, type PoLineDraft } from "@/lib/purchase-order-lines";
import { type SupplierQuote, quoteExpired } from "@/lib/supplier-quotes/quotes";
import type { MutationResult } from "@/lib/supplier-side/db";
import type { VatChoice } from "@/lib/vat";

export type MakePoSteps = {
  /** Today's idempotent create (createPurchaseOrderWithIdempotency with allocateNumber("PO")). */
  createPo: (header: Record<string, unknown>, requestId: string) => Promise<{ poRef: string }>;
  /** The id of the PO with this ref, read under the person's session. */
  findPoId: (poRef: string) => Promise<string | null>;
  link: (quoteId: string, poId: string) => Promise<MutationResult<unknown>>;
  /** Migration 124 is applied (purchase_orders.job_id exists). */
  has124: boolean;
  today: string;
};

export type MakePoResult = { ok: true; poRef: string; poId: string; linked: boolean; linkMessage?: string } | { ok: false; message: string; expired?: true };

/** The draft PO's header for this quote. Pure. Throws a ValidationError (from parsePoLinesForSave) when a line can't go on a PO. */
export function draftPoHeader(quote: SupplierQuote, vat: { registered: boolean; choice: VatChoice }, has124: boolean, today: string): Record<string, unknown> {
  const drafts: PoLineDraft[] = quote.lines.map((l, i) => ({ key: i + 1, description: l.description, qty: l.qty, unitPrice: l.unitPrice }));
  const parsed = parsePoLinesForSave(drafts, vat.choice);
  return {
    supplier: quote.supplierName,
    order_date: today,
    expected_delivery: null,
    items: parsed.storedItems,
    total_value: parsed.subtotal,
    vat_enabled: vat.registered,
    status: "draft",
    notes: `From supplier quote${quote.supplierRef ? ` ${quote.supplierRef}` : ""}${quoteExpired(quote, today) ? ` (expired ${quote.validUntil}: check the prices with the supplier)` : ""}: ${quote.need}`.slice(0, 1000),
    ...(has124 && quote.jobId ? { quote_id: null, job_id: quote.jobId } : {}),
  };
}

/** acceptExpired: the person has confirmed making a draft from a quote past its valid-until date. Without it an expired quote is refused. */
export async function makeDraftPoFromQuote(steps: MakePoSteps, quote: SupplierQuote, vat: { registered: boolean; choice: VatChoice }, requestId: string,
  options: { acceptExpired?: boolean } = {}): Promise<MakePoResult> {
  if (quote.status === "withdrawn") return { ok: false, message: "This quote is withdrawn." };
  if (quote.chosenPoId) return { ok: false, message: "This quote already has its purchase order." };
  if (quoteExpired(quote, steps.today) && !options.acceptExpired) {
    return { ok: false, expired: true, message: `This quote expired on ${quote.validUntil}: the supplier may not hold these prices. Confirm to make the draft anyway.` };
  }
  let header: Record<string, unknown>;
  try {
    header = draftPoHeader(quote, vat, steps.has124, steps.today);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "A line on this quote can't go on a purchase order." };
  }
  let poRef: string;
  try {
    poRef = (await steps.createPo(header, requestId)).poRef;
  } catch {
    return { ok: false, message: "Couldn't save the purchase order. Nothing was changed; try again." };
  }
  const poId = poRef ? await steps.findPoId(poRef).catch(() => null) : null;
  if (!poId) return { ok: false, message: `Purchase order ${poRef || ""} was saved as a draft, but it couldn't be found to link to the quote. Open Purchase orders to check it.` };
  const linked = await steps.link(quote.id, poId);
  return linked.ok ? { ok: true, poRef, poId, linked: true } : { ok: true, poRef, poId, linked: false, linkMessage: linked.message };
}
