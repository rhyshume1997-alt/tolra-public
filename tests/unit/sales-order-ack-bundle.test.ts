/**
 * The rules for the ticked sales orders' acknowledgements together (lib/sales-orders/ack-bundle). Made-up orders only.
 */
import { describe, expect, it } from "vitest";

import { ackPdfName } from "@/components/sales-orders/sales-order-email-queue";
import { salesOrderAckEmail } from "@/lib/email/sales-order-ack-email";
import { type AckOrder, acknowledgementText, customersToEmail, orderLeftOut, pickForEmail, sameAsListed } from "@/lib/sales-orders/ack-bundle";

const order = (n: number, over: Partial<AckOrder> = {}): AckOrder => ({ id: `s${n}`, ref: `PO-${n}`, customerPo: `PO-${n}`, soNumber: `SO-${n}`, customer: "Alpha Ltd", date: `2026-12-0${n}`, delivery: "2027-01-15", value: 100, ...over });

describe("which orders can be acknowledged together", () => {
  it("one without our own number can't, as in the page's own Send acknowledgement", () => {
    expect(orderLeftOut(order(1))).toBeNull();
    expect(orderLeftOut(order(1, { soNumber: undefined }))).toBe("Give this order a number first.");
    expect(pickForEmail([order(1, { soNumber: "" })])).toMatchObject({ ok: false, reason: expect.stringContaining("no number of ours yet") });
  });

  it("one customer's go together, oldest first; the ones left out are named", () => {
    const pick = pickForEmail([order(3), order(1), order(2, { soNumber: undefined })]);
    expect(pick.ok && pick.orders.map((entry) => entry.soNumber)).toEqual(["SO-1", "SO-3"]);
    expect(pick.ok && pick.leftOut).toBe("Left out, with no number of ours yet: PO-2.");
  });

  it("a customer is the linked record when there is one, as the server decides it", () => {
    expect(customersToEmail([order(1, { customerId: "c1" }), order(2, { customerId: "C1", customer: "Alpha Limited" })])).toBe(1);
    expect(customersToEmail([order(1, { customerId: "c1" }), order(2, { customerId: "c2" })])).toBe(2);
    expect(customersToEmail([order(1, { customerId: "c1" }), order(2)])).toBe(2);
    expect(customersToEmail([order(1), order(2, { customer: "Beta Ltd", soNumber: undefined })])).toBe(1);
    expect(pickForEmail([order(1), order(2, { customer: "Beta Ltd" })])).toMatchObject({ ok: false, reason: expect.stringContaining("2 different customers") });
  });

  it("nothing ticked, and more than one e-mail holds, are said", () => {
    expect(pickForEmail([])).toEqual({ ok: false, reason: "Tick at least one sales order first" });
    expect(pickForEmail(Array.from({ length: 23 }, (_, n) => order(n + 1)))).toMatchObject({ ok: false, reason: expect.stringContaining("Untick 3, then send them") });
  });
});

describe("the wording and the file name", () => {
  it("one order reads exactly as Send acknowledgement words it", () => {
    expect(acknowledgementText([order(1)], "Practice Shop")).toEqual(salesOrderAckEmail({ ref: "SO-1", customer: "Alpha Ltd", customerPo: "PO-1", delivery: "15/01/2027", companyName: "Practice Shop" }));
  });

  it("several are listed under our numbers, theirs as theirs, with no price", () => {
    const { subject, body } = acknowledgementText([order(1), order(2, { customerPo: "", delivery: "" })], "Practice Shop");
    expect(subject).toBe("Order acknowledgements SO-1 and SO-2 from Practice Shop");
    expect(body).toContain("\nSO-1 (your order PO-1), for delivery by 15/01/2027\nSO-2\n");
    expect(body).not.toContain("£");
    expect(ackPdfName(order(1))).toBe("sales-order-SO-1.pdf");
  });
});

describe("is it still as the list shows it?", () => {
  const row = { so_number: "SO-1", customer_po: "PO-1", customer: "Alpha Ltd", customer_id: null, total_value: "100.00", order_date: "2026-12-01", delivery_date: "2027-01-15" };
  it("yes when nothing printed has changed", () => {
    expect(sameAsListed(order(1), row)).toBe(true);
    // An order with no dates of its own shows others in the list: that isn't a change.
    expect(sameAsListed(order(1), { ...row, order_date: null, delivery_date: null })).toBe(true);
  });
  it.each([["so_number", "SO-9"], ["customer_po", ""], ["customer", "Beta Ltd"], ["customer_id", "c9"], ["total_value", 100.01], ["order_date", "2026-12-02"], ["delivery_date", "2027-01-16"]])("no when its %s has", (column, value) => {
    expect(sameAsListed(order(1), { ...row, [column]: value })).toBe(false);
  });
});
