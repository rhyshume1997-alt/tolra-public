/**
 * Unit tests for lib/part-quote-history.ts: LIKE wildcard escaping, short-input skip, pre-068 gate,
 * part + drawing deduplication, excludeQuoteId, newest-first sorting, effective expired status, and fail-closed errors.
 */
import { describe, expect, it } from "vitest";

import { escapeLikePattern, loadPartQuoteHistory } from "@/lib/part-quote-history";

type QueryCall = { table: string; column?: string; pattern?: string; ids?: string[] };

function makeClient(handlers: {
  lines?: (call: QueryCall) => { data: Record<string, unknown>[] | null; error: unknown };
  quotes?: (call: QueryCall) => { data: Record<string, unknown>[] | null; error: unknown };
}) {
  const calls: QueryCall[] = [];
  const client = {
    from(table: string) {
      const call: QueryCall = { table };
      calls.push(call);
      const run = () => {
        if (table === "quote_line_items") return Promise.resolve(handlers.lines ? handlers.lines(call) : { data: [], error: null });
        if (table === "quotes") return Promise.resolve(handlers.quotes ? handlers.quotes(call) : { data: [], error: null });
        return Promise.resolve({ data: [], error: null });
      };
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.ilike = (col: string, pattern: string) => { call.column = col; call.pattern = pattern; return b; };
      b.in = (_col: string, ids: string[]) => { call.ids = ids; return run(); };
      b.order = () => b;
      b.limit = () => run();
      return b;
    },
  };
  return { client, calls };
}

describe("escapeLikePattern", () => {
  it("escapes %, _ and \\ for exact case-insensitive ilike matching", () => {
    expect(escapeLikePattern("100%_A\\B")).toBe("100\\%\\_A\\\\B");
    expect(escapeLikePattern("DWG-042")).toBe("DWG-042");
  });
});

