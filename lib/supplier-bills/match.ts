/**
 * Supplier bills (Track F, proposal p193): the 3-way match (bill against purchase order against goods received), as the bill screen shows it
 * before Save and after. Pure (no React, no I/O). The database works the flags out again on Save and on Approve (supplier_bill_flags in p193)
 * and its answer is what is stored; this copy exists so the person sees the same flags while typing.
 *
 * Inputs: the bill as typed (kind, net, VAT, lines), the purchase order's stored items and VAT switch, the goods booked in per PO line (p191,
 * void receipts left out) and the qty already on approved bills per PO line.
 * Outputs: each line's net, the flags in a fixed order, and whether Approve needs a reason.
 * Must not change: the rules and tolerances must stay those of p193's supplier_bill_flags (half a penny on a unit price, 1p on totals and
 * VAT); money is worked in whole pence and quantities in thousandths (BigInt), never floating point, so both sides agree to the penny.
 */
import type { StoredPoItem } from "@/lib/purchase-order-lines";

export type MatchFlag = "no_po" | "no_receipt" | "qty_over_received" | "price_differs" | "total_differs" | "vat_differs";
/** The fixed order flags are shown and stored in. */
export const MATCH_FLAGS: readonly MatchFlag[] = ["no_po", "no_receipt", "qty_over_received", "price_differs", "total_differs", "vat_differs"];
/** These need a reason to approve ("Approve anyway"). no_po and vat_differs are shown only. */
export const BLOCKING_FLAGS: readonly MatchFlag[] = ["no_receipt", "qty_over_received", "price_differs", "total_differs"];

export const FLAG_LABELS: Readonly<Record<MatchFlag, string>> = {
  no_po: "No purchase order",
  no_receipt: "Nothing booked in on a billed line",
  qty_over_received: "Billed more than was booked in",
  price_differs: "Price differs from the PO",
  total_differs: "Net doesn't match the lines",
  vat_differs: "VAT differs from the PO's rate",
};

export type BillKind = "bill" | "credit";
export type BillLineInput = { poLine: number | null; qty: string; unitPrice: string };
export type MatchInput = {
  kind: BillKind;
  hasPo: boolean;
  poItems: readonly StoredPoItem[] | null | undefined;
  poVatEnabled: boolean;
  /** Goods booked in per PO line index (void receipts left out). */
  received: ReadonlyMap<number, number>;
  /** Qty on bills already approved for this PO, per PO line index (not counting this bill). */
  billedBefore: ReadonlyMap<number, number>;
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
  if (input.kind === "bill") {
    if (!input.hasPo) flags.add("no_po");
    else {
      let vatNumerator = BigInt(0);
      let vatOk = true;
      input.lines.forEach((line, i) => {
        const net = nets[i];
        if (line.poLine === null || net === null) {
          vatOk = false;
          return;
        }
        const item = Array.isArray(input.poItems) ? input.poItems[line.poLine] : undefined;
        const qty = toUnits(line.qty, 3) as bigint;
        const received = toUnits((input.received.get(line.poLine) ?? 0).toFixed(3), 3) as bigint;
        const billed = toUnits((input.billedBefore.get(line.poLine) ?? 0).toFixed(3), 3) as bigint;
        if (received === BigInt(0)) flags.add("no_receipt");
        else if (qty > received - billed) flags.add("qty_over_received");
        const want = poPrice(item);
        const have = (toUnits(line.unitPrice, 4) as bigint) * BigInt(100);
        if (want === null || abs(have - want) > BigInt(5000)) flags.add("price_differs");
        vatNumerator += net * poRate(item, input.poVatEnabled);
      });
      const vat = toUnits(input.vat, 2);
      if (input.lines.length && vatOk && vat !== null && abs(vat - divRound(vatNumerator, BigInt(10000))) > BigInt(1)) flags.add("vat_differs");
    }
  }
  const net = toUnits(input.net, 2);
  if (input.lines.length && net !== null && abs(net - sum) > BigInt(1)) flags.add("total_differs");
  return MATCH_FLAGS.filter((f) => flags.has(f));
}

export function needsReason(flags: readonly string[]): boolean {
  return flags.some((f) => (BLOCKING_FLAGS as readonly string[]).includes(f));
}
