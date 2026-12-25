/**
 * BOUNDARY (tests only): the delivery notes the dashboard's Needs attention list asks for.
 * Inputs: made-up delivery notes in every status, invoiced or not, with dates missing, old and new; a stand-in database that applies the filters it
 * is sent. Outputs: pass/fail.
 * Must not change: the sections are the same, to the word, as from every note; only notes the rules can't list are left out of the read.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AttentionInput, type AttentionRole, buildAttention } from "@/lib/attention-items";
import { DELIVERY_NOTES_FILTER, loadAttention } from "@/lib/attention-load";

type Row = Record<string, unknown>;
const TODAY = "2026-11-20";
const ago = (days: number) => new Date(Date.parse(`${TODAY}T10:00:00Z`) - days * 86_400_000).toISOString();

const NOTES: Row[] = [];
for (const status of ["awaiting", "despatched", "delivered", "signed", "cancelled", "Awaiting", null])
  for (const invoice_id of [null, "11111111-1111-4111-8111-111111111111"])
    for (const delivery_date of [null, ago(0).slice(0, 10), ago(3).slice(0, 10), ago(365).slice(0, 10), ago(366).slice(0, 10)])
      for (const created of [0, 2, 400]) for (const updated of [null, ago(1), ago(2), ago(40), ago(500)])
        NOTES.push({ id: `n-${String((NOTES.length * 7919) % 100_003).padStart(6, "0")}`, dn_number: `DLN-${NOTES.length}`, customer: `Customer ${NOTES.length % 9}`, status, invoice_id, delivery_date, created_at: ago(created), updated_at: updated });

/** One PostgREST term, as the delivery note read uses them. */
function term(row: Row, text: string): boolean {
  const [column, op, value] = text.split(".");
  if (op === "is" && value === "null") return (row[column] ?? null) === null;
  if (op === "eq") return row[column] === value;
  throw new Error(`not a filter this test knows: ${text}`);
}

/** Applies in, or, order and range as the database does; every table but delivery notes is empty. */
function database(notes: Row[]) {
  const sent: { rows: number; order: string[] } = { rows: 0, order: [] };
  const from = (table: string) => {
    let rows = table === "delivery_notes" ? [...notes] : [];
    const order: Array<{ column: string; up: boolean }> = [];
    let range: [number, number] = [0, Infinity];
    const builder: Record<string, unknown> = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === "then") return (done: (v: unknown) => void) => {
          rows.sort((a, b) => {
            for (const { column, up } of order) {
              const [x, y] = [a[column] ?? null, b[column] ?? null];
              if (x === y) continue;
              const first = x === null ? 1 : y === null ? -1 : String(x) < String(y) ? -1 : 1; // the database puts "none" last going up, first going down
              return up ? first : -first;
            }
            return 0;
          });
          const data = rows.slice(range[0], Math.min(range[1] + 1, range[0] + 1_000));
          if (table === "delivery_notes") { sent.rows += data.length; sent.order = order.map((o) => `${o.column} ${o.up ? "up" : "down"}`); }
          return Promise.resolve({ data, error: null }).then(done);
        };
        if (prop === "in") return (column: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[column])); return builder; };
        if (prop === "or") return (filter: string) => { rows = rows.filter((row) => filter.split(",").some((t) => term(row, t))); return builder; };
        if (prop === "order") return (column: string, options?: { ascending?: boolean }) => { order.push({ column, up: options?.ascending !== false }); return builder; };
        if (prop === "range") return (a: number, b: number) => { range = [a, b]; return builder; };
        return () => builder;
      },
    });
    return builder;
  };
  return { client: { from, rpc: async () => ({ data: [], error: null }) } as unknown as SupabaseClient, sent };
}
const NOTHING: AttentionInput = { quotes: [], rfqs: [], quotedRfqIds: [], purchaseOrders: [], lateJobs: [], finishedJobs: [], invoices: [], deliveryNotes: [], unbilledJobs: [], jobProblems: [] };
const ROLES: AttentionRole[] = ["admin", "office", "workshop", "viewer"];

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(`${TODAY}T10:00:00Z`)); });
afterEach(() => vi.useRealTimers());

describe("the delivery notes behind Needs attention", () => {
  it("gives the same sections as every note would, for every role", async () => {
    for (const role of ROLES) {
      const fromAll = buildAttention({ ...NOTHING, deliveryNotes: NOTES }, role, TODAY);
      expect(await loadAttention(database(NOTES).client, role), role).toEqual(fromAll);
    }
    const counts = buildAttention({ ...NOTHING, deliveryNotes: NOTES }, "admin", TODAY).filter((s) => s.id.startsWith("delivery")).map((s) => s.count);
    expect(Math.min(...counts)).toBeGreaterThan(5); // both rules have more than they list, so the first five are chosen, not just counted
  });

  it("leaves out only notes that change no section, one at a time", () => {
    const left = NOTES.filter((row) => !DELIVERY_NOTES_FILTER.split(",").some((t) => term(row, t)));
    expect(left.length).toBeGreaterThan(100);
    for (const role of ROLES) {
      const none = buildAttention(NOTHING, role, TODAY);
      for (const row of left) expect(buildAttention({ ...NOTHING, deliveryNotes: [row] }, role, TODAY), String(row.id)).toEqual(none);
    }
  });

  it("does not ask for notes sent out and invoiced, and asks for the rest newest first, then by id", async () => {
    const invoiced = Array.from({ length: 25_000 }, (_, i) => ({ id: `s-${i}`, status: "signed", invoice_id: "x", delivery_date: ago(9).slice(0, 10), created_at: ago(9), updated_at: ago(9) }));
    const { client, sent } = database([...invoiced, ...NOTES]);
    const sections = await loadAttention(client, "admin");
    expect(sent.rows).toBeLessThan(NOTES.length);
    expect(sent.order).toEqual(["delivery_date down", "id up"]);
    // More notes than one complete list may hold used to show "couldn't load" for good.
    expect(sections.filter((s) => s.failed)).toEqual([]);
  });

  it("still shows couldn't load, never a count, when more notes than a list may hold are waiting", async () => {
    const waiting = Array.from({ length: 20_001 }, (_, i) => ({ id: `w-${String(i).padStart(6, "0")}`, status: "awaiting", invoice_id: null, delivery_date: null, created_at: ago(9), updated_at: ago(9) }));
    const sections = await loadAttention(database(waiting).client, "workshop");
    expect(sections.find((s) => s.id === "delivery-awaiting")).toMatchObject({ failed: true, count: 0, items: [] });
  });
});