describe("loadPartQuoteHistory", () => {
  it("skips database queries when both part and drawing are blank or shorter than 2 chars", async () => {
    const { client, calls } = makeClient({});
    expect(await loadPartQuoteHistory(client, { part: "A", drawing: " " }, { has068: async () => true })).toEqual({
      matches: [],
      totalMatches: 0,
    });
    expect(calls).toHaveLength(0);
  });

  it("returns empty without querying when migration 068 is not present", async () => {
    const { client, calls } = makeClient({});
    expect(await loadPartQuoteHistory(client, { part: "PN-100" }, { has068: async () => false })).toEqual({
      matches: [],
      totalMatches: 0,
    });
    expect(calls).toHaveLength(0);
  });

  it("escapes LIKE wildcards, deduplicates part + drawing matches, excludes current quote, and sorts newest first", async () => {
    const sharedLine = {
      id: "l-2",
      quote_id: "q-2",
      description: "Bracket",
      quantity: 10,
      unit_price: 45.5,
      part_number: "PN_100%",
      drawing_number: "DWG-9",
      drawing_revision: "B",
      created_at: "2026-10-10T10:00:00Z",
    };
    const olderLine = {
      id: "l-1",
      quote_id: "q-1",
      description: "Bracket",
      quantity: 5,
      unit_price: 52,
      part_number: "PN_100%",
      drawing_number: null,
      drawing_revision: null,
      created_at: "2026-08-01T10:00:00Z",
    };
    const currentQuoteLine = {
      id: "l-cur",
      quote_id: "q-current",
      description: "Bracket",
      quantity: 10,
      unit_price: 40,
      part_number: "PN_100%",
      drawing_number: "DWG-9",
      drawing_revision: "C",
      created_at: "2026-11-01T10:00:00Z",
    };

    const { client, calls } = makeClient({
      lines: (call) => {
        if (call.column === "part_number") return { data: [currentQuoteLine, sharedLine, olderLine], error: null };
        if (call.column === "drawing_number") return { data: [currentQuoteLine, sharedLine], error: null };
        return { data: [], error: null };
      },
      quotes: () => ({
        data: [
          { id: "q-1", quote_ref: "Q-1001", customer: "Acme", status: "sent", valid_until: "2026-09-01", created_at: "2026-08-01T09:00:00Z" },
          { id: "q-2", quote_ref: "Q-1042", customer: "Beta", status: "accepted", valid_until: "2026-11-30", created_at: "2026-10-10T09:00:00Z" },
        ],
        error: null,
      }),
    });

    const result = await loadPartQuoteHistory(
      client,
      { part: " PN_100% ", drawing: "DWG-9", excludeQuoteId: "q-current" },
      { today: "2026-11-11", has068: async () => true },
    );

    // Wildcards escaped in ilike calls
    expect(calls[0]).toMatchObject({ table: "quote_line_items", column: "part_number", pattern: "PN\\_100\\%" });
    expect(calls[1]).toMatchObject({ table: "quote_line_items", column: "drawing_number", pattern: "DWG-9" });
    // Excluded current quote never requested from quotes
    expect(calls[2].ids).toEqual(["q-2", "q-1"]);

    expect(result.totalMatches).toBe(2);
    expect(result.matches).toEqual([
      {
        lineId: "l-2",
        quoteId: "q-2",
        quoteRef: "Q-1042",
        customer: "Beta",
        status: "accepted",
        quotedAt: "2026-10-10T09:00:00Z",
        description: "Bracket",
        quantity: 10,
        unitPrice: 45.5,
        partNumber: "PN_100%",
        drawingNumber: "DWG-9",
        drawingRevision: "B",
      },
      {
        lineId: "l-1",
        quoteId: "q-1",
        quoteRef: "Q-1001",
        customer: "Acme",
        status: "expired",
        quotedAt: "2026-08-01T09:00:00Z",
        description: "Bracket",
        quantity: 5,
        unitPrice: 52,
        partNumber: "PN_100%",
        drawingNumber: null,
        drawingRevision: null,
      },
    ]);
  });

  it("respects limit while reporting totalMatches", async () => {
    const lines = Array.from({ length: 7 }, (_, i) => ({
      id: `l-${i}`,
      quote_id: `q-${i}`,
      description: "Pin",
      quantity: 1,
      unit_price: 10 + i,
      part_number: "PIN-1",
      drawing_number: null,
      drawing_revision: null,
      created_at: `2026-0${i + 1}-01T10:00:00Z`,
    }));
    const quotes = Array.from({ length: 7 }, (_, i) => ({
      id: `q-${i}`,
      quote_ref: `Q-10${i}`,
      customer: "Acme",
      status: "sent",
      valid_until: "2026-12-31",
      created_at: `2026-0${i + 1}-01T09:00:00Z`,
    }));
    const { client } = makeClient({
      lines: () => ({ data: lines, error: null }),
      quotes: () => ({ data: quotes, error: null }),
    });
    const result = await loadPartQuoteHistory(client, { part: "PIN-1" }, { limit: 3, today: "2026-11-11", has068: async () => true });
    expect(result.totalMatches).toBe(7);
    expect(result.matches).toHaveLength(3);
    expect(result.matches.map((m) => m.quoteRef)).toEqual(["Q-106", "Q-105", "Q-104"]);
  });

  it("throws on line or quote query errors so callers fail closed", async () => {
    const err1 = makeClient({ lines: () => ({ data: null, error: new Error("rls fail") }) });
    await expect(loadPartQuoteHistory(err1.client, { part: "PN-1" }, { has068: async () => true })).rejects.toThrow("rls fail");

    const err2 = makeClient({
      lines: () => ({
        data: [{ id: "l-1", quote_id: "q-1", description: "X", quantity: 1, unit_price: 5, part_number: "PN-1", drawing_number: null, drawing_revision: null, created_at: "2026-10-01T00:00:00Z" }],
        error: null,
      }),
      quotes: () => ({ data: null, error: new Error("quotes fail") }),
    });
    await expect(loadPartQuoteHistory(err2.client, { part: "PN-1" }, { has068: async () => true })).rejects.toThrow("quotes fail");
  });
});
