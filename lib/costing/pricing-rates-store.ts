/**
 * Pricing and profit, stage A2: the app side of the p176 tables and function (supplier bought-in rates, customer markups, the company fallback).
 * Inputs: a Supabase client under the signed-in person's own session. Outputs: the saved version and fallback, one page of suppliers or customers
 * (id and name only, read from the existing tables under their own row-level security), the saved rates for those ids, and a save result with a
 * fixed plain-English message. READS go through the p176 tables (row-level security shows rows only to the designated costing viewer); the ONLY
 * write is the function save_pricing_rates.
 * Must not change: never a service role or an API route; only a verified missing table or function (42P01, PGRST205, 42883, PGRST202, or the
 * schema-cache text naming a p176 object) reads as "not available yet"; every other error is an error (never an empty or optimistic view);
 * database text is never shown; no figure is invented; no figure goes to a log, toast or URL.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { likePattern, type RateKind, type SaveBody } from "@/lib/costing/pricing-rates";

export const RATES_NOT_AVAILABLE_MESSAGE = "Supplier and customer rates are not available yet. They need a database update first.";
export const RATES_STALE_MESSAGE = "These rates changed since you opened them. Nothing was saved. Reload to see the latest, then make your change again.";
export const RATES_MFA_MESSAGE = "Confirm your authenticator code first (the second step of sign-in), then try again.";
export const RATES_SWITCHED_OFF_MESSAGE = "This feature is switched off for your company.";
export const RATES_REFUSED_MESSAGE = "You can't change these rates.";
export const RATES_SAVE_ERROR = "Couldn't save. Nothing was changed. Try again.";
export const RATES_LOAD_ERROR = "Couldn't load the rates. Try again.";
export const PARTY_PAGE = 50;
export const PARTY_MAX = 200;

type DbError = { code?: string; message?: string; hint?: string } | null | undefined;
type Client = Pick<SupabaseClient, "from" | "rpc">;

/** True only for a verified missing table or function (the migration is not applied). A missing column, a permission error or a timeout is NOT this. */
export function isRatesNotApplied(error: DbError): boolean {
  const code = String(error?.code ?? "");
  if (code === "PGRST205" || code === "PGRST202" || code === "42P01" || code === "42883") return true;
  const text = String(error?.message ?? "");
  return /(company_pricing_rate_settings|supplier_bought_in_rates|customer_markup_rates|save_pricing_rates)/.test(text) && /(does not exist|could not find|schema cache)/i.test(text);
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

export type SettingsResult = { status: "ok"; version: number; fallback: number | null } | { status: "not_applied" } | { status: "error"; message: string };

/** The company's save version and fallback. No row means nothing saved yet (version 0, no fallback). */
export async function loadRateSettings(client: Client | null): Promise<SettingsResult> {
  if (!client) return { status: "error", message: RATES_LOAD_ERROR };
  try {
    const { data, error } = await client.from("company_pricing_rate_settings").select("version, fallback_bought_in_pct").limit(1);
    if (error) return isRatesNotApplied(error) ? { status: "not_applied" } : { status: "error", message: RATES_LOAD_ERROR };
    const row = (Array.isArray(data) ? data[0] : null) as Record<string, unknown> | null | undefined;
    if (!row) return { status: "ok", version: 0, fallback: null };
    return { status: "ok", version: Number(row.version) || 0, fallback: num(row.fallback_bought_in_pct) };
  } catch {
    return { status: "error", message: RATES_LOAD_ERROR };
  }
}

export type Party = { id: string; name: string };
export type PartiesResult = { status: "ok"; rows: Party[]; more: boolean } | { status: "error"; message: string };

/** One page of suppliers or customers by name (read-only), with an optional name search. `more` is true when there are rows beyond `limit`. */
export async function listParties(client: Client | null, kind: RateKind, search: string, limit: number = PARTY_PAGE): Promise<PartiesResult> {
  if (!client) return { status: "error", message: RATES_LOAD_ERROR };
  try {
    let query = client.from(kind).select("id, name");
    if (search.trim() !== "") query = query.ilike("name", likePattern(search));
    const { data, error } = await query.order("name", { ascending: true }).order("id", { ascending: true }).limit(limit + 1);
    if (error || !Array.isArray(data)) return { status: "error", message: RATES_LOAD_ERROR };
    const rows: Party[] = [];
    for (const r of data as Record<string, unknown>[]) if (typeof r.id === "string") rows.push({ id: r.id, name: typeof r.name === "string" && r.name.trim() !== "" ? r.name : "Unnamed" });
    return { status: "ok", rows: rows.slice(0, limit), more: rows.length > limit };
  } catch {
    return { status: "error", message: RATES_LOAD_ERROR };
  }
}

export type RatesResult = { status: "ok"; rates: Record<string, number> } | { status: "not_applied" } | { status: "error"; message: string };
const TABLES = { suppliers: { table: "supplier_bought_in_rates", idColumn: "supplier_id", valueColumn: "bought_in_pct" }, customers: { table: "customer_markup_rates", idColumn: "customer_id", valueColumn: "markup_pct" } } as const;
const CHUNK = 50;

/** The saved percents for the given supplier or customer ids (ids with no saved percent are simply absent). */
export async function loadRatesFor(client: Client | null, kind: RateKind, ids: readonly string[]): Promise<RatesResult> {
  if (!client) return { status: "error", message: RATES_LOAD_ERROR };
  if (ids.length === 0) return { status: "ok", rates: {} };
  const { table, idColumn, valueColumn } = TABLES[kind];
  try {
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK) as string[]);
    const replies = await Promise.all(chunks.map((chunk) => client.from(table).select(`${idColumn}, ${valueColumn}`).in(idColumn, chunk)));
    const rates: Record<string, number> = {};
    for (const { data, error } of replies) {
      if (error) return isRatesNotApplied(error) ? { status: "not_applied" } : { status: "error", message: RATES_LOAD_ERROR };
      if (!Array.isArray(data)) return { status: "error", message: RATES_LOAD_ERROR };
      for (const r of data as Record<string, unknown>[]) {
        const id = r[idColumn];
        const value = num(r[valueColumn]);
        if (typeof id === "string" && value !== null) rates[id] = value;
      }
    }
    return { status: "ok", rates };
  } catch {
    return { status: "error", message: RATES_LOAD_ERROR };
  }
}

