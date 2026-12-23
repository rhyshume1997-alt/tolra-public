/**
 * Supplier bills (Track F, proposal p193): the 3-way match (bill against purchase order against goods received), as the bill screen shows it
 * before Save and after. Pure (no React, no I/O). The database works the flags out again on Save and on Approve (supplier_bill_flags in p193)
 * and its answer is what is stored; this copy exists so the person sees the same flags while typing.
 *
 * Inputs: the bill as typed (kind, net, VAT, lines), the purchase order's stored items, VAT switch and stored total (a lump-sum PO, items
 * '[]', is valued at its total_value), the goods booked in per PO line (p191, void receipts left out), the qty already on approved bills per
 * PO line, the value already billed on the PO (approved bills less approved credit notes) and, for a credit note that names a bill, the net
 * and VAT left to credit on that bill.
 * Outputs: each line's net, the PO's value, the flags in a fixed order, and whether Approve needs a reason.
 * Must not change: the rules and tolerances must stay those of p193's supplier_bill_flags (a unit price within 1% of the PO's and a line
 * within £1 of qty x the PO price; the bill within 1% of the PO's value; 1p on totals; 1p a line on VAT); money is worked in whole pence and
 * quantities in thousandths (BigInt), never floating point, so both sides agree to the penny.
 */
import type { StoredPoItem } from "@/lib/purchase-order-lines";

export type MatchFlag =
  | "no_po" | "no_line_match" | "not_on_po" | "no_receipt" | "qty_over_received" | "price_differs" | "over_po_total" | "total_differs" | "vat_differs"
  | "over_credited";
/** The fixed order flags are shown and stored in. */
export const MATCH_FLAGS: readonly MatchFlag[] = [
  "no_po", "no_line_match", "not_on_po", "no_receipt", "qty_over_received", "price_differs", "over_po_total", "total_differs", "vat_differs", "over_credited",
];
/** Every flag needs a reason to approve ("Approve anyway"), no_po too (a bill with no PO is never a one-click approve); no_line_match also
 *  needs the "approve without line match" tick. */
export const BLOCKING_FLAGS: readonly MatchFlag[] = MATCH_FLAGS;

/** A unit price may be this many percent off the PO's, and a line's net this many pence off qty x the PO price. */
export const PRICE_TOLERANCE_PCT = 1;
export const LINE_VALUE_TOLERANCE_PENCE = 100;
/** The bills on a PO (less its credit notes) may come to this many percent over the PO's value. */
export const PO_TOTAL_TOLERANCE_PCT = 1;

export const FLAG_LABELS: Readonly<Record<MatchFlag, string>> = {
  no_po: "No purchase order",
  no_line_match: "No lines matched to the PO lines",
  not_on_po: "A line isn't on the PO",
  no_receipt: "Nothing booked in on a billed line",
  qty_over_received: "Billed more than was booked in",
  price_differs: "Price differs from the PO (over 1% a unit or £1 a line)",
  over_po_total: "More than the PO's value (over 1%, counting bills already approved)",
  total_differs: "Net doesn't match the lines",
  vat_differs: "VAT differs from the PO's rate",
  over_credited: "Credits more than is left on the bill (net, VAT or total), or more qty than is billed on a PO line",
};

export type BillKind = "bill" | "credit";
export type BillLineInput = { poLine: number | null; qty: string; unitPrice: string };
export type MatchInput = {
  kind: BillKind;
  hasPo: boolean;
  poItems: readonly StoredPoItem[] | null | undefined;
  poVatEnabled: boolean;
  /** purchase_orders.total_value: the PO's value when it has no described lines (an imported lump-sum PO). */
  poTotalValue?: string | number | null;
  /** Goods booked in per PO line index (void receipts left out). */
  received: ReadonlyMap<number, number>;
  /** Qty on bills already approved for this PO less approved credit notes, per PO line index (not counting this bill). */
  billedBefore: ReadonlyMap<number, number>;
  /** Pence already billed on this PO: approved bills less approved credit notes (not counting this one). */
  billedValuePence: bigint;
  /** A credit note naming a bill: the net and VAT pence left to credit on that bill (0 when it is no longer live). Null otherwise. */
  creditRoom: { netPence: bigint; vatPence: bigint } | null;
  net: string;
  vat: string;
  lines: readonly BillLineInput[];
};

const MONEY = /^[0-9]{1,8}(\.[0-9]{1,2})?$/;
const QTY = /^[0-9]{1,7}(\.[0-9]{1,3})?$/;
const PRICE = /^[0-9]{1,8}(\.[0-9]{1,4})?$/;

