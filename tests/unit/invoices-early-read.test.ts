/**
 * BOUNDARY (module 4, Invoices): lib/invoices/list-early-read.ts on made-up rows with a stand-in client. Inputs: rows, answers held back.
 * Outputs: pass / fail only. Must not change: the newest invoices alone are always marked as a part; what is read ahead never replaces anything
 * kept, nor is it kept after a change or once the person has left; rows from before a change are not "unchanged".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ invoices: [] as Record<string, unknown>[], events: [] as Record<string, unknown>[], asked: [] as string[], held: [] as Array<() => void>, hold: false, fails: false }));

vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: (table: string) => {
      let range: [number, number] = [0, 0];
      const run = async () => {
        h.asked.push(`${table}:${range.join("-")}`);
        const rows = (table === "invoices" ? h.invoices : h.events).slice(range[0], range[1] + 1);
        if (h.hold) await new Promise<void>((go) => h.held.push(go));
        return h.fails ? { data: null, error: { code: "XX000", message: "boom" } } : { data: rows, error: null };
      };
      const query: Record<string, unknown> = { then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad), range: (from: number, to: number) => { range = [from, to]; return query; } };
      for (const step of ["select", "order", "eq", "not", "abortSignal"]) query[step] = () => query;
      return query;
    },
  },
}));

import { clearInvoiceListCache, type CachedInvoiceList, INVOICE_PAGE_SIZE, noteModule4Change, readModule4Cache, writeModule4Cache } from "@/lib/invoices/invoice-cache";
import { askInvoices, earlyRead, invoiceListOf, sameInvoices } from "@/lib/invoices/list-early-read";
import { forgetKeptLists } from "@/lib/kept-lists";
import { supabase } from "@/lib/supabase";

const many = (count: number): Row[] => Array.from({ length: count }, (_, i) => ({ id: `i${i}`, invoice_ref: `INV-${i}`, customer: "Acme", status: "sent", total: 12, amount_paid: 0 }));
const person = { owner: "org-a:u", orgId: "org-a", userId: "u", role: "office", path: "/invoices", params: new URLSearchParams() };
const ask = () => askInvoices(supabase!, "org-a", new AbortController().signal);
const ahead = (signal = new AbortController().signal) => earlyRead.ahead!.read(person, signal);
const kept = () => readModule4Cache<CachedInvoiceList>("org-a", "invoices");
const tick = () => new Promise((done) => setTimeout(done, 5));

beforeEach(() => { clearInvoiceListCache(); Object.assign(h, { invoices: [], events: [], asked: [], held: [], hold: false, fails: false }); });

describe("the read begun before the page is drawn", () => {
  it("brings every invoice, and with nothing to show the newest ones beside it, marked as a part", async () => {
    h.invoices = many(1_250);
    h.events = [{ id: "e1", invoice_id: "i3", delivery_notes: { dn_number: "DLN-7" } }];
    const asked = ask();
    expect(await asked.first).toMatchObject({ part: true });
    expect((await asked.first)!.rows).toHaveLength(INVOICE_PAGE_SIZE);
    const list = await asked.answer;
    expect([list.rows.length, list.truncated, list.part, list.autoDrafted.get("i3")]).toEqual([1_250, false, undefined, "DLN-7"]);
    expect(asked.land()).toBe(true);
  });

  it("asks for the second page together with the first, and for as many as were there last time", async () => {
    h.hold = true;
    void ask();
    await tick();
    expect(h.asked.filter((read) => read.startsWith("invoices")).sort()).toEqual(["invoices:0-99", "invoices:0-999", "invoices:999-1998"]);
    h.asked.length = 0;
    writeModule4Cache("org-a", "invoices", invoiceListOf(many(400), []));
    expect(ask().first).toBeUndefined();
    await tick();
    expect(h.asked.filter((read) => read.startsWith("invoices"))).toEqual(["invoices:0-999"]);
  });

  it("a short list has no first part, and a change made since it began is noticed", async () => {
    h.invoices = many(3);
    const asked = ask();
    const first = vi.fn();
    void asked.first!.then(first);
    expect((await asked.answer).rows).toHaveLength(3);
    await tick();
    expect(first).not.toHaveBeenCalled();
    noteModule4Change("org-a");
    expect(asked.land()).toBe(false);
  });

  it("a failed read is a failure, never an empty list", async () => {
    h.fails = true;
    await expect(ask().answer).rejects.toMatchObject({ code: "XX000" });
  });
});

describe("read ahead", () => {
  it("keeps the newest page only, marked as a part unless it is every one", async () => {
    h.invoices = many(1_250);
    await ahead();
    expect(h.asked).toEqual(["invoices:0-99"]);
    expect([kept()!.rows.length, kept()!.part]).toEqual([INVOICE_PAGE_SIZE, true]);
    clearInvoiceListCache();
    h.invoices = many(3);
    await ahead();
    expect([kept()!.rows.length, kept()!.part]).toEqual([3, undefined]);
  });

  it("never over what a visit kept, after a change, once stopped, or for a person who has left", async () => {
    h.invoices = many(3);
    h.hold = true;
    const visited = invoiceListOf(many(1), []);
    const stop = new AbortController();
    for (const [meanwhile, left] of [[() => writeModule4Cache("org-a", "invoices", visited), visited], [() => noteModule4Change("org-a"), null], [() => forgetKeptLists(), null], [() => stop.abort(), null]] as const) {
      clearInvoiceListCache();
      const coming = ahead(stop.signal);
      await tick();
      meanwhile();
      h.held.splice(0).forEach((go) => go());
      await coming;
      expect(kept()).toBe(left);
    }
  });

  it("is only for the views that may open Invoices, and only while nothing is kept", () => {
    const roles = ["admin", "office", "workshop", "viewer", null];
    expect(roles.map((role) => earlyRead.question({ ...person, role }) !== null)).toEqual([true, true, false, false, false]);
    expect(roles.map((role) => earlyRead.ahead!.needed({ ...person, role }))).toEqual([true, true, false, false, false]);
    writeModule4Cache("org-a", "invoices", invoiceListOf([], []));
    expect(earlyRead.ahead!.needed(person)).toBe(false);
  });
});

describe("a fresh list beside the one on the screen", () => {
  const shown = invoiceListOf(many(3), []);
  it("is the same only when every invoice, field, note and the order are; a part never is", () => {
    expect(sameInvoices(shown, invoiceListOf(many(3), []))).toBe(shown);
    const paid = many(3);
    paid[1].amount_paid = 5;
    for (const fresh of [invoiceListOf(paid, []), invoiceListOf(many(4), []), invoiceListOf(many(3).reverse(), []), invoiceListOf(many(3), [{ invoice_id: "i1" }])]) expect(sameInvoices(shown, fresh)).toBe(fresh);
    const fresh = invoiceListOf(many(3), []);
    expect(sameInvoices({ ...shown, part: true }, fresh)).toBe(fresh);
  });
});
