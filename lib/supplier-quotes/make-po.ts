/**
 * "Make PO from this quote" (Track F, proposal p194): saves a DRAFT purchase order from a chosen supplier quote through today's purchase order
 * path (the same line parsing and idempotent create as the New purchase order form), then links it to the quote. The draft still has to be
 * checked and issued by a person on the Purchase orders page; nothing is sent to the supplier here.
 *
 * Inputs: the quote, the company's VAT choice, a request id for this press, and the database steps (injected, so tests use fakes).
 * Outputs: the new PO's ref and id, and whether the quote link was saved (a failed link can be retried with the same PO).
 * Must not change: prices are the supplier's own, copied from the quote lines exactly; status is always "draft"; one PO per press (the
 * request id is re-sent on a retry, so a retry never makes a second PO, and a retry after a failed link only links the PO already made); an
 * expired quote needs the person's "make it anyway" first, and the draft's notes say the quote had expired. A purchase order holds unit prices
 * to the penny (it prints, edits and checks them to 2 places), so a quote line priced to more than 2 places is refused with its line named:
 * the person sets that price on Purchase orders. A price is never rounded here.
 */
import { parsePoLinesForSave, type PoLineDraft } from "@/lib/purchase-order-lines";
import { type SupplierQuote, quoteExpired } from "@/lib/supplier-quotes/quotes";
import { toUnits } from "@/lib/supplier-bills/match";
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

/**
 * Why this quote's prices can't go on a purchase order as they are, or null. A PO holds unit prices to the penny, so a line priced to more
 * than 2 places (£0.0255, £0.004) is named and left to the person: copying it would print a different price from the line's total.
 */
export function poPriceProblem(quote: Pick<SupplierQuote, "lines">): string | null {
  const index = quote.lines.findIndex((l) => {
    const tenThousandths = toUnits(l.unitPrice.trim(), 4);
    return tenThousandths === null || tenThousandths % BigInt(100) !== BigInt(0);
  });
  if (index < 0) return null;
  const line = quote.lines[index];
  return `Line ${index + 1} (${line.description.trim() || "no description"}) is priced at £${line.unitPrice} a unit, to more than 2 decimal places. `
    + "A purchase order holds prices to the penny, so this quote can't be copied: raise the PO on Purchase orders and set that price yourself.";
}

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
/**
 * acceptExpired: the person has confirmed making a draft from a quote past its valid-until date. madePo: the PO an earlier press made whose link
 * to the quote failed; this press only links it (never a second PO, even where the create path ignores the request id).
 */
export async function makeDraftPoFromQuote(steps: MakePoSteps, quote: SupplierQuote, vat: { registered: boolean; choice: VatChoice }, requestId: string,
  options: { acceptExpired?: boolean; madePo?: { poRef: string; poId: string } | null } = {}): Promise<MakePoResult> {
  if (quote.status === "withdrawn") return { ok: false, message: "This quote is withdrawn." };
  if (quote.chosenPoId) return { ok: false, message: "This quote already has its purchase order." };
  if (options.madePo) {
    const relinked = await steps.link(quote.id, options.madePo.poId);
    return relinked.ok ? { ok: true, ...options.madePo, linked: true } : { ok: true, ...options.madePo, linked: false, linkMessage: relinked.message };
  }
  const priceProblem = poPriceProblem(quote);
  if (priceProblem) return { ok: false, message: priceProblem };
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
