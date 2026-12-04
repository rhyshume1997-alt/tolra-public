/**
 * Unit tests for Module 5 Customer Commercial History Hub (lib/customer-history.ts).
 */
import { describe, expect, it } from "vitest";

import {
  computeCustomerHistory,
  exactCustomerIlike,
  loadCustomerHistory,
  type CustomerHistoryClient,
} from "@/lib/customer-history";

describe("computeCustomerHistory", () => {
  it("computes quotes, win rate, active jobs, open orders, and admin invoice totals cleanly", () => {
    const summary = computeCustomerHistory({
      quotes: [
        { status: "accepted" },
        { status: "accepted" },
        { status: "rejected" },
        { status: "sent" },
        { status: "superseded" }, // superseded revisions must not inflate counts
      ],
      jobs: [
        { finished_at: null },
        { finished_at: null },
        { finished_at: "2026-11-20T10:00:00Z" },
      ],
      salesOrders: [
        { status: "open" },
        { status: "in_production" },
        { status: "despatched" },
        { status: "closed" },
      ],
      invoices: [
        { status: "sent", subtotal: 1000, total: 1200, amount_paid: 500, credited_amount: 0, refunded_amount: 0, payment_unverified: false },
        { status: "paid", subtotal: 2500, total: 3000, amount_paid: 3000, credited_amount: 0, refunded_amount: 0, payment_unverified: false },
        { status: "draft", subtotal: 999, total: 1198.8, amount_paid: 0 }, // draft ignored
        { status: "void", subtotal: 888, total: 1065.6, amount_paid: 0 }, // void ignored
      ],
    });

    expect(summary).toEqual({
      quotesTotal: 4,
      quotesOpen: 1,
      quotesWon: 2,
      quotesDecided: 3,
      winRatePct: 67,
      jobsTotal: 3,
      jobsActive: 2,
      salesOrdersTotal: 4,
      salesOrdersOpen: 2,
      invoicedExVat: 3500,
      balanceOwed: 700,
    });
  });

  it("returns null winRatePct when 0 quotes are decided and null money fields when includeMoney is false", () => {
    const summary = computeCustomerHistory({
      quotes: [{ status: "draft" }, { status: "sent" }],
      jobs: [],
      salesOrders: [],
      invoices: null,
    });
    expect(summary.winRatePct).toBeNull();
    expect(summary.invoicedExVat).toBeNull();
    expect(summary.balanceOwed).toBeNull();
  });
});

describe("exactCustomerIlike & loadCustomerHistory", () => {
  it("escapes wildcards cleanly", () => {
    expect(exactCustomerIlike("  A_B 50%\\Ltd ")).toBe("A\\_B 50\\%\\\\Ltd");
  });

  it("never queries invoices when includeMoney is false (office role) and filters strictly by normalized customer name", async () => {
    const tablesRead: string[] = [];
    const data: Record<string, Array<Record<string, unknown>>> = {
      quotes: [
        { id: "q1", customer: "Acme Ltd", status: "accepted" },
        { id: "q2", customer: "Other Acme Ltd", status: "rejected" },
      ],
      jobs: [{ id: "j1", customer: "  acme ltd ", finished_at: null }],
      sales_orders: [{ id: "s1", customer: "Acme Ltd", status: "confirmed" }],
      invoices: [{ id: "i1", customer: "Acme Ltd", status: "sent", subtotal: 500, total: 600, amount_paid: 0 }],
    };

    const client: CustomerHistoryClient = {
      from(table) {
        tablesRead.push(table);
        return {
          select: () => ({
            ilike: () => ({
              order: () => ({
                range: (from, to) => Promise.resolve({ data: (data[table] ?? []).slice(from, to + 1), error: null }),
              }),
            }),
          }),
        };
      },
    };

    const officeSummary = await loadCustomerHistory(client, "Acme Ltd", { includeMoney: false });
    expect(tablesRead).not.toContain("invoices");
    expect(officeSummary).toMatchObject({
      quotesTotal: 1,
      quotesWon: 1,
      winRatePct: 100,
      jobsActive: 1,
      salesOrdersOpen: 1,
      invoicedExVat: null,
      balanceOwed: null,
    });

    tablesRead.length = 0;
    const adminSummary = await loadCustomerHistory(client, "Acme Ltd", { includeMoney: true });
    expect(tablesRead).toContain("invoices");
    expect(adminSummary.invoicedExVat).toBe(500);
    expect(adminSummary.balanceOwed).toBe(600);
  });

  it("propagates database errors instead of silently returning zeroes", async () => {
    const failingClient: CustomerHistoryClient = {
      from: () => ({
        select: () => ({
          ilike: () => ({
            order: () => ({
              range: () => Promise.resolve({ data: null, error: { code: "42501", message: "permission denied" } }),
            }),
          }),
        }),
      }),
    };
    await expect(loadCustomerHistory(failingClient, "Acme Ltd", { includeMoney: false })).rejects.toMatchObject({ code: "42501" });
  });
});
