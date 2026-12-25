/**
 * BOUNDARY: unit tests for the read-only batch / cast traceability lookup (lib/jobs/batch-traceability.ts and
 * components/jobs/batch-traceability-dialog.tsx). LIKE wildcard escaping, short input makes no query, a batch fanning out over several
 * jobs to their POs, inspections, delivery notes and customers, hiddenSections gating, role gating, no money columns, fail-closed reads
 * and the CSV. The client is a fake that records every call; nothing here writes.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: "admin", hiddenSections: [] }) }));

import { BatchTraceabilityButton } from "@/components/jobs/batch-traceability-button";
import { BatchTraceTree, TRACE_INCOMPLETE_TEXT } from "@/components/jobs/batch-traceability-dialog";
import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { DESPATCH_CSV_COLUMNS, canUseBatchTraceability, despatchCsvRows, escapeLike, loadBatchTraceability, traceTerm } from "@/lib/jobs/batch-traceability";
import { toCsv } from "@/lib/spreadsheet";

type Row = Record<string, unknown>;
type Call = { table: string; select?: string; filters: [string, string, unknown][] };

/** A fake read client: applies eq / in / is / ilike (contains, case-insensitive, on the unescaped text) to in-memory rows. */
function fakeClient(tables: Record<string, Row[]>, failOn: string | null = null) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      const call: Call = { table, filters: [] };
      calls.push(call);
      const builder = {
        select: (columns: string) => { call.select = columns; return builder; },
        eq: (c: string, v: unknown) => { call.filters.push(["eq", c, v]); return builder; },
        in: (c: string, v: unknown[]) => { call.filters.push(["in", c, v]); return builder; },
        is: (c: string, v: unknown) => { call.filters.push(["is", c, v]); return builder; },
        ilike: (c: string, v: string) => { call.filters.push(["ilike", c, v]); return builder; },
        order: () => builder,
        range: async (from: number, to: number) => {
          if (table === failOn) return { data: null, error: { message: "boom" } };
          const rows = (tables[table] ?? []).filter((row) => call.filters.every(([op, c, v]) => {
            if (op === "eq") return row[c] === v;
            if (op === "in") return (v as unknown[]).includes(row[c]);
            if (op === "is") return (row[c] ?? null) === v;
            const needle = String(v).slice(1, -1).replace(/\\(.)/g, "$1").toLowerCase();
            return String(row[c] ?? "").toLowerCase().includes(needle);
          }));
          return { data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null };
        },
      };
      return builder;
    },
  };
  return { client, calls };
}

const TABLES: Record<string, Row[]> = {
  jobs: [
    { id: "j1", job_no: "J-101", customer: "Acme", description: "Shaft", heat_cast_no: "HC-7781", material_cert_no: "MC-1", finished_at: "2026-11-01" },
    { id: "j2", job_no: "J-102", customer: "Bolt Ltd", description: "Flange", heat_cast_no: "hc-7781/B", material_cert_no: "", finished_at: null },
    { id: "j3", job_no: "J-103", customer: "Other", description: "Pin", heat_cast_no: "ZZ", material_cert_no: "CERT-HC-7781", finished_at: null },
    { id: "j4", job_no: "J-104", customer: "Nope", description: "", heat_cast_no: "X", material_cert_no: "Y", finished_at: null },
  ],
  purchase_orders: [
    { id: "p1", job_id: "j1", po_ref: "PO-1", supplier: "Steel Co", status: "received", order_date: "2026-10-01", received_at: "2026-10-05", total_value: 999 },
  ],
  job_inspections: [
    { id: "i1", job_id: "j1", result: "pass", release_decision: "released", inspected_at: "2026-11-02T10:00:00Z", inspector_name: "Sam", concession_reason: null },
    { id: "i2", job_id: "j2", result: "concession", release_decision: "released", inspected_at: "2026-11-03T10:00:00Z", inspector_name: "Ann", concession_reason: "Cosmetic" },
  ],
  delivery_notes: [
    { id: "d1", job_id: "j1", job_ref: "J-101", dn_number: "DN-1", customer: "Acme", delivery_date: "2026-11-04", status: "delivered" },
    { id: "d2", job_id: "j2", job_ref: null, dn_number: "DN-2", customer: "Bolt Ltd", delivery_date: "2026-11-05", status: "despatched" },
    { id: "d3", job_id: null, job_ref: "J-103", dn_number: "DN-3", customer: "Other", delivery_date: null, ship_date: "2026-11-06", status: "signed" },
    { id: "d4", job_id: "j4", job_ref: "J-103", dn_number: "DN-4", customer: "Nope", delivery_date: "2026-11-07", status: "signed" },
  ],
};

