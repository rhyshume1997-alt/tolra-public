/**
 * BOUNDARY (module 3, Quotes, and module 4, Invoices): how many answers the panels of an opened quote or invoice wait for, one after another.
 * Inputs: a stand-in database that answers everything asked for so far, one round at a time. Output: pass / fail only.
 * Proves: reads that don't need each other's answer are asked for together, and what is found is the same as when they were asked in a row.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { readProgress } from "@/components/progress/customer-progress";
import { loadQuoteAcceptance } from "@/lib/acceptance-load";

type Row = Record<string, unknown>;
let tables: Record<string, Row[] | "fails">;
/** What each round asked for: a new round starts once everything asked for before it has been answered. */
let rounds: string[][];
let held: (() => void)[];

const db = {
  from: (table: string) => {
    const where: [string, (value: unknown) => boolean][] = [];
    let one = false;
    const run = () => new Promise<{ data: unknown; error: unknown }>((done) => {
      if (!held.length) rounds.push([]);
      rounds[rounds.length - 1].push(table);
      held.push(() => {
        const rows = tables[table] ?? [];
        if (rows === "fails") { done({ data: null, error: { message: "boom" } }); return; }
        const found = rows.filter((row) => where.every(([column, ok]) => !(column in row) || ok(row[column])));
        done({ data: one ? found[0] ?? null : found, error: null });
      });
    });
    const query: Row = { then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad) };
    for (const step of ["select", "order", "limit", "gte", "or"]) query[step] = () => query;
    query.eq = (column: string, value: unknown) => { where.push([column, (v) => v === value]); return query; };
    query.in = (column: string, values: unknown[]) => { where.push([column, (v) => values.includes(v)]); return query; };
    query.maybeSingle = () => { one = true; return query; };
    return query;
  },
} as unknown as SupabaseClient;

async function finish<T>(work: Promise<T>): Promise<T> {
  let over = false;
  void work.finally(() => { over = true; });
  while (!over) {
    await new Promise((next) => setTimeout(next, 0));
    held.splice(0).forEach((answer) => answer());
  }
  return work;
}

beforeEach(() => {
  rounds = [];
  held = [];
  tables = {
    quotes: [{ id: "q1", quote_ref: "QUO-0001", status: "sent", rfq_id: "r1", customer: "Acme", created_at: "2026-12-01T09:00:00Z" }],
    jobs: [{ id: "j1", quote_id: "q1", job_no: "J-1", status: "open", finished_at: null }, { id: "j2", quote_id: "q1", job_no: "J-2", status: "open", finished_at: null }],
    invoices: [{ id: "i1", job_id: "j1", quote_ref: null, invoice_ref: "INV-1", status: "sent", total: 10, amount_paid: 0 }],
    customers: [{ email: "buyer@acme.example", name: "Acme" }],
    rfqs: [{ id: "r1", email: "other@acme.example" }],
  };
});

describe("Customer progress", () => {
  it("of a quote: the quote and its jobs together, then the rest", async () => {
    const found = await finish(readProgress(db as never, { quoteId: "q1" }));
    expect(rounds).toHaveLength(2);
    expect([...rounds[0]].sort()).toEqual(["jobs", "quotes"]);
    expect(found!.jobs!.map((job) => job.jobNo)).toEqual(["J-1", "J-2"]);
  });

  it("of an invoice whose job the page already knows: three waits instead of five, and the same answer without knowing it", async () => {
    const known = await finish(readProgress(db as never, { invoiceId: "i1", invoiceJobId: "j1" }));
    expect(rounds).toHaveLength(3);
    const unknown = await finish(readProgress(db as never, { invoiceId: "i1" }));
    expect(known).toEqual(unknown);
    expect(known!.quote?.ref).toBe("QUO-0001");
  });

  it("the invoice's job as it is now decides, not the one the page knew", async () => {
    tables.jobs = [{ id: "j1", quote_id: "q1", job_no: "J-1" }, { id: "old", quote_id: "q9", job_no: "J-9" }];
    const found = await finish(readProgress(db as never, { invoiceId: "i1", invoiceJobId: "old" }));
    expect(found!.quote?.id).toBe("q1");
    expect(found!.jobs!.map((job) => job.jobNo)).toEqual(["J-1"]);
  });

  it("nothing is shown when the quote or the invoice can't be read", async () => {
    tables.quotes = "fails";
    expect(await finish(readProgress(db as never, { quoteId: "q1" }))).toBeNull();
    tables.invoices = "fails";
    expect(await finish(readProgress(db as never, { invoiceId: "i1", invoiceJobId: "j1" }))).toBeNull();
  });
});

describe("the customer has said yes", () => {
  const yes = { id: "m1", rfq_id: "r1", from_address: "other@acme.example", subject: "Re: QUO-0001", body_text: "Please go ahead with QUO-0001.", received_at: "2026-12-02T09:00:00Z", kind: null };

  it("the customer, the RFQ and the linked e-mails are asked for together; an address known only from the RFQ still counts", async () => {
    tables.inbound_emails = [yes];
    const found = await finish(loadQuoteAcceptance(db, "q1"));
    expect(rounds.map((round) => [...round].sort())).toEqual([["quotes"], ["customers", "inbound_emails", "rfqs"], ["inbound_emails"]]);
    expect(found.suggestions).toHaveLength(1);
  });

  it("without the customer's address the RFQ's is still used, and without either nothing is suggested", async () => {
    tables.inbound_emails = [yes];
    tables.customers = "fails";
    expect((await finish(loadQuoteAcceptance(db, "q1"))).suggestions).toHaveLength(1);
    tables.rfqs = "fails";
    expect(await finish(loadQuoteAcceptance(db, "q1"))).toMatchObject({ quoteRef: "QUO-0001", suggestions: [] });
  });
});
