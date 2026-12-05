/**
 * BOUNDARY (Module 5 — Suppliers): read-only On-Time Delivery (OTD) scorecard computed from public.purchase_orders.
 * Inputs: a Supabase-shaped read client, supplier name, and today's Europe/London calendar date (YYYY-MM-DD).
 * Outputs: deterministic SupplierScorecard metrics (measured received POs, on-time %, late count & avg days late, open & overdue counts).
 * Must not change: strictly READ-ONLY (zero DB migrations, zero writes to suppliers or purchase_orders); never reports 100% when
 * measuredCount is 0 (returns null instead); throws on read errors or truncated pagination so a partial history is never shown as complete.
 */
import { daysBetween } from "@/lib/attention-items";
import { calendarDate, toDateInput } from "@/lib/dates";
import { fetchAll } from "@/lib/fetch-all";
import { supplierKey } from "@/lib/supplier-status";

export type SupplierPoRow = {
  id?: string;
  supplier?: string | null;
  status?: string | null;
  expected_delivery?: string | null;
  received_at?: string | null;
};

export type SupplierScorecard = {
  /** Non-draft, non-cancelled POs placed with this supplier. */
  totalOrders: number;
  /** Received POs (status = 'received' or received_at set). */
  receivedCount: number;
  /** Received POs that had both expected_delivery and received_at dates (denominator for onTimeRatePct). */
  measuredCount: number;
  /** Measured POs received on or before expected_delivery (Europe/London calendar dates). */
  onTimeCount: number;
  /** Measured POs received strictly after expected_delivery. */
  lateCount: number;
  /** Whole-percent OTD (0..100), or null when measuredCount is 0 (never a fake 100%). */
  onTimeRatePct: number | null;
  /** Average calendar days late across late deliveries (rounded to 1 decimal), or null when lateCount is 0. */
  avgDaysLate: number | null;
  /** Open (issued/sent/confirmed/awaiting/partial_received) POs not yet received. */
  openCount: number;
  /** Open POs whose expected_delivery is before today. */
  openOverdueCount: number;
};

type PageReply = PromiseLike<{ data: unknown; error: unknown }>;
export type ScorecardReadClient = {
  from: (table: string) => {
    select: (columns: string) => {
      ilike: (column: string, pattern: string) => {
        order: (column: string) => {
          range: (from: number, to: number) => PageReply;
        };
      };
    };
  };
};

const normStatus = (value: unknown) => String(value ?? "").trim().toLowerCase();

/** Escapes %, _ and \ for an exact case-insensitive PostgREST ilike match (no surrounding % wildcards). */
export function exactIlikePattern(name: string): string {
  return name.trim().replace(/[\\%_]/g, "\\$&");
}

/** Pure OTD scorecard calculation over a supplier's purchase order rows. */
export function computeSupplierScorecard(rows: readonly SupplierPoRow[], today: string = toDateInput(new Date())): SupplierScorecard {
  let totalOrders = 0;
  let receivedCount = 0;
  let measuredCount = 0;
  let onTimeCount = 0;
  let lateCount = 0;
  let totalDaysLate = 0;
  let openCount = 0;
  let openOverdueCount = 0;

  for (const row of rows) {
    const status = normStatus(row.status);
    if (status === "draft" || status === "cancelled") continue;

    totalOrders += 1;
    const expected = calendarDate(row.expected_delivery);
    const received = calendarDate(row.received_at);
    const isReceived = status === "received" || Boolean(received);

    if (isReceived) {
      receivedCount += 1;
      if (expected && received) {
        measuredCount += 1;
        const delta = daysBetween(expected, received);
        if (delta <= 0) {
          onTimeCount += 1;
        } else {
          lateCount += 1;
          totalDaysLate += delta;
        }
      }
    } else {
      openCount += 1;
      if (expected && expected < today) {
        openOverdueCount += 1;
      }
    }
  }

  return {
    totalOrders,
    receivedCount,
    measuredCount,
    onTimeCount,
    lateCount,
    onTimeRatePct: measuredCount > 0 ? Math.round((onTimeCount / measuredCount) * 100) : null,
    avgDaysLate: lateCount > 0 ? Math.round((totalDaysLate / lateCount) * 10) / 10 : null,
    openCount,
    openOverdueCount,
  };
}

/**
 * Loads all purchase orders for one supplier (case/whitespace-normalised via supplierKey) under the caller's own session & RLS.
 * Throws on any database error or truncated read so an incomplete scorecard is never shown as complete.
 */
export async function loadSupplierScorecard(
  client: ScorecardReadClient | null | undefined,
  supplierName: string,
  today: string = toDateInput(new Date()),
): Promise<SupplierScorecard> {
  const key = supplierKey(supplierName);
  if (!client || !key) return computeSupplierScorecard([], today);

  const pattern = exactIlikePattern(supplierName);
  const { rows, truncated } = await fetchAll<SupplierPoRow>((from, to) =>
    client
      .from("purchase_orders")
      .select("id, supplier, status, expected_delivery, received_at")
      .ilike("supplier", pattern)
      .order("id")
      .range(from, to) as never,
  );
  if (truncated) {
    throw new Error("Delivery history is too large to calculate completely right now.");
  }
  const matched = rows.filter((row) => supplierKey(String(row.supplier ?? "")) === key);
  return computeSupplierScorecard(matched, today);
}
