/**
 * The rules for the ticked sales orders' acknowledgements together (lib/sales-orders/ack-bundle). Made-up orders only.
 */
import { describe, expect, it } from "vitest";

import { ackPdfName } from "@/components/sales-orders/sales-order-email-queue";
import { salesOrderAckEmail } from "@/lib/email/sales-order-ack-email";
import { type AckOrder, acknowledgementText, customersToEmail, orderLeftOut, pickForEmail, sameAsListed } from "@/lib/sales-orders/ack-bundle";

const customers = [{ id: "c1", name: "Alpha Ltd" }, { id: "c2", name: "Beta Ltd" }];
const order = (n: number, over: Partial<AckOrder> = {}): AckOrder => ({ id: `s${n}`, ref: `PO-${n}`, customerPo: `PO-${n}`, soNumber: `SO-${n}`, customer: "Alpha Ltd", date: `2026-12-0${n}`, delivery: "2027-01-15", value: 100, vatEnabled: true, vat: "20", ...over });

describe("which orders can be acknowledged together", () => {
  it("one without our own number can't, as in the page's own Send acknowledgement", () => {
    expect(orderLeftOut(order(1), customers)).toBeNull();
    expect(orderLeftOut(order(1, { soNumber: undefined }), customers)).toBe("Give this order a number first.");
    expect(pickForEmail([order(1, { soNumber: "" })], customers)).toMatchObject({ ok: false, reason: expect.stringContaining("no number of ours yet") });
  });

  it("a cancelled or closed one is left out by name, alone or among others", () => {
    const said = "SO-2: It is cancelled or closed, so there is nothing to acknowledge.";
    const pick = pickForEmail([order(1, { status: "open" }), order(2, { status: "closed" }), order(3, { status: "converted" })], customers);
    expect(pick.ok && pick.orders.map((entry) => entry.soNumber)).toEqual(["SO-1", "SO-3"]);
    expect(pick.ok && pick.leftOut).toBe(`Left out. ${said}`);
    expect(pickForEmail([order(2, { status: "closed" })], customers)).toEqual({ ok: false, reason: `None of the ticked sales orders can be emailed together. Left out. ${said}` });
    expect(customersToEmail([order(1), order(2, { customer: "Beta Ltd", status: "closed" })], customers)).toBe(1);
  });

  it("one customer's go together, oldest first; the ones left out are named", () => {
    const pick = pickForEmail([order(3), order(1), order(2, { soNumber: undefined })], customers);
    expect(pick.ok && pick.orders.map((entry) => entry.soNumber)).toEqual(["SO-1", "SO-3"]);
    expect(pick.ok && pick.leftOut).toBe("Left out, with no number of ours yet: PO-2.");
  });

  it("a customer is the linked record when there is one, as the server decides it", () => {
    expect(customersToEmail([order(1, { customerId: "c1" }), order(2, { customerId: "C1", customer: "ALPHA LTD " })], customers)).toBe(1);
    expect(customersToEmail([order(1, { customerId: "c1" }), order(2, { customerId: "c2", customer: "Beta Ltd" })], customers)).toBe(2);
    expect(customersToEmail([order(1, { customerId: "c1" }), order(2)], customers)).toBe(2);
    expect(customersToEmail([order(1), order(2, { customer: "Beta Ltd", soNumber: undefined })], customers)).toBe(1);
    expect(pickForEmail([order(1), order(2, { customer: "Beta Ltd" })], customers)).toMatchObject({ ok: false, reason: expect.stringContaining("2 different customers") });
  });

  it("one whose customer was edited but still links to the old record is left out by name; capitals and end spaces don't matter", () => {
    const edited = order(2, { customer: "Beta Ltd", customerId: "c1" });
    const said = "SO-2: It is made out to Beta Ltd but linked to Alpha Ltd. Correct the customer first: press Edit, pick the right one and save. If it can't be edited any more, download its PDF and send it from your own mailbox.";
    const pick = pickForEmail([order(1, { customerId: "c1", customer: " alpha LTD " }), edited, order(3, { customerId: "c1" })], customers);
    expect(pick.ok && pick.orders.map((entry) => entry.soNumber)).toEqual(["SO-1", "SO-3"]);
    expect(pick.ok && pick.leftOut).toBe(`Left out. ${said}`);
    expect(customersToEmail([edited, order(1, { customerId: "c1" })], customers)).toBe(1);
    expect(pickForEmail([edited], customers)).toEqual({ ok: false, reason: `None of the ticked sales orders can be emailed together. Left out. ${said}` });
  });

  it("one linked to a record that only nearly has its name is left out when another record has exactly that name", () => {
    const linked = order(1, { customer: "Alpha Limited", customerId: "c1" });
    expect(orderLeftOut(linked, customers)).toBeNull();
    const withRival = [...customers, { id: "c3", name: "ALPHA Limited" }];
    expect(orderLeftOut(linked, withRival)).toMatch(/^It is made out to Alpha Limited but linked to Alpha Ltd\./);
    expect(orderLeftOut({ ...linked, customerId: "c3" }, withRival)).toBeNull();
    const pick = pickForEmail([linked, order(2, { customerId: "c1" })], withRival);
    expect(pick.ok && pick.orders.map((entry) => entry.soNumber)).toEqual(["SO-2"]);
  });

  it("nothing ticked, and more than one e-mail holds, are said", () => {
    expect(pickForEmail([], customers)).toEqual({ ok: false, reason: "Tick at least one sales order first" });
    expect(pickForEmail(Array.from({ length: 23 }, (_, n) => order(n + 1)), customers)).toMatchObject({ ok: false, reason: expect.stringContaining("Untick 3, then send them") });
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
  const row = { id: "s1", so_number: "SO-1", customer_po: "PO-1", customer: "Alpha Ltd", customer_id: null, total_value: "100.00", order_date: "2026-12-01", delivery_date: "2027-01-15", vat_enabled: true, vat_pct: "20.00", vat_exempt: false, quote_id: null, quote_ref: null };
  it("yes when nothing printed has changed", () => {
    expect(sameAsListed(order(1), row)).toBe(true);
    expect(sameAsListed(order(1), { ...row, status: "in_production", converted_to_job_id: "j1" })).toBe(true);
    // An order with no dates of its own shows others in the list, read the same way here: that isn't a change.
    expect(sameAsListed(order(1), { ...row, order_date: null, created_at: "2026-12-01T12:00:00Z", delivery_date: null, expected_delivery: "2027-01-15" })).toBe(true);
  });
  it.each([
    ["so_number", "SO-9"], ["customer_po", ""], ["customer", "Beta Ltd"], ["customer_id", "c9"], ["total_value", 100.01], ["order_date", "2026-12-02"], ["delivery_date", "2027-01-16"],
    ["order_date", null], ["delivery_date", null], ["vat_enabled", false], ["vat_pct", 5], ["vat_exempt", true], ["quote_ref", "QUO-7"], ["quote_id", "q7"],
  ])("no when its %s is now %s", (column, value) => {
    expect(sameAsListed(order(1), { ...row, [column]: value })).toBe(false);
  });
});
