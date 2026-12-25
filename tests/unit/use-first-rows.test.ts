// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shared UI): how many rows of a long list are drawn, and when, with made-up rows and no database.
 * Inputs / outputs: the hook's own, and the lists that use it; pass / fail only. Must not change: every row ends up drawn, whether or not the fresh ones ever come.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("@/components/column-toggle", () => ({ ColumnToggle: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => "/customers", useSearchParams: () => new URLSearchParams() }));

import { CustomersRedesign } from "@/components/customers/customers-redesign";
import { DeliveryNoteTable } from "@/components/delivery-notes/delivery-note-table";
import { PurchaseOrderTable } from "@/components/purchase-orders/purchase-order-table";
import type { KnownCustomer } from "@/lib/customers";
import { FIRST_ROWS, HELD_MS, useFirstRows } from "@/lib/use-first-rows";

let root: Root;
let host: HTMLElement;
let drawn: number[] = [];
const Rows = ({ count, held }: { count: number; held?: boolean }) => { drawn.push(useFirstRows(count, held)); return null; };
const draw = async (element: Parameters<Root["render"]>[0]) => { await act(async () => root.render(element)); };
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  drawn = [];
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); });

describe("the rows drawn now", () => {
  it("the first ones at once, then all of them; a short list is drawn whole", async () => {
    await draw(createElement(Rows, { count: 50 }));
    expect(drawn[0]).toBe(FIRST_ROWS);
    expect(drawn.at(-1)).toBe(50);
    await draw(createElement(Rows, { key: "short", count: 7 }));
    expect(drawn.at(-1)).toBe(7);
  });

  it("last visit's rows on a page a tap opened: the rest waits for the fresh ones", async () => {
    await draw(createElement(Rows, { count: 50, held: true }));
    await wait(HELD_MS - 1);
    expect(Math.max(...drawn)).toBe(FIRST_ROWS);
    await draw(createElement(Rows, { count: 50, held: false }));
    expect(drawn.at(-1)).toBe(50);
  });

  it("but never longer than HELD_MS, when the fresh ones are slow or never come", async () => {
    await draw(createElement(Rows, { count: 50, held: true }));
    await wait(HELD_MS);
    expect(drawn.at(-1)).toBe(50);
  });
});

describe("the customers list", () => {
  const customers = Array.from({ length: 45 }, (_, n) => ({ id: `c${n}`, name: `Made-up Customer ${n}`, contactName: "", email: "", phone: "", address: "", notes: "" }) as unknown as KnownCustomer);
  const list = (props: { updating: boolean; tapped: boolean }) => createElement(CustomersRedesign, {
    customers, isVisible: () => true, view: "table" as never, setView: () => {}, loading: false, error: null, load: async () => {}, emptyTitle: "None",
    add: () => {}, toolbar: null, phaseFilter: null, dialog: null, details: () => null, actions: () => null, ...props,
  });
  const names = () => new Set(host.textContent?.match(/Made-up Customer \d+/g) ?? []).size;

  it("holds the rest back only for a tap, only while last visit's rows are shown", async () => {
    await draw(list({ updating: true, tapped: true }));
    expect(names()).toBe(FIRST_ROWS);
    await draw(list({ updating: false, tapped: true }));
    expect(names()).toBe(45);
  });

  it("Back is never held: the page needs its height to go to the same place", async () => {
    await draw(list({ updating: true, tapped: false }));
    expect(names()).toBe(45);
  });
});

describe("the purchase orders and delivery notes tables", () => {
  const rows = Array.from({ length: 45 }, (_, n) => ({ id: `r${n}`, ref: `REF-${n}`, supplier: "Made-up Supplier", customer: "Made-up Customer", date: "2026-01-05", delivery: "2026-01-06", status: "draft", items: [], value: 0 }));
  const shared = {
    rows: rows as never, total: 45, view: "table", vat: { registered: true, standardRate: 20 }, phaseOf: () => "current" as never, manual: new Map(), drawnTicked: false,
    onHeader: () => {}, isTicked: () => false, actions: {} as never, isVisible: (key: string) => key === "ref", saving: false, canArchive: false, canEmail: false,
    setArchive: (async () => {}) as never, onTick: () => {}, invoiceOf: () => null,
  };
  const refs = () => host.querySelectorAll("tbody tr").length;

  for (const [name, table] of [["purchase orders", PurchaseOrderTable], ["delivery notes", DeliveryNoteTable]] as const) {
    it(`${name}: held at the first rows, then all of them, and never held unless asked`, async () => {
      const list = (held?: boolean, key = "a") => createElement(table as never, { ...shared, held, key } as never);
      await draw(list(true));
      expect(refs()).toBe(FIRST_ROWS);
      await draw(list(false));
      expect(refs()).toBe(45);
      await draw(list(undefined, "b"));
      expect(refs()).toBe(45);
    });
  }

  it("each page holds its rows only when a tap opened it and last visit's list is being checked", () => {
    const page = (name: string) => readFileSync(join(__dirname, "..", "..", "app", "(dashboard)", name, "page.tsx"), "utf8");
    for (const name of ["purchase-orders", "delivery-notes"]) {
      expect(page(name)).toContain(`useState(() => openedByTap("/${name}"))`);
      expect(page(name)).toContain("held={tapped && updating}");
    }
    expect(page("customers")).toContain('useState(() => openedByTap("/customers"))');
    expect(page("customers")).toContain("tapped={tapped}");
  });
});