describe("search text", () => {
  it("escapes LIKE wildcards so they match themselves", () => {
    expect(escapeLike("50%_off\\x")).toBe("50\\%\\_off\\\\x");
    expect(escapeLike("A*B")).toBe("A_B");
    expect(escapeLike("HC-7781")).toBe("HC-7781");
  });

  it("needs at least 2 characters (trimmed)", () => {
    expect(traceTerm("")).toBeNull();
    expect(traceTerm(" a ")).toBeNull();
    expect(traceTerm(null)).toBeNull();
    expect(traceTerm(" ab ")).toBe("ab");
  });

  it("a short search makes no query", async () => {
    const { client, calls } = fakeClient(TABLES);
    expect(await loadBatchTraceability(client, { term: "a", role: "admin", has124: true })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("uses two separate ilike filters with the escaped pattern, never .or()", async () => {
    const { client, calls } = fakeClient(TABLES);
    await loadBatchTraceability(client, { term: "5%", role: "admin", has124: true });
    const ilikes = calls.flatMap((c) => c.filters.filter((f) => f[0] === "ilike").map((f) => [f[1], f[2]]));
    expect(ilikes).toEqual([["heat_cast_no", "%5\\%%"], ["material_cert_no", "%5\\%%"]]);
    expect(Object.keys(fakeClient({}).client.from("jobs"))).not.toContain("or");
  });
});

describe("loadBatchTraceability", () => {
  it("is admin and office only: other roles make zero queries", async () => {
    expect(canUseBatchTraceability("admin")).toBe(true);
    expect(canUseBatchTraceability("office")).toBe(true);
    for (const role of ["workshop", "viewer", null]) {
      expect(canUseBatchTraceability(role)).toBe(false);
      const { client, calls } = fakeClient(TABLES);
      expect(await loadBatchTraceability(client, { term: "HC-7781", role, has124: true })).toBeNull();
      expect(calls).toEqual([]);
    }
  });

  it("fans a batch out over several jobs to POs, inspections, delivery notes and customers", async () => {
    const { client } = fakeClient(TABLES);
    const result = (await loadBatchTraceability(client, { term: "hc-7781", role: "office", has124: true }))!;
    expect(result.nodes.map((n) => n.job.jobNo)).toEqual(["J-101", "J-102", "J-103"]);
    expect(result.nodes[0].pos.map((p) => p.supplier)).toEqual(["Steel Co"]);
    expect(result.nodes[1].inspections[0]).toMatchObject({ result: "concession", concessionReason: "Cosmetic" });
    // DN-3 is a legacy hand-made note (job_ref only, no job_id); DN-4 repeats the text but is keyed to another job, so it is not matched.
    expect(result.despatches.map((d) => d.dnNumber)).toEqual(["DN-3", "DN-2", "DN-1"]);
    expect(result.nodes[2].deliveries.map((d) => d.dnNumber)).toEqual(["DN-3"]);
    expect(result.customers).toEqual(["Acme", "Bolt Ltd", "Other"]);
    expect(result).toMatchObject({ posHidden: false, deliveriesHidden: false, posUnavailable: false, truncated: false });
  });

  it("never selects a money column", async () => {
    const { client, calls } = fakeClient(TABLES);
    await loadBatchTraceability(client, { term: "HC-7781", role: "admin", has124: true });
    for (const call of calls) expect(call.select ?? "").not.toMatch(/total|value|price|subtotal|cost|amount|vat/);
  });

  it("does not read hidden sections, and says they are hidden (not 'none')", async () => {
    const { client, calls } = fakeClient(TABLES);
    const result = (await loadBatchTraceability(client, { term: "HC-7781", role: "admin", hiddenSections: ["purchase-orders", "delivery-notes"], has124: true }))!;
    expect(calls.map((c) => c.table)).not.toContain("purchase_orders");
    expect(calls.map((c) => c.table)).not.toContain("delivery_notes");
    expect(result).toMatchObject({ posHidden: true, deliveriesHidden: true, despatches: [] });
    const html = renderToStaticMarkup(createElement(BatchTraceTree, { result }));
    expect(html).toContain("Delivery notes are hidden for you");
    expect(html).toContain("Supplier purchase orders are hidden for you");
    expect(html).not.toContain("not despatched");
  });

  it("without migration 124 purchase orders are not read and reported as unavailable", async () => {
    const { client, calls } = fakeClient(TABLES);
    const result = (await loadBatchTraceability(client, { term: "HC-7781", role: "admin", has124: false }))!;
    expect(calls.map((c) => c.table)).not.toContain("purchase_orders");
    expect(result.posUnavailable).toBe(true);
  });

  it("throws on any failed read (the dialog shows Retry, never an empty result)", async () => {
    for (const table of ["jobs", "purchase_orders", "job_inspections", "delivery_notes"]) {
      const { client } = fakeClient(TABLES, table);
      await expect(loadBatchTraceability(client, { term: "HC-7781", role: "admin", has124: true })).rejects.toBeTruthy();
    }
  });

  it("flags a capped list as incomplete", async () => {
    const many = Array.from({ length: MAX_LIST_ROWS + 1 }, (_, i) => ({ id: `j${i}`, job_no: `J${i}`, heat_cast_no: "HC-1", material_cert_no: "" }));
    const { client } = fakeClient({ jobs: many });
    const result = (await loadBatchTraceability(client, { term: "HC-1", role: "admin", has124: false }))!;
    expect(result.truncated).toBe(true);
    expect(renderToStaticMarkup(createElement(BatchTraceTree, { result }))).toContain(TRACE_INCOMPLETE_TEXT);
  });
});

describe("despatch CSV", () => {
  it("one row per despatch, with job, cast and inspection, and no prices", async () => {
    const { client } = fakeClient(TABLES);
    const result = (await loadBatchTraceability(client, { term: "HC-7781", role: "admin", has124: true }))!;
    const csv = toCsv(DESPATCH_CSV_COLUMNS, despatchCsvRows(result));
    const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Delivery note,Despatch date,Customer,Delivery note status,Job,Heat / cast no.,Material cert no.,Latest inspection,Release decision");
    expect(lines).toHaveLength(4);
    expect(lines[2]).toBe("DN-2,2026-11-05,Bolt Ltd,despatched,J-102,hc-7781/B,,concession,released");
    expect(csv).not.toContain("999");
  });
});

describe("BatchTraceabilityButton", () => {
  it("renders nothing without Supabase", () => {
    expect(renderToStaticMarkup(createElement(BatchTraceabilityButton))).toBe("");
  });
});
