/**
 * Pricing and profit, stage A2: the app side of the p176 tables and function, against a fake client (no network). Proves: only a verified missing
 * table or function reads as "not available yet" (a permission or other error is an error, never an empty view); the only write is the one function with
 * the exact argument names; lists are capped with a "more" flag and searched literally; database text is never shown.
 */
import { describe, expect, it } from "vitest";

import { isRatesNotApplied, listParties, loadRateSettings, loadRatesFor, RATES_LOAD_ERROR, RATES_NOT_AVAILABLE_MESSAGE, saveRates } from "@/lib/costing/pricing-rates-store";

type Reply = { data?: unknown; error?: { code?: string; message?: string; hint?: string } | null };
function fake(reply: Reply) {
  const calls: { op: string; args: unknown[] }[] = [];
  const result = { data: reply.data ?? null, error: reply.error ?? null };
  const chain: Record<string, unknown> = {};
  for (const op of ["select", "ilike", "order", "in"]) chain[op] = (...args: unknown[]) => { calls.push({ op, args }); return chain; };
  chain.limit = (...args: unknown[]) => { calls.push({ op: "limit", args }); return Promise.resolve(result); };
  (chain as { then: unknown }).then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
  const client = {
    from(name: string) { calls.push({ op: "from", args: [name] }); return chain; },
    rpc: async (name: string, args?: unknown) => { calls.push({ op: "rpc", args: [name, args] }); return result; },
  };
  return { client: client as never, calls };
}

describe("not applied", () => {
  it("only the verified missing-object errors", () => {
    for (const code of ["PGRST205", "PGRST202", "42P01", "42883"]) expect(isRatesNotApplied({ code })).toBe(true);
    expect(isRatesNotApplied({ message: "Could not find the table 'public.supplier_bought_in_rates' in the schema cache" })).toBe(true);
    for (const code of ["42501", "57014", "42703", "PGRST204", "PGRST301", "08006"]) expect(isRatesNotApplied({ code })).toBe(false);
    expect(isRatesNotApplied({ message: "relation \"other\" does not exist" })).toBe(false);
    expect(isRatesNotApplied(null)).toBe(false);
  });
  it("missing table: settings and rates say not applied; save too", async () => {
    expect(await loadRateSettings(fake({ error: { code: "PGRST205" } }).client)).toEqual({ status: "not_applied" });
    expect(await loadRatesFor(fake({ error: { code: "42P01" } }).client, "suppliers", ["a"])).toEqual({ status: "not_applied" });
    expect(await saveRates(fake({ error: { code: "PGRST202" } }).client, {}, 0)).toMatchObject({ kind: "not_applied", message: RATES_NOT_AVAILABLE_MESSAGE });
  });
  it("a real error (permission, timeout) is an error with a fixed sentence, never empty or not-applied", async () => {
    for (const code of ["42501", "57014"]) {
      expect(await loadRateSettings(fake({ error: { code, message: "secret db text" } }).client)).toEqual({ status: "error", message: RATES_LOAD_ERROR });
      expect(await loadRatesFor(fake({ error: { code } }).client, "customers", ["a"])).toEqual({ status: "error", message: RATES_LOAD_ERROR });
      expect(await listParties(fake({ error: { code } }).client, "suppliers", "", 50)).toEqual({ status: "error", message: RATES_LOAD_ERROR });
    }
    expect(await loadRateSettings(null)).toMatchObject({ status: "error" });
  });
});

describe("settings", () => {
  it("no row is version 0 and no fallback (nothing invented)", async () => {
    expect(await loadRateSettings(fake({ data: [] }).client)).toEqual({ status: "ok", version: 0, fallback: null });
  });
  it("numeric strings become numbers", async () => {
    expect(await loadRateSettings(fake({ data: [{ version: 3, fallback_bought_in_pct: "12.50" }] }).client)).toEqual({ status: "ok", version: 3, fallback: 12.5 });
  });
});

