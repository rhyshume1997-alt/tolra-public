// @vitest-environment jsdom
/**
 * BOUNDARY (tests, module 4, Invoices): the open invoice while its recorded details are on their way (lib/invoices/use-invoice-view.ts).
 * Inputs: made-up invoices, with the reads answered by hand. Output: pass / fail only.
 * Proves: the details recorded at issue are added to the invoice that is open now: a payment saved meanwhile is not undone by the copy the read began with.
 */
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ answers: [] as Array<() => void>, pressed: null as object | null }));
vi.mock("@/lib/supabase", () => ({ isSupabaseConfigured: true, supabase: {} }));
vi.mock("@/lib/customers", () => ({ resolveCustomer: async () => null, resolveCustomerAddress: async () => ["1 Example Road"] }));
vi.mock("@/lib/invoices/invoice-press", () => ({ pressedInvoiceRead: (_id: string, what: string, ask: () => Promise<unknown>) => (what === "issued" && h.pressed ? Promise.resolve(h.pressed) : ask()) }));
vi.mock("@/lib/invoices/invoice-model", async (original) => ({ ...(await original<object>()), fetchInvoiceLines: async () => [{ id: "l1", description: "Made-up part" }] }));
vi.mock("@/lib/invoices/invoice-cache", async (original) => ({
  ...(await original<object>()),
  invoiceAsIssued: (_client: unknown, invoice: object) => new Promise((done) => { h.answers.push(() => done({ ...invoice, issuerSnapshot: { name: "Example A Ltd" }, customerSnapshot: null })); }),
}));

import type { InvoiceRow } from "@/lib/invoices/invoice-model";
import { useInvoiceView } from "@/lib/invoices/use-invoice-view";

let root: Root;
afterEach(async () => { await act(async () => { root.unmount(); }); });
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((done) => setTimeout(done, 0)); };

it("details read at the press, from the list row as it was then, are added to the invoice as it is now", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  h.pressed = { id: "i1", rawStatus: "sent", customer: "Made Up Ltd", amountPaid: 0, issuerSnapshot: { name: "Example A Ltd" }, customerSnapshot: null };
  let open: InvoiceRow | null = null;
  function Page() {
    const [viewing, setViewing] = useState<InvoiceRow | null>({ id: "i1", rawStatus: "sent", customer: "Made Up Ltd", amountPaid: 50 } as unknown as InvoiceRow);
    open = viewing;
    useInvoiceView(viewing, setViewing, false);
    return null;
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root.render(createElement(Page)); await flush(); });
  h.pressed = null;
  expect(open).toMatchObject({ amountPaid: 50, issuerSnapshot: { name: "Example A Ltd" } });
});

it("a payment saved while the details were read stays on the open invoice", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let open: InvoiceRow | null = null;
  let setOpen!: (next: (now: InvoiceRow | null) => InvoiceRow | null) => void;
  let lines = 0;
  function Page() {
    const [viewing, setViewing] = useState<InvoiceRow | null>({ id: "i1", rawStatus: "sent", customer: "Made Up Ltd", amountPaid: 0 } as unknown as InvoiceRow);
    [open, setOpen] = [viewing, setViewing];
    lines = useInvoiceView(viewing, setViewing, false).viewLines.length;
    return null;
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => { root.render(createElement(Page)); await flush(); });
  expect(h.answers).toHaveLength(1);
  await act(async () => { setOpen((now) => now && { ...now, amountPaid: 50 }); await flush(); });
  // Every read there is answers, the first one last.
  await act(async () => { for (const answer of [...h.answers].reverse()) answer(); await flush(); });
  expect(open).toMatchObject({ amountPaid: 50, issuerSnapshot: { name: "Example A Ltd" } });
  expect(lines).toBe(1);
});
