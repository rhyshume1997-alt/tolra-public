/**
 * Pricing and profit, stage A2: the pure rules behind the supplier bought-in percentages and the customer markups in Settings > Costing.
 * Inputs: the text typed in each box, the figures already saved, and the company fallback. Outputs: parsed percents with one plain-English error
 * per box, and the one save body (only what changed). Nothing here reads or writes anything.
 * Must not change: a blank box is "not entered" (null), never zero and never a default; bought-in percent is 0 to 200 and customer markup is
 * 15 to 200 (inclusive; owner 1 Dec, widened from the plan's 15 to 50), at most two decimals, matching the p176 database checks; no figure is built in. Tests use made-up example numbers only.
 */
import { parseFigure } from "@/lib/costing/pricing-costs";

export type RateKind = "suppliers" | "customers";

export const RATE_LIMITS = { boughtInMin: 0, boughtInMax: 200, markupMin: 15, markupMax: 200, perCall: 500 } as const;

export type Percent = { value: number | null; error?: string };

/** A typed percent: blank is "not entered"; otherwise a plain number inside [min, max] with at most two decimals. */
export function parsePercent(text: string, min: number, max: number, label: string): Percent {
  const parsed = parseFigure(text, max, { label });
  if (parsed.error) return { value: null, error: parsed.error };
  if (parsed.value === null) return { value: null };
  if (parsed.value < min) return { value: null, error: `${label} can't be less than ${min}.` };
  if (Math.round(parsed.value * 100) / 100 !== parsed.value) return { value: null, error: `${label} can have two decimal places at most.` };
  return { value: parsed.value };
}

export const parseBoughtIn = (text: string, label = "The bought-in percent"): Percent => parsePercent(text, RATE_LIMITS.boughtInMin, RATE_LIMITS.boughtInMax, label);
export const parseMarkup = (text: string, label = "The markup"): Percent => parsePercent(text, RATE_LIMITS.markupMin, RATE_LIMITS.markupMax, label);

export const parseFor = (kind: RateKind, text: string): Percent => (kind === "suppliers" ? parseBoughtIn(text) : parseMarkup(text));

export type RateEdits = { fallback: string | null; suppliers: Record<string, string>; customers: Record<string, string> };
export type KnownRates = { fallback: number | null; suppliers: Record<string, number | null>; customers: Record<string, number | null> };
export type SaveBody = { fallbackBoughtInPct?: number | null; suppliers?: { id: string; pct: number | null }[]; customers?: { id: string; pct: number | null }[] };
export type RatesPlan = { valid: boolean; changes: number; errors: { fallback?: string; suppliers: Record<string, string>; customers: Record<string, string> }; body: SaveBody };

/** What to save: only boxes the person touched whose value differs from what is saved. Any bad box makes the whole plan invalid (nothing is sent). */
export function planRatesSave(edits: RateEdits, known: KnownRates): RatesPlan {
  const errors: RatesPlan["errors"] = { suppliers: {}, customers: {} };
  const body: SaveBody = {};
  let changes = 0;
  if (edits.fallback !== null) {
    const p = parseBoughtIn(edits.fallback, "The company-wide bought-in percent");
    if (p.error) errors.fallback = p.error;
    else if (p.value !== known.fallback) { body.fallbackBoughtInPct = p.value; changes += 1; }
  }
  for (const kind of ["suppliers", "customers"] as const) {
    const list: { id: string; pct: number | null }[] = [];
    for (const [id, text] of Object.entries(edits[kind])) {
      const p = parseFor(kind, text);
      if (p.error) { errors[kind][id] = p.error; continue; }
      if (p.value !== (known[kind][id] ?? null)) list.push({ id, pct: p.value });
    }
    if (list.length > 0) { body[kind] = list; changes += list.length; }
  }
  const bad = Boolean(errors.fallback) || Object.keys(errors.suppliers).length > 0 || Object.keys(errors.customers).length > 0;
  const tooMany = (body.suppliers?.length ?? 0) > RATE_LIMITS.perCall || (body.customers?.length ?? 0) > RATE_LIMITS.perCall;
  if (tooMany) errors.fallback = errors.fallback ?? `Save in smaller steps: no more than ${RATE_LIMITS.perCall} suppliers or customers at a time.`;
  return { valid: !bad && !tooMany, changes, errors, body };
}

/** Escapes the characters that act as wildcards in a LIKE search, so a typed % or _ is searched for literally. */
export const likePattern = (search: string): string => `%${search.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
