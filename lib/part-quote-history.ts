/**
 * BOUNDARY (Module 3 — Quotes): Read-only lookup of previous quote lines matching a part number or drawing number
 * within the signed-in user's organisation (RLS enforced; SELECT only, never writes).
 *
 * Inputs: Supabase read client, { part, drawing, excludeQuoteId }, and optional { limit, today, has068 }.
 * Outputs: { matches: PartQuoteMatch[], totalMatches: number }, newest quote first.
 * Must not change: SELECT-only; exact case-insensitive match with SQL LIKE wildcard escaping (never raw `.or()` string
 * interpolation); fails closed by throwing on database read errors so the UI never pretends 0 history exists.
 */
import { databaseHas068 } from "@/lib/db-features";
import { toDateInput } from "@/lib/dates";
import { effectiveQuoteStatus, storedQuoteStatus, type QuoteStatus } from "@/lib/quote-status";

export const MIN_PART_HISTORY_CHARS = 2;
export const DEFAULT_PART_HISTORY_LIMIT = 5;
const QUERY_FETCH_LIMIT = 50;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ReadClient = { from: (table: string) => any };

type RawLineRow = {
  id: string;
  quote_id: string;
  description: string | null;
  quantity: number | string | null;
  unit_price: number | string | null;
  part_number: string | null;
  drawing_number: string | null;
  drawing_revision: string | null;
  created_at: string | null;
};

type RawQuoteRow = {
  id: string;
  quote_ref: string | null;
  customer: string | null;
  status: string | null;
  valid_until: string | null;
  created_at: string | null;
};

export type PartQuoteMatch = {
  lineId: string;
  quoteId: string;
  quoteRef: string;
  customer: string;
  status: QuoteStatus;
  quotedAt: string;
  description: string;
  quantity: number;
  unitPrice: number;
  partNumber: string | null;
  drawingNumber: string | null;
  drawingRevision: string | null;
};

export type PartQuoteHistoryResult = {
  matches: PartQuoteMatch[];
  totalMatches: number;
};

/** Escapes PostgreSQL LIKE/ILIKE metacharacters so user input matches literally (case-insensitively). */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function loadPartQuoteHistory(
  client: ReadClient,
  query: { part?: string | null; drawing?: string | null; excludeQuoteId?: string | null },
  options: { limit?: number; today?: string; has068?: () => Promise<boolean> } = {},
): Promise<PartQuoteHistoryResult> {
  const part = (query.part ?? "").trim();
  const drawing = (query.drawing ?? "").trim();
  const searchPart = part.length >= MIN_PART_HISTORY_CHARS;
  const searchDrawing = drawing.length >= MIN_PART_HISTORY_CHARS;
  if (!searchPart && !searchDrawing) return { matches: [], totalMatches: 0 };

  const has068 = options.has068 ?? databaseHas068;
  if (!(await has068())) return { matches: [], totalMatches: 0 };

  const lineColumns = "id, quote_id, description, quantity, unit_price, part_number, drawing_number, drawing_revision, created_at";
  const searches: Array<Promise<{ data: RawLineRow[] | null; error: unknown }>> = [];
  if (searchPart) {
    searches.push(
      client
        .from("quote_line_items")
        .select(lineColumns)
        .ilike("part_number", escapeLikePattern(part))
        .order("created_at", { ascending: false })
        .limit(QUERY_FETCH_LIMIT),
    );
  }
  if (searchDrawing) {
    searches.push(
      client
        .from("quote_line_items")
        .select(lineColumns)
        .ilike("drawing_number", escapeLikePattern(drawing))
        .order("created_at", { ascending: false })
        .limit(QUERY_FETCH_LIMIT),
    );
  }

  const lineResults = await Promise.all(searches);
  const byLineId = new Map<string, RawLineRow>();
  for (const res of lineResults) {
    if (res.error) throw res.error;
    for (const row of res.data ?? []) {
      if (!row.id || !row.quote_id) continue;
      if (query.excludeQuoteId && row.quote_id === query.excludeQuoteId) continue;
      if (!byLineId.has(row.id)) byLineId.set(row.id, row);
    }
  }

  if (byLineId.size === 0) return { matches: [], totalMatches: 0 };

  const quoteIds = Array.from(new Set([...byLineId.values()].map((r) => r.quote_id)));
  const quotesRes: { data: RawQuoteRow[] | null; error: unknown } = await client
    .from("quotes")
    .select("id, quote_ref, customer, status, valid_until, created_at")
    .in("id", quoteIds);
  if (quotesRes.error) throw quotesRes.error;

  const quotesById = new Map<string, RawQuoteRow>();
  for (const q of quotesRes.data ?? []) {
    if (q.id) quotesById.set(q.id, q);
  }

  const today = options.today ?? toDateInput(new Date());
  const matches: PartQuoteMatch[] = [];
  for (const line of byLineId.values()) {
    const quote = quotesById.get(line.quote_id);
    if (!quote) continue;
    const validUntil = quote.valid_until ? String(quote.valid_until).slice(0, 10) : "";
    const status = effectiveQuoteStatus(storedQuoteStatus(quote.status), validUntil, today);
    const unitPrice = Number(line.unit_price ?? 0);
    const quantity = Number(line.quantity ?? 1);
    matches.push({
      lineId: line.id,
      quoteId: quote.id,
      quoteRef: String(quote.quote_ref ?? ""),
      customer: String(quote.customer ?? ""),
      status,
      quotedAt: String(quote.created_at ?? line.created_at ?? ""),
      description: String(line.description ?? ""),
      quantity: Number.isFinite(quantity) ? quantity : 1,
      unitPrice: Number.isFinite(unitPrice) ? unitPrice : 0,
      partNumber: line.part_number ?? null,
      drawingNumber: line.drawing_number ?? null,
      drawingRevision: line.drawing_revision ?? null,
    });
  }

  matches.sort((a, b) => b.quotedAt.localeCompare(a.quotedAt) || b.quoteRef.localeCompare(a.quoteRef));
  const limit = options.limit ?? DEFAULT_PART_HISTORY_LIMIT;
  return { matches: matches.slice(0, limit), totalMatches: matches.length };
}