describe("lists", () => {
  it("reads id and name from the existing table, ordered, one extra row to know there is more", async () => {
    const rows = Array.from({ length: 51 }, (_, i) => ({ id: `id${i}`, name: `Name ${i}` }));
    const f = fake({ data: rows });
    const r = await listParties(f.client, "suppliers", "", 50);
    expect(r).toMatchObject({ status: "ok", more: true });
    if (r.status === "ok") expect(r.rows).toHaveLength(50);
    expect(f.calls[0]).toEqual({ op: "from", args: ["suppliers"] });
    expect(f.calls.find((c) => c.op === "limit")?.args).toEqual([51]);
    expect(f.calls.some((c) => c.op === "ilike")).toBe(false);
  });
  it("a search is an escaped ilike on the name; fewer than the cap means no more", async () => {
    const f = fake({ data: [{ id: "a", name: "Acme" }] });
    const r = await listParties(f.client, "customers", "50%", 50);
    expect(r).toEqual({ status: "ok", rows: [{ id: "a", name: "Acme" }], more: false });
    expect(f.calls.find((c) => c.op === "ilike")?.args).toEqual(["name", "%50\\%%"]);
  });
});

describe("rates for ids", () => {
  it("no ids means no query", async () => {
    const f = fake({ data: [] });
    expect(await loadRatesFor(f.client, "suppliers", [])).toEqual({ status: "ok", rates: {} });
    expect(f.calls).toHaveLength(0);
  });
  it("maps rows to ids; absent ids stay absent; reads the right table", async () => {
    const f = fake({ data: [{ customer_id: "c1", markup_pct: "25.00" }] });
    expect(await loadRatesFor(f.client, "customers", ["c1", "c2"])).toEqual({ status: "ok", rates: { c1: 25 } });
    expect(f.calls[0]).toEqual({ op: "from", args: ["customer_markup_rates"] });
  });
});

describe("save", () => {
  it("calls only save_pricing_rates with p_values and p_base_version", async () => {
    const f = fake({ data: { version: 2 } });
    const body = { fallbackBoughtInPct: 12, customers: [{ id: "c1", pct: 20 }] };
    expect(await saveRates(f.client, body, 1)).toMatchObject({ kind: "saved" });
    expect(f.calls).toEqual([{ op: "rpc", args: ["save_pricing_rates", { p_values: body, p_base_version: 1 }] }]);
  });
  it("a switched-off company gets plain words, and other 42501 refusals keep theirs (42501 + switch_off)", async () => {
    expect(await saveRates(fake({ error: { code: "42501", hint: "switch_off", message: "Costing is switched off for this company" } }).client, {}, 1))
      .toEqual({ kind: "refused", message: "This feature is switched off for your company." });
    expect(await saveRates(fake({ error: { code: "42501", message: "permission denied" } }).client, {}, 1)).toMatchObject({ kind: "refused", message: "You can't change these rates." });
    expect(await saveRates(fake({ error: { code: "42501", hint: "mfa_required" } }).client, {}, 1)).toMatchObject({ kind: "mfa" });
  });
  it("classifies refusals into fixed words", async () => {
    expect(await saveRates(fake({ error: { code: "40001", hint: "stale_version", message: "x" } }).client, {}, 1)).toMatchObject({ kind: "stale" });
    expect(await saveRates(fake({ error: { code: "42501", hint: "mfa_required" } }).client, {}, 1)).toMatchObject({ kind: "mfa" });
    expect(await saveRates(fake({ error: { code: "42501" } }).client, {}, 1)).toMatchObject({ kind: "refused" });
    expect(await saveRates(fake({ error: { code: "22023" } }).client, {}, 1)).toMatchObject({ kind: "invalid" });
    const other = await saveRates(fake({ error: { code: "XX000", message: "secret db text" } }).client, {}, 1);
    expect(other.kind).toBe("error");
    expect(other.message).not.toMatch(/secret/);
  });
});
