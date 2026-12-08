/**
 * Hours from a quote's costing, for booking a job: setup (per batch) + cycle (per part) x quantity, summed over the quote's lines that were
 * costed with "Price this part" (quote_line_items.setup_hours / cycle_hours, proposal p197).
 * INPUTS: quote lines (quantity, setup_hours, cycle_hours, declined). OUTPUTS: plain numbers, or null when no line carries costing hours.
 * Everything here is pure except `copyCostingHoursToJob`, the one call Track D's acceptance work makes after a job is created from a quote.
 * MUST NOT CHANGE: prices (hours never feed a price: prices come only from costing), the quote lines themselves, or a job that already has
 * hours. With no hours on the lines (or the p197 columns missing) every function answers null / "nothing copied", and callers behave as before.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { forgetDatabaseHas197IfMissing } from "@/lib/db-features";
import { fetchAll } from "@/lib/fetch-all";

export type CostingHoursLine = { quantity?: number | string | null; setup_hours?: number | string | null; cycle_hours?: number | string | null; declined?: boolean | null };

const round2 = (n: number) => Math.round(n * 100) / 100;
const hoursOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** One line's booked hours: setup + cycle x quantity. null when the line has neither a setup nor a cycle time. */
export function bookingHoursFromCosting(line: { quantity?: unknown; setupHours?: unknown; cycleHours?: unknown }): number | null {
  const setup = hoursOrNull(line.setupHours);
  const cycle = hoursOrNull(line.cycleHours);
  if (setup === null && cycle === null) return null;
  const qty = Number(line.quantity);
  const parts = Number.isFinite(qty) && qty > 0 ? qty : 0;
  return round2((setup ?? 0) + (cycle ?? 0) * parts);
}

/**
 * A quote's hours for its job: setup (sum of the lines' setups) and run (sum of cycle x quantity). Lines the customer's PO left out
 * (declined) are not counted. null when no counted line carries costing hours, or the total is zero.
 */
export function jobHoursFromQuoteLines(lines: CostingHoursLine[]): { setup: number; run: number; total: number } | null {
  let setup = 0;
  let run = 0;
  let any = false;
  for (const line of lines) {
    if (line.declined) continue;
    const s = hoursOrNull(line.setup_hours);
    const c = hoursOrNull(line.cycle_hours);
    if (s === null && c === null) continue;
    const qty = Number(line.quantity);
    any = true;
    setup += s ?? 0;
    run += (c ?? 0) * (Number.isFinite(qty) && qty > 0 ? qty : 0);
  }
  if (!any) return null;
  const total = round2(setup + run);
  return total > 0 ? { setup: round2(setup), run: round2(run), total } : null;
}

/** The two columns a quote line is saved with (p197), only when the database has them and the line was costed: otherwise nothing is added. */
export function quoteLineHoursFields(line: { setupHours?: number | null; cycleHours?: number | null } | undefined, databaseHasColumns: boolean): { setup_hours?: number; cycle_hours?: number } {
  if (!databaseHasColumns || !line) return {};
  const setup = hoursOrNull(line.setupHours);
  const cycle = hoursOrNull(line.cycleHours);
  return { ...(setup !== null ? { setup_hours: setup } : {}), ...(cycle !== null ? { cycle_hours: cycle } : {}) };
}

type LineReader = Pick<SupabaseClient, "from">;

/**
 * Costing hours (setup + cycle x qty, over the lines on the order) for each of these quotes. Quotes with no costing hours are absent from the
 * answer. Lines are read page by page (lib/fetch-all: the API returns at most 1,000 rows a request, so a bigger read would silently come
 * back partial). A failed or truncated read answers an empty map, never a partial total: the box then shows no hours, as before p197.
 */
export async function costingHoursByQuote(client: LineReader, quoteIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const unique = [...new Set(quoteIds)];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    let rows: Array<CostingHoursLine & { quote_id: string; id: string }>;
    try {
      const read = await fetchAll((from, to) => client.from("quote_line_items").select("id, quote_id, quantity, setup_hours, cycle_hours, declined").in("quote_id", chunk).order("id").range(from, to));
      if (read.truncated) return new Map();
      rows = read.rows as unknown as typeof rows;
    } catch (err) {
      forgetDatabaseHas197IfMissing(err);
      return new Map();
    }
    const byQuote = new Map<string, CostingHoursLine[]>();
    for (const row of rows) byQuote.set(row.quote_id, [...(byQuote.get(row.quote_id) ?? []), row]);
    for (const [quote, lines] of byQuote) {
      const hours = jobHoursFromQuoteLines(lines);
      if (hours) out.set(quote, hours.total);
    }
  }
  return out;
}

type JobClient = Pick<SupabaseClient, "from">;

/**
 * Track D calls this once after accepting a quote made a job: it copies the quote's costing hours into the job's worksheet hours
 * (jobs.setup_time_hr and run_time_hr), where the Book job box and the worksheet already read them. It only fills a job whose two hour
 * fields are both still empty, so a person's own figures are never overwritten. Returns what it did; never throws for "no hours" or a
 * database without p197 (nothing copied).
 */
export async function copyCostingHoursToJob(client: JobClient, input: { quoteId: string; jobId: string }): Promise<{ copied: boolean; setup: number; run: number }> {
  const none = { copied: false, setup: 0, run: 0 };
  const read = await client.from("quote_line_items").select("quantity, setup_hours, cycle_hours, declined").eq("quote_id", input.quoteId);
  if (read.error || !read.data) return none;
  const hours = jobHoursFromQuoteLines(read.data as CostingHoursLine[]);
  if (!hours) return none;
  const write = await client.from("jobs").update({ setup_time_hr: hours.setup, run_time_hr: hours.run })
    .eq("id", input.jobId).is("setup_time_hr", null).is("run_time_hr", null).select("id");
  if (write.error || !write.data?.length) return none;
  return { copied: true, setup: hours.setup, run: hours.run };
}