/** A decimal string as a whole number of 10^-scale units, or null when it is not one (no rounding: too many places is null). */
export function toUnits(value: string | number | null | undefined, scale: number): bigint | null {
  const text = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : String(value ?? "").trim();
  const m = /^(-?)([0-9]+)(?:\.([0-9]+))?$/.exec(text);
  if (!m || (m[3]?.length ?? 0) > scale) return null;
  const units = BigInt(m[2] + (m[3] ?? "").padEnd(scale, "0"));
  return m[1] ? -units : units;
}

const abs = (v: bigint) => (v < BigInt(0) ? -v : v);
/** Integer division rounding half away from zero (as Postgres round() on numeric). */
function divRound(numerator: bigint, divisor: bigint): bigint {
  const q = abs(numerator) / divisor;
  const r = abs(numerator) % divisor;
  const rounded = r * BigInt(2) >= divisor ? q + BigInt(1) : q;
  return numerator < BigInt(0) ? -rounded : rounded;
}

/** The line's net in pence: qty × unit price, rounded to the penny (as p193's supplier_bill_lines_net), or null when either is not valid. */
export function lineNetPence(qty: string, unitPrice: string): bigint | null {
  if (!QTY.test(qty.trim()) || !PRICE.test(unitPrice.trim())) return null;
  const q = toUnits(qty, 3);
  const p = toUnits(unitPrice, 4);
  if (q === null || p === null) return null;
  return divRound(q * p, BigInt(100000));
}

export const penceToPounds = (pence: bigint) => `${pence < BigInt(0) ? "-" : ""}${abs(pence) / BigInt(100)}.${String(abs(pence) % BigInt(100)).padStart(2, "0")}`;

/** The PO line's unit price in millionths, as p193 reads it (a number of up to 6 places), or null. */
function poPrice(item: StoredPoItem | undefined): bigint | null {
  const raw = item?.unit_price as unknown;
  const text = typeof raw === "number" || typeof raw === "string" ? String(raw) : "";
  return /^-?[0-9]{1,10}(\.[0-9]{1,6})?$/.test(text) ? toUnits(text, 6) : null;
}

/** The PO line's VAT rate in hundredths of a percent: 0 when VAT is off on the PO or the line is exempt; its vat_pct; else 20%. */
function poRate(item: StoredPoItem | undefined, vatEnabled: boolean): bigint {
  const exempt = (item?.vat_exempt as unknown) === true || (item?.vat_exempt as unknown) === "true";
  if (!vatEnabled || exempt) return BigInt(0);
  const raw = item?.vat_pct as unknown;
  const text = typeof raw === "number" || typeof raw === "string" ? String(raw) : "";
  return /^[0-9]{1,3}(\.[0-9]{1,2})?$/.test(text) ? (toUnits(text, 2) as bigint) : BigInt(2000);
}

/** The PO line's qty in thousandths, as p191's goods_in_line_qty reads it: a number of up to 6 places, rounded to 3; anything else is 1. */
function poQty(item: StoredPoItem | undefined): bigint {
  const raw = item?.qty as unknown;
  const text = typeof raw === "number" || typeof raw === "string" ? String(raw) : "";
  return /^[0-9]{1,10}(\.[0-9]{1,6})?$/.test(text) ? divRound(toUnits(text, 6) as bigint, BigInt(1000)) : BigInt(1000);
}

const described = (item: StoredPoItem | undefined) => typeof item?.description === "string" && item.description.trim().length > 0;

/** qty (thousandths) x price (millionths), in pence to the penny. */
const valuePence = (qty: bigint, price: bigint) => divRound(qty * price, BigInt(10000000));

const describedLines = (items: readonly StoredPoItem[] | null | undefined) => (Array.isArray(items) ? items : []).slice(0, 50).filter(described);

/** purchase_orders.total_value in pence (rounded half away from zero, as Postgres round(total_value, 2)), or 0 when it isn't a number. */
function totalValuePence(value: string | number | null | undefined): bigint {
  const text = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : String(value ?? "").trim();
  const units = /^-?[0-9]{1,12}(\.[0-9]{1,6})?$/.test(text) ? toUnits(text, 6) : null;
  return units === null ? BigInt(0) : divRound(units, BigInt(10000));
}

/**
 * The PO's value in pence: each described line (first 50) qty x price, to the penny (an unreadable price counts 0), and its VAT numerator.
 * A PO with no described lines (an imported lump sum, items '[]') is valued at its stored total, at the standard 20% when its VAT is on.
 */
