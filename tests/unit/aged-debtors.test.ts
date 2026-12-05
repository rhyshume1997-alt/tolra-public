/**
 * BOUNDARY: unit tests for the admin-only Aged Debtors strip (lib/aged-debtors.ts, components/invoices/aged-debtors-card.tsx) and the
 * date helpers moved out of the invoices page unchanged (lib/invoice-due-dates.ts). Exact bucket boundaries (0, 1, 30, 31, 60, 61, 90,
 * 91 days), part payments, credit notes and refunds in pence, reconciliation with lib/receivables' owed(), excluded statuses, no due
 * date, role gating, and fail-closed rendering (nothing, never £0, while rows are loading or failed). Pure; no client.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const user = vi.hoisted(() => ({ activeRole: "admin" as string, hiddenSections: [] as string[] }));
vi.mock("@/lib/use-user", () => ({ useUser: () => user }));

import { AGED_INCOMPLETE_TEXT, AgedDebtorsCard, AgedDebtorsSummary } from "@/components/invoices/aged-debtors-card";
import { AGED_CSV_COLUMNS, type AgedInvoiceInput, agedBucket, agedCsvRows, agedDebtors, owedPence } from "@/lib/aged-debtors";
import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { addDays, daysBetween, termsDays } from "@/lib/invoice-due-dates";
import { toPence } from "@/lib/money";
import { owed } from "@/lib/receivables";
import { toCsv } from "@/lib/spreadsheet";

const TODAY = "2026-12-04";
let n = 0;
const inv = (over: Partial<AgedInvoiceInput>): AgedInvoiceInput => ({ id: `i${++n}`, customer: "Acme", rawStatus: "sent", amount: 100, amountPaid: 0, credited: 0, refunded: 0, dueDate: TODAY, ...over });
const dueDaysAgo = (days: number) => addDays(TODAY, -days);

describe("agedBucket boundaries", () => {
  it.each([
    [-5, "current"], [0, "current"], [1, "d1_30"], [30, "d1_30"], [31, "d31_60"], [60, "d31_60"], [61, "d61_90"], [90, "d61_90"], [91, "d90_plus"], [400, "d90_plus"], [null, "no_due_date"],
  ] as const)("%s days -> %s", (days, key) => {
    expect(agedBucket(days)).toBe(key);
  });

  it("uses the due date against UK calendar 'today' at each boundary", () => {
    const result = agedDebtors([0, 1, 30, 31, 60, 61, 90, 91].map((d) => inv({ dueDate: dueDaysAgo(d), amount: 1 })), TODAY);
    expect(result.buckets).toEqual({ current: 100, d1_30: 200, d31_60: 200, d61_90: 200, d90_plus: 100, no_due_date: 0 });
  });
});

describe("agedDebtors", () => {
  it("part payments, credit notes and refunds are exact in pence", () => {
    const rows = [
      inv({ amount: 100.1, amountPaid: 0.2, dueDate: dueDaysAgo(5) }), // 99.90
      inv({ amount: 60, amountPaid: 10.05, credited: 9.95, dueDate: dueDaysAgo(45) }), // 40.00
      inv({ amount: 50, amountPaid: 50, credited: 10, refunded: 10.01, dueDate: dueDaysAgo(100) }), // 0.01
    ];
    const result = agedDebtors(rows, TODAY);
    expect(result.buckets).toMatchObject({ d1_30: 9990, d31_60: 4000, d90_plus: 1 });
    expect(result.totalPence).toBe(13991);
    expect(result.overduePence).toBe(13991);
  });

  it("excludes draft, void, cancelled, credited, written-off, paid, fully settled and payment-to-confirm invoices", () => {
    const rows = ["draft", "void", "voided", "cancelled", "credited", "written_off", "paid", null].map((status) => inv({ rawStatus: status }));
    rows.push(inv({ rawStatus: "sent", amountPaid: 100 }), inv({ rawStatus: "sent", paymentUnverified: true }));
    const result = agedDebtors(rows, TODAY);
    expect(result.totalPence).toBe(0);
    expect(result.invoiceCount).toBe(0);
    expect(result.customers).toEqual([]);
  });

  it("puts a missing or unreadable due date in 'No due date', never guessing", () => {
    const result = agedDebtors([inv({ dueDate: null }), inv({ dueDate: "" }), inv({ dueDate: "not a date" })], TODAY);
    expect(result.buckets.no_due_date).toBe(30000);
    expect(result.overduePence).toBe(0);
    expect(result.customers[0].oldestDays).toBeNull();
  });

  it("reconciles with lib/receivables owed() over any mix of rows", () => {
    const statuses = ["sent", "partial", "overdue", "paid", "draft", "void", "issued", null];
    const rows = Array.from({ length: 60 }, (_, i) => inv({
      customer: `C${i % 7}`, rawStatus: statuses[i % statuses.length], amount: 10 + i * 3.33, amountPaid: (i % 3) * 1.11, credited: (i % 4) * 0.5,
      refunded: i % 5 === 0 ? 0.25 : 0, paymentUnverified: i % 11 === 0, dueDate: i % 9 === 0 ? null : dueDaysAgo(i * 2 - 20),
    }));
    const result = agedDebtors(rows, TODAY);
    const expected = rows.reduce((sum, r) => sum + toPence(owed({ status: r.rawStatus, total: r.amount, amount_paid: r.amountPaid, credited_amount: r.credited, refunded_amount: r.refunded, payment_unverified: r.paymentUnverified })), 0);
    expect(result.totalPence).toBe(expected);
    expect(Object.values(result.buckets).reduce((a, b) => a + b, 0)).toBe(expected);
    expect(result.customers.reduce((a, c) => a + c.totalPence, 0)).toBe(expected);
    for (const r of rows) expect(owedPence(r)).toBe(toPence(owed({ status: r.rawStatus, total: r.amount, amount_paid: r.amountPaid, credited_amount: r.credited, refunded_amount: r.refunded, payment_unverified: r.paymentUnverified })));
  });

  it("sorts customers by oldest, then largest, overdue balance", () => {
    const result = agedDebtors([
      inv({ customer: "Big", amount: 5000, dueDate: dueDaysAgo(10) }),
      inv({ customer: "Old", amount: 10, dueDate: dueDaysAgo(120) }),
      inv({ customer: "Mid", amount: 900, dueDate: dueDaysAgo(10) }),
      inv({ customer: "Fresh", amount: 99999, dueDate: addDays(TODAY, 10) }),
      inv({ customer: "", amount: 1, dueDate: dueDaysAgo(1) }),
    ], TODAY);
    expect(result.customers.map((c) => c.customer)).toEqual(["Old", "Big", "Mid", "(no customer)", "Fresh"]);
    expect(result.customers[0].oldestDays).toBe(120);
  });

  it("CSV: one row per customer plus a Total row, money in pounds", () => {
    const result = agedDebtors([inv({ customer: "Acme, Ltd", amount: 12.5, dueDate: dueDaysAgo(95) }), inv({ customer: "Bolt", amount: 7, dueDate: addDays(TODAY, 3) })], TODAY);
    const lines = toCsv(AGED_CSV_COLUMNS, agedCsvRows(result)).replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Customer,Current (not yet due),1–30 days overdue,31–60 days overdue,61–90 days overdue,Over 90 days overdue,No due date,Total owed,Oldest days overdue,Open invoices");
    expect(lines[1]).toBe('"Acme, Ltd",0.00,0.00,0.00,0.00,12.50,0.00,12.50,95,1');
    expect(lines[3]).toBe("Total,7.00,0.00,0.00,0.00,12.50,0.00,19.50,95,2");
  });
});

describe("AgedDebtorsCard", () => {
  const rows = [inv({ amount: 250, dueDate: dueDaysAgo(100) })];
  const render = (props: { rows: AgedInvoiceInput[] | null }) => renderToStaticMarkup(createElement(AgedDebtorsCard, { ...props, today: TODAY }));

  it("shows a collapsed summary for admin", () => {
    user.activeRole = "admin";
    user.hiddenSections = [];
    const html = render({ rows });
    expect(html).toContain("<details");
    expect(html).not.toContain("<details open");
    expect(html).toContain("£250.00 owed");
    expect(html).toContain("over 90 days");
  });

  it("renders nothing for office, workshop, viewer, or when invoices are hidden", () => {
    for (const role of ["office", "workshop", "viewer", ""]) {
      user.activeRole = role;
      expect(render({ rows })).toBe("");
    }
    user.activeRole = "admin";
    user.hiddenSections = ["invoices"];
    expect(render({ rows })).toBe("");
    user.hiddenSections = [];
  });

  it("fails closed: nothing (never £0) while rows are loading or failed, and nothing when nothing is owed", () => {
    user.activeRole = "admin";
    expect(render({ rows: null })).toBe("");
    expect(render({ rows: [] })).toBe("");
    expect(render({ rows: [inv({ rawStatus: "paid" })] })).toBe("");
  });

  it("says the figures may be incomplete when the list reached the read cap", () => {
    const html = renderToStaticMarkup(createElement(AgedDebtorsSummary, { result: agedDebtors(rows, TODAY), truncated: true, today: TODAY }));
    expect(html).toContain(AGED_INCOMPLETE_TEXT);
    expect(MAX_LIST_ROWS).toBeGreaterThan(0);
  });
});

describe("AgedDebtorsCard markup", () => {
  it("has no <thead>: tests/e2e/ui-pr2.spec.ts takes the page's first thead as the invoices table's header, and this card sits above it (closed)", () => {
    const source = readFileSync(path.resolve(__dirname, "../../components/invoices/aged-debtors-card.tsx"), "utf8");
    expect(source).not.toMatch(/<thead[\s>]/);
    expect(source).toContain('<th scope="col"');
  });
});

describe("lib/invoice-due-dates (moved from the invoices page unchanged)", () => {
  it("behaves as before", () => {
    expect(addDays("2026-12-04", 30)).toBe("2027-01-03");
    expect(addDays("2026-03-28T23:30:00Z", 1)).toBe("2026-03-29");
    expect(daysBetween("2026-12-04", "2026-11-04")).toBe(30);
    expect(termsDays("Due on receipt")).toBe(0);
    expect(termsDays("60 days")).toBe(60);
    expect(termsDays("Net monthly")).toBe(30);
  });
});
