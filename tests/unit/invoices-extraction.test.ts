/**
 * Inputs: synthetic InvoiceBase / InvoiceRow records and date ranges.
 * Outputs: unit test assertions proving zero-behaviour-change parity for `lib/invoices/invoice-model.ts`.
 * Must not change: lifecycle/balance derivation rules, late-payer CHRONIC/WATCH thresholds, and trend calculations.
 */
import { describe, expect, it } from "vitest";

import {
  type InvoiceBase,
  computeInvoiceTrends,
  computeLatePayers,
  deriveInvoiceRow,
  invoiceEmailVars,
  invoiceStoredTotals,
} from "@/lib/invoices/invoice-model";

const base = (overrides: Partial<InvoiceBase> = {}): InvoiceBase => ({
  id: "inv-1",
  reference: "INV-0100",
  customer: "Acme Ltd",
  amount: 1200,
  subtotal: 1000,
  vatAmount: 200,
  rawStatus: "issued",
  date: "2026-10-01",
  dueDate: "2026-10-31",
  carriage: 0,
  vatEnabled: true,
  carriageVat: false,
  credited: 0,
  refunded: 0,
  amountPaid: 0,
  ...overrides,
});

describe("lib/invoices/invoice-model", () => {
  it("derives paid, closed, unverified, overdue, outstanding, and part-paid invoice rows", () => {
    expect(deriveInvoiceRow(base({ rawStatus: "paid", amountPaid: 1200 }), "2026-12-01")).toMatchObject({ status: "paid", daysOverdue: 0, balance: 0, partPaid: false });
    expect(deriveInvoiceRow(base({ rawStatus: "draft" }), "2026-12-01")).toMatchObject({ status: "closed", daysOverdue: 0, balance: 0, partPaid: false });
    expect(deriveInvoiceRow(base({ rawStatus: "void" }), "2026-12-01")).toMatchObject({ status: "closed", daysOverdue: 0, balance: 0 });
    expect(deriveInvoiceRow(base({ paymentUnverified: true }), "2026-12-01")).toMatchObject({ status: "unverified", daysOverdue: 0, balance: 0 });

    const overdue = deriveInvoiceRow(base({ amountPaid: 200 }), "2026-11-10");
    expect(overdue).toMatchObject({ status: "overdue", daysOverdue: 10, balance: 1000, partPaid: true });

    const outstanding = deriveInvoiceRow(base(), "2026-10-15");
    expect(outstanding).toMatchObject({ status: "outstanding", balance: 1200, partPaid: false });
  });

  it("ranks late payers worst first and flags >60 days overdue as CHRONIC", () => {
    const rows = [
      deriveInvoiceRow(base({ reference: "INV-1", customer: "Slow Co", dueDate: "2026-09-01", amount: 500 }), "2026-12-01"),
      deriveInvoiceRow(base({ reference: "INV-2", customer: "Watch Co", dueDate: "2026-11-01", amount: 300 }), "2026-12-01"),
      deriveInvoiceRow(base({ reference: "INV-3", customer: "Watch Co", rawStatus: "paid", amountPaid: 200 }), "2026-12-01"),
    ];
    const late = computeLatePayers(rows);
    expect(late).toHaveLength(2);
    expect(late[0]).toMatchObject({ customer: "Slow Co", label: "CHRONIC", owed: 500, late: "1/1 overdue" });
    expect(late[1]).toMatchObject({ customer: "Watch Co", label: "WATCH", owed: 300, late: "1/2 overdue" });
  });

  it("computes trends excluding drafts and voided invoices", () => {
    const rows = [
      deriveInvoiceRow(base({ reference: "INV-1", rawStatus: "paid", date: "2026-11-01", dueDate: "2026-11-30", paidAt: "2026-11-20T10:00:00Z", amountPaid: 1200 }), "2026-12-05"),
      deriveInvoiceRow(base({ reference: "INV-2", rawStatus: "issued", date: "2026-11-02", dueDate: "2026-11-25" }), "2026-12-05"),
      deriveInvoiceRow(base({ reference: "DRAFT-1", rawStatus: "draft", date: "2026-11-03" }), "2026-12-05"),
    ];
    const trends = computeInvoiceTrends(rows, { from: "2026-11-01", to: "2026-11-30" });
    expect(trends.raised).toBe(2);
    expect(trends.onTime).toBe("100%");
    expect(trends.avgLate).toBe("10");
  });

  it("builds invoice email template variables and stored totals descriptor", () => {
    const row = deriveInvoiceRow(base(), "2026-10-15");
    expect(invoiceEmailVars(row, "JNR Precision")).toEqual({
      document_number: "INV-0100",
      company_name: "JNR Precision",
      customer_name: "Acme Ltd",
      total: "£1,200.00",
      due_date: "31/10/2026",
    });
    expect(invoiceStoredTotals(row)).toEqual({
      reference: "INV-0100",
      issued: true,
      total: 1200,
      subtotal: 1000,
      vat: 200,
    });
  });
});
