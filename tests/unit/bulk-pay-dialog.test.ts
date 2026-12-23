// @vitest-environment jsdom
/**
 * Recording several ticked invoices as paid. What an office user does: ticks them, presses "Pay Selected in Full", checks the list and the date the
 * money came in, presses Confirm, and is asked "Are you sure?". Only Yes records anything, so a slip or a double click never marks an invoice paid.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { BulkPayInFullDialog } from "@/components/invoices/bulk-pay-dialog";
import type { InvoiceRow } from "@/lib/invoices/invoice-model";

const invoice = (reference: string, amount: number, amountPaid = 0) =>
  ({ id: reference, reference, customer: "Acme Ltd", amount, amountPaid, credited: 0, refunded: 0, rawStatus: "sent", status: "outstanding" }) as unknown as InvoiceRow;
const two = [invoice("INV-1", 120, 50), invoice("INV-2", 80)];

let root: Root;
const onConfirm = vi.fn();
const onClose = vi.fn();
const box = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;
const press = (name: string, detail = 1) => act(async () => { button(name).dispatchEvent(new MouseEvent("click", { bubbles: true, detail })); });
const date = () => document.querySelector<HTMLInputElement>('input[name="bulk_payment_date"]')!;
const setDate = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(date(), value);
  date().dispatchEvent(new Event("input", { bubbles: true }));
});
const draw = (invoices: InvoiceRow[] | null) => act(async () => { root.render(createElement(BulkPayInFullDialog, { invoices, today: "2026-12-23", saving: false, onClose, onConfirm })); });

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(async () => {
  onConfirm.mockClear();
  onClose.mockClear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await draw(two);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); });

describe("recording several invoices as paid", () => {
  it("lists what each still owes and the total, dated today until another day is picked", () => {
    expect(box()!.textContent).toContain("Record 2 invoices as paid in full?");
    expect(box()!.textContent).toContain("£150.00 received in total");
    expect([...document.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["INV-1Acme Ltd£70.00", "INV-2Acme Ltd£80.00"]);
    expect(date().value).toBe("2026-12-23");
    expect(date().max).toBe("2026-12-23");
  });

  it("asks Are you sure? with how many, how much and the day, and only Yes records them", async () => {
    await setDate("2026-12-18");
    await press("Confirm 2 Paid in Full");
    expect(box()!.textContent).toContain("Are you sure?");
    expect(box()!.textContent).toContain("This marks 2 invoices as paid: £150.00, received on 18/12/2026.");
    expect(document.activeElement).toBe(button("Go back"));
    expect(onConfirm).not.toHaveBeenCalled();
    await press("Yes, mark 2 as paid");
    expect(onConfirm.mock.calls).toEqual([[["INV-1", "INV-2"], "2026-12-18"]]);
  });

  it("the second click of a double click on Confirm does nothing, wherever it falls: the question stays", async () => {
    await press("Confirm 2 Paid in Full");
    await press("Yes, mark 2 as paid", 2);
    await press("Go back", 2);
    await act(async () => { await new Promise((done) => setTimeout(done, 5)); document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); }); // beside the box
    expect(box()!.textContent).toContain("Are you sure?");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Go back keeps the date and records nothing; opening it again starts from today", async () => {
    await setDate("2026-12-01");
    await press("Confirm 2 Paid in Full");
    await press("Go back");
    expect(date().value).toBe("2026-12-01");
    expect(onConfirm).not.toHaveBeenCalled();
    await draw(null);
    expect(box()).toBeNull();
    await draw(two);
    expect(box()!.textContent).not.toContain("Are you sure?");
    expect(date().value).toBe("2026-12-23");
  });

  it("a missing date, or one still to come, is refused before the question", async () => {
    for (const [value, words] of [["", "Enter the date the payment was received."], ["2026-12-24", "The payment date can't be in the future."]]) {
      await setDate(value);
      await press("Confirm 2 Paid in Full");
      expect(document.querySelector('[role="alert"]')!.textContent).toBe(words);
      expect(box()!.textContent).not.toContain("Are you sure?");
    }
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
