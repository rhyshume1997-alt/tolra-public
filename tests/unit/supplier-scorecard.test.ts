/**
 * Unit tests for Module 5 Supplier OTD Scorecard (lib/supplier-scorecard.ts).
 */
import { describe, expect, it } from "vitest";

import {
  computeSupplierScorecard,
  exactIlikePattern,
  loadSupplierScorecard,
  type ScorecardReadClient,
  type SupplierPoRow,
} from "@/lib/supplier-scorecard";

const TODAY = "2026-12-04";

describe("computeSupplierScorecard", () => {
  it("returns null onTimeRatePct (never a fake 100%) when there are no measured deliveries", () => {
    expect(computeSupplierScorecard([], TODAY)).toEqual({
      totalOrders: 0,
      receivedCount: 0,
      measuredCount: 0,
      onTimeCount: 0,
      lateCount: 0,
      onTimeRatePct: null,
      avgDaysLate: null,
      openCount: 0,
      openOverdueCount: 0,
    });

    // Drafts, cancelled POs, and received POs lacking expected_delivery do not fabricate an OTD %.
    const unmeasured: SupplierPoRow[] = [
      { status: "draft", expected_delivery: "2026-11-01" },
      { status: "cancelled", expected_delivery: "2026-11-01" },
      { status: "received", expected_delivery: null, received_at: "2026-11-05T10:00:00Z" },
    ];
    expect(computeSupplierScorecard(unmeasured, TODAY)).toMatchObject({
      totalOrders: 1,
      receivedCount: 1,
      measuredCount: 0,
      onTimeRatePct: null,
      openCount: 0,
    });
  });

  it("calculates on-time %, late count, avg days late, and open/overdue POs accurately using Europe/London dates", () => {
    const rows: SupplierPoRow[] = [
      // On time (exact date)
      { status: "received", expected_delivery: "2026-11-10", received_at: "2026-11-10T16:30:00Z" },
      // Early
      { status: "received", expected_delivery: "2026-11-15", received_at: "2026-11-13T09:00:00Z" },
      // 2 days late
      { status: "received", expected_delivery: "2026-11-20", received_at: "2026-11-22T08:00:00Z" },
      // 5 days late
      { status: "received", expected_delivery: "2026-11-20", received_at: "2026-11-25T11:00:00Z" },
      // Open and overdue (expected before 2026-12-04)
      { status: "issued", expected_delivery: "2026-12-01", received_at: null },
      // Open and due today (NOT overdue yet)
      { status: "sent", expected_delivery: TODAY, received_at: null },
      // Open with no expected date
      { status: "issued", expected_delivery: null, received_at: null },
      // Draft & cancelled ignored
      { status: "draft", expected_delivery: "2026-10-01", received_at: null },
      { status: "cancelled", expected_delivery: "2026-10-01", received_at: null },
    ];

    expect(computeSupplierScorecard(rows, TODAY)).toEqual({
      totalOrders: 7,
      receivedCount: 4,
      measuredCount: 4,
      onTimeCount: 2,
      lateCount: 2,
      onTimeRatePct: 50,
      avgDaysLate: 3.5,
      openCount: 3,
      openOverdueCount: 1,
    });
  });
});

describe("exactIlikePattern & loadSupplierScorecard", () => {
  it("escapes wildcards so supplier names with % or _ never match other suppliers", () => {
    expect(exactIlikePattern("  A_1 100% Metals\\UK  ")).toBe("A\\_1 100\\% Metals\\\\UK");
  });

  it("loads supplier POs, filters strictly by supplierKey, and propagates database errors", async () => {
    const allRows = [
      { id: "1", supplier: "Steel Co", status: "received", expected_delivery: "2026-11-10", received_at: "2026-11-09T10:00:00Z" },
      { id: "2", supplier: "  steel co  ", status: "issued", expected_delivery: "2026-11-30", received_at: null },
      { id: "3", supplier: "Other Steel Co", status: "received", expected_delivery: "2026-11-01", received_at: "2026-11-20T10:00:00Z" },
    ];
    const client: ScorecardReadClient = {
      from: () => ({
        select: () => ({
          ilike: () => ({
            order: () => ({
              range: (from, to) =>
                Promise.resolve({
                  data: allRows.slice(from, to + 1),
                  error: null,
                }),
            }),
          }),
        }),
      }),
    };

    const card = await loadSupplierScorecard(client, "Steel Co", TODAY);
    expect(card).toMatchObject({
      totalOrders: 2,
      receivedCount: 1,
      measuredCount: 1,
      onTimeCount: 1,
      lateCount: 0,
      onTimeRatePct: 100,
      openCount: 1,
      openOverdueCount: 1,
    });

    const failingClient: ScorecardReadClient = {
      from: () => ({
        select: () => ({
          ilike: () => ({
            order: () => ({
              range: () => Promise.resolve({ data: null, error: { code: "42501", message: "denied" } }),
            }),
          }),
        }),
      }),
    };
    await expect(loadSupplierScorecard(failingClient, "Steel Co", TODAY)).rejects.toMatchObject({ code: "42501" });
  });
});