export function poValue(items: readonly StoredPoItem[] | null | undefined, vatEnabled: boolean, totalValue?: string | number | null): { netPence: bigint; vatNumerator: bigint } {
  const lines = describedLines(items);
  if (!lines.length) {
    const netPence = totalValuePence(totalValue);
    return { netPence, vatNumerator: netPence * poRate(undefined, vatEnabled) };
  }
  let netPence = BigInt(0);
  let vatNumerator = BigInt(0);
  lines.forEach((item) => {
    const net = valuePence(poQty(item), poPrice(item) ?? BigInt(0));
    netPence += net;
    vatNumerator += net * poRate(item, vatEnabled);
  });
  return { netPence, vatNumerator };
}

/**
 * The VAT rate (hundredths of a percent) a line NOT on the PO (carriage, extras) is checked at: 0 when the PO's VAT is off; the PO's rate
 * when its lines share one (a lump-sum PO: the standard 20%); null when its lines have different rates, so the bill's own rate stands for it.
 */
export function unlinkedLineRate(items: readonly StoredPoItem[] | null | undefined, vatEnabled: boolean): bigint | null {
  if (!vatEnabled) return BigInt(0);
  const rates = new Set(describedLines(items).map((item) => poRate(item, true)));
  if (!rates.size) return poRate(undefined, true);
  return rates.size === 1 ? [...rates][0] : null;
}

/** Whether the typed figures can be sent (the same shape rules as enter_supplier_bill). */
export function figuresProblem(input: Pick<MatchInput, "net" | "vat" | "lines">, total: string): string | null {
  if (!MONEY.test(input.net.trim()) || !MONEY.test(input.vat.trim()) || !MONEY.test(total.trim())) return "Amounts must be 0 or more, in pounds and pence.";
  if ((toUnits(input.net, 2) as bigint) + (toUnits(input.vat, 2) as bigint) !== toUnits(total, 2)) return "The total must be the net plus the VAT.";
  if (input.lines.length > 100) return "Up to 100 lines.";
  for (const line of input.lines) {
    if (!QTY.test(line.qty.trim()) || (toUnits(line.qty, 3) as bigint) <= BigInt(0)) return "Each quantity must be more than 0 (up to 3 decimal places).";
    if (!PRICE.test(line.unitPrice.trim())) return "Each unit price must be 0 or more (up to 4 decimal places).";
  }
  const seen = input.lines.map((l) => l.poLine).filter((l): l is number => l !== null);
  if (new Set(seen).size !== seen.length) return "A purchase order line can only be billed once on one bill.";
  return null;
}

