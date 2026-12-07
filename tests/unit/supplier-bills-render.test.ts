// @vitest-environment jsdom
/**
 * Supplier bills screen, rendered (Track F, p193): approving is never a dead end. When the database refuses an approve with needs_reason
 * (the match got worse since the bill was entered, e.g. two bills for one receipt) the reason box opens and stays open, and the next press
 * sends the reason. Inputs: the screen with the store mocked (no database). Must not change: every approval is a person's press.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BILL_HINTS, type SupplierBill } from "@/lib/supplier-bills/bills";

const store = vi.hoisted(() => ({
  loadBills: vi.fn(),
  loadPoChoices: vi.fn(),
  approveBill: vi.fn(),
  loadMatchContext: vi.fn(),
  rejectBill: vi.fn(),
  voidBill: vi.fn(),
  enterBill: vi.fn(),
}));
vi.mock("@/lib/supplier-bills/store", () => store);
vi.mock("@/lib/use-company-ui-switch", () => ({ useCompanyUiSwitch: () => true }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: "office" }) }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { SupplierBillsScreen } from "@/components/supplier-bills/supplier-bills-screen";

const bill: SupplierBill = {
  id: "b2", kind: "bill", supplierId: null, supplierName: "Acme Steel", supplierRef: "INV-2", billDate: "2026-12-01", dueDate: null,
  purchaseOrderId: "po1", creditsBillId: null, net: "24.00", vat: "4.80", total: "28.80", matchFlags: [], filedDocumentId: null,
  poAttachmentId: null, inboundEmailId: null, status: "entered", enteredAt: "2026-12-01T09:00:00Z", approvedAt: null, approvedFlags: null,
  approveReason: null, rejectReason: null, voidReason: null,
  lines: [{ id: "l1", lineNo: 1, poLineIndex: 0, description: "Bar", qty: "6", unitPrice: "4.00", net: "24.00" }],
};

let host: HTMLDivElement;
let root: Root;
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector(sel) as T | null;
const button = (text: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === text) ?? null;
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store.loadBills.mockResolvedValue({ status: "ready", value: [bill] });
  store.loadPoChoices.mockResolvedValue({ status: "ready", value: [{ id: "po1", ref: "PO-1", supplier: "Acme Steel", status: "sent" }] });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });

describe("Supplier bills: approve when the match got worse since entry", () => {
  it("a needs_reason refusal opens the reason box, keeps the bill open, and the next press sends the reason", async () => {
    store.approveBill
      .mockResolvedValueOnce({ ok: false, message: BILL_HINTS.needs_reason, unavailable: false })
      .mockResolvedValueOnce({ ok: true, value: { supplier_bill_id: "b2", status: "approved", flags: ["qty_over_received"], approved_anyway: true } });
    await act(async () => root.render(createElement(SupplierBillsScreen)));
    await click(q('[data-testid="supplier-bill-row"]')!);
    // stored flags are clean, so it is the one-click approve
    await click(button("Approve for payment")!);
    expect(store.approveBill).toHaveBeenNthCalledWith(1, expect.anything(), "b2", null, false);
    // still on the bill, the reason box is open, and the one-click button has become "Approve anyway…"
    expect(q('[data-testid="supplier-bill-detail"]')).not.toBeNull();
    expect(q('input[aria-label="Reason"]')).not.toBeNull();
    expect(button("Approve for payment")).toBeNull();
    expect(button("Approve anyway…")).not.toBeNull();
    await type(q<HTMLInputElement>('input[aria-label="Reason"]')!, "second delivery not booked in yet");
    await click(button("Approve anyway")!);
    expect(store.approveBill).toHaveBeenNthCalledWith(2, expect.anything(), "b2", "second delivery not booked in yet", false);
  });
  it("a refresh after another refusal keeps the open bill on screen (no unmount through Loading)", async () => {
    store.approveBill.mockResolvedValueOnce({ ok: false, message: "Something else went wrong.", unavailable: false });
    // the refresh is still on its way (never answers here): the open bill must stay on screen meanwhile
    store.loadBills.mockResolvedValueOnce({ status: "ready", value: [bill] }).mockReturnValueOnce(new Promise(() => {}));
    await act(async () => root.render(createElement(SupplierBillsScreen)));
    await click(q('[data-testid="supplier-bill-row"]')!);
    await click(button("Approve for payment")!);
    expect(store.loadBills).toHaveBeenCalledTimes(2);
    expect(q('[data-testid="supplier-bill-detail"]')).not.toBeNull();
    expect(host.textContent).not.toContain("Loading bills");
  });
});