export type RatesSaveKind = "saved" | "stale" | "mfa" | "refused" | "invalid" | "not_applied" | "error";
export type RatesSaveResult = { kind: RatesSaveKind; message: string };

function classify(error: DbError): RatesSaveResult {
  if (isRatesNotApplied(error)) return { kind: "not_applied", message: RATES_NOT_AVAILABLE_MESSAGE };
  const code = String(error?.code ?? "");
  const hint = String(error?.hint ?? "");
  if (code === "40001" || hint === "stale_version") return { kind: "stale", message: RATES_STALE_MESSAGE };
  if (code === "42501" && hint === "mfa_required") return { kind: "mfa", message: RATES_MFA_MESSAGE };
  if (code === "42501" && hint === "switch_off") return { kind: "refused", message: RATES_SWITCHED_OFF_MESSAGE };
  if (code === "42501") return { kind: "refused", message: RATES_REFUSED_MESSAGE };
  if (code === "22023" || code === "23514") return { kind: "invalid", message: "Check the percentages and try again. Nothing was saved." };
  return { kind: "error", message: RATES_SAVE_ERROR };
}

/** Saves the changed rates in ONE call; `baseVersion` is the version read when the screen opened (a newer one is refused as stale and nothing is written). */
export async function saveRates(client: Client | null, body: SaveBody, baseVersion: number): Promise<RatesSaveResult> {
  if (!client) return { kind: "error", message: RATES_SAVE_ERROR };
  try {
    const { error } = await client.rpc("save_pricing_rates", { p_values: body, p_base_version: baseVersion });
    if (error) return classify(error);
    return { kind: "saved", message: "Rates saved." };
  } catch {
    return { kind: "error", message: RATES_SAVE_ERROR };
  }
}