/** The match flags for these figures, in the fixed order. Assumes figuresProblem passed (an unreadable line is skipped). */
export function matchFlags(input: MatchInput): MatchFlag[] {
  const flags = new Set<MatchFlag>();
  const nets = input.lines.map((l) => lineNetPence(l.qty, l.unitPrice));
  const sum = nets.reduce<bigint>((a, n) => a + (n ?? BigInt(0)), BigInt(0));
  const net = toUnits(input.net, 2);
  const vat = toUnits(input.vat, 2);
  // A credit note naming neither a PO nor a bill has nothing to be checked against (as supplier_bill_flags in p193): no_po.
  if (input.kind === "credit" && !input.hasPo && !input.creditRoom) flags.add("no_po");
  if (input.kind === "bill") {
    if (!input.hasPo) flags.add("no_po");
    else {
      const po = poValue(input.poItems, input.poVatEnabled, input.poTotalValue);
      const otherRate = unlinkedLineRate(input.poItems, input.poVatEnabled);
      // No line matched to a PO line (none at all, or all unlinked): approve only with the "approve without line match" tick.
      if (!input.lines.some((l) => l.poLine !== null)) flags.add("no_line_match");
      let vatNumerator = BigInt(0);
      let vatOk = true;
      input.lines.forEach((line, i) => {
        const lineNet = nets[i];
        if (line.poLine === null) {
          flags.add("not_on_po");
          // Its VAT is still checked: at the PO's rate (0 with the PO's VAT off), or, when the PO's lines differ, the bill's own.
          if (lineNet === null || otherRate === null) vatOk = false;
          else vatNumerator += lineNet * otherRate;
          return;
        }
        if (lineNet === null) {
          vatOk = false;
          return;
        }
        const item = Array.isArray(input.poItems) ? input.poItems[line.poLine] : undefined;
        const qty = toUnits(line.qty, 3) as bigint;
        const received = toUnits((input.received.get(line.poLine) ?? 0).toFixed(3), 3) as bigint;
        // "Billed" is read as at least zero: an approved-anyway credit can take a line's billed qty below it, which must not widen what is left.
        const billedRaw = toUnits((input.billedBefore.get(line.poLine) ?? 0).toFixed(3), 3) as bigint;
        const billed = billedRaw > BigInt(0) ? billedRaw : BigInt(0);
        if (received === BigInt(0)) flags.add("no_receipt");
        else if (qty > received - billed) flags.add("qty_over_received");
        const want = poPrice(item);
        const have = (toUnits(line.unitPrice, 4) as bigint) * BigInt(100);
        if (want === null || abs(have - want) * BigInt(100) > abs(want) * BigInt(PRICE_TOLERANCE_PCT)
            || abs(lineNet - valuePence(qty, want)) > BigInt(LINE_VALUE_TOLERANCE_PENCE)) flags.add("price_differs");
        vatNumerator += lineNet * poRate(item, input.poVatEnabled);
      });
      // Billed value is read as at least zero (as the quantity above): credit notes whose bill was voided can't widen the PO's value.
      const billedValue = input.billedValuePence > BigInt(0) ? input.billedValuePence : BigInt(0);
      if (net !== null && (net + billedValue) * BigInt(100) > po.netPence * BigInt(100 + PO_TOTAL_TOLERANCE_PCT)) flags.add("over_po_total");
      if (vat !== null) {
        // With lines: the PO's rate on each line, 1p a line for suppliers who round line by line. Without: the PO's own VAT share, 1p.
        if (input.lines.length && vatOk && abs(vat - divRound(vatNumerator, BigInt(10000))) > BigInt(input.lines.length)) flags.add("vat_differs");
        if (!input.lines.length && net !== null) {
          const expected = po.netPence > BigInt(0) ? divRound(net * po.vatNumerator, po.netPence * BigInt(10000)) : BigInt(0);
          if (abs(vat - expected) > BigInt(1)) flags.add("vat_differs");
        }
      }
    }
  }
  if (input.lines.length && net !== null && abs(net - sum) > BigInt(1)) flags.add("total_differs");
  // A credit note naming a bill: no more than is left on it, on the net, the VAT and the total each.
  if (input.kind === "credit" && input.creditRoom && net !== null && vat !== null
      && (net > input.creditRoom.netPence || vat > input.creditRoom.vatPence || net + vat > input.creditRoom.netPence + input.creditRoom.vatPence)) {
    flags.add("over_credited");
  }
  // A credit note's lines on PO lines: no more qty back than is billed on that line (approved bills less approved credit notes), so
  // "billed" does not go below zero, unless a person approved it anyway; the bill check above reads billed as at least zero.
  if (input.kind === "credit" && input.hasPo) {
    input.lines.forEach((line) => {
      const qty = line.poLine === null ? null : toUnits(line.qty, 3);
      if (line.poLine === null || qty === null) return;
      const billed = toUnits((input.billedBefore.get(line.poLine) ?? 0).toFixed(3), 3) as bigint;
      if (qty > billed) flags.add("over_credited");
    });
  }
  // A credit note on a PO: no more net than the PO has approved (approved bills less approved credit notes), named bill or not, so a
  // credit with no lines and no named bill (500 on a 100 PO) is still flagged.
  if (input.kind === "credit" && input.hasPo && net !== null && net > input.billedValuePence) flags.add("over_credited");
  return MATCH_FLAGS.filter((f) => flags.has(f));
}

/** PO against bill, for the person to see before approving without a line match: the PO's value, what is already billed on it (approved bills
 * less approved credit notes), this bill's net, and what that leaves on the PO (negative: over the PO). Null when the net isn't valid. */
export function poComparison(items: readonly StoredPoItem[] | null | undefined, vatEnabled: boolean, billedValuePence: bigint, net: string,
  totalValue?: string | number | null): { poNet: string; billedBefore: string; thisBill: string; left: string } | null {
  const bill = toUnits(net.trim(), 2);
  if (bill === null) return null;
  const po = poValue(items, vatEnabled, totalValue).netPence;
  const billed = billedValuePence > BigInt(0) ? billedValuePence : BigInt(0);
  return { poNet: penceToPounds(po), billedBefore: penceToPounds(billed), thisBill: penceToPounds(bill), left: penceToPounds(po - billed - bill) };
}

export function needsReason(flags: readonly string[]): boolean {
  return flags.some((f) => (BLOCKING_FLAGS as readonly string[]).includes(f));
}
