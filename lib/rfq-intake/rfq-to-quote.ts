/**
 * RFQ to quote without retyping (plan "email to invoice", PR 8). Plain code: the parse is pure; the loader takes the client as an argument.
 * INPUTS: the RFQ row (customer, e-mail, description, quantity, material, notes, estimated value) and, optionally, more text the customer
 * sent (the attached PDFs' text, /api/mail/attachments/text).
 * OUTPUTS: what the quote builder opens with: the quote description, one line (description, quantity, part number) and the "Price this
 * part" starting values (description, quantity, material). A simple, literal parse: "Qty 50", "50 off", "20 pcs", "Material: 6082-T6",
 * known grades ("316 stainless", "EN24T", "mild steel"...), "Part no. BRK-100". Nothing is guessed when the text doesn't say it: a bare
 * "x 50" is never a quantity (it is a dimension or a thread far more often: "100 x 50 x 10 mm", "M8 x 25").
 * Only with the company switch inbox-flow:on (loadRfqQuoteSeed); off, the builder opens exactly as before (rfqQuoteLine, the RFQ's name).
 * MUST NOT CHANGE: no price is ever read from the text, and a quantity read from the text never sets or changes a price. The line's unit
 * price is only the RFQ's own typed value spread over the RFQ's own typed quantity (as before, lib/rfq-quote rfqQuoteLine), else 0 until
 * costing (Price this part) or a person fills it.
 */
import { inboxFlowOnNow } from "@/lib/rfq-intake/inbox-flow-switch";
import { rfqQuoteLine } from "@/lib/rfq-quote";

export type RfqParse = { quantity: number | null; material: string | null; partNumber: string | null };

// Only with a cue word (qty, quantity, off, pcs, no.): never a bare "x N", which reads dimensions and threads (Codex #771). A number
// is whole: "1,250" is 1250 (thousands commas), never the 250 of it; "12.5" and "1,25" are no quantity at all (ChatGPT web review #771).
// A number that touches another run of digits through a space, hyphen, slash or plus ("1 250", "10-20", "50-100 off", "6082 50 off") is
// no quantity: no number is better than a wrong one. A hyphen right before it is a sign ("Qty -25"); "Qty - 25" is a label dash.
const QUANTITY = [
  /\b(?:qty|quantity|quan)\b\.?\s*(?:of\s*|[:=]\s*|-\s+)?(\d{1,3}(?:,\d{3})+|\d{1,7})(?!\d|[.,]\d|[ \t]*[-–—+/]?[ \t]*\d)/i,
  // "25 off", "200 pcs", "50 no.", but not the 25 of "M8 x 25 pcs" (a thread length, however many spaces), nor part of a longer,
  // decimal or joined number.
  // Never a bare "no": "6082 no anodising" and "Grade 5 no certs" aren't quantities (Neon #771). "nos" and "no." (with the dot) are.
  /(?<!\d[ \t]*[-–—+/]?[ \t]*|[-–—]|[.,]|[x×*]\s*)\b(\d{1,3}(?:,\d{3})+|\d{1,7})\s*(?:(?:off|pcs|pc|pieces|parts|units|nos)\b|no\.)/i,
];

const LABELLED_MATERIAL = /\bmaterial\b\s*(?:spec(?:ification)?)?\s*[:=-]\s*([^\n;]{2,60}?)(?=\s*(?:[;\n]|,\s|\.\s|\.$|$|\bqty\b|\bquantity\b|\bfinish\b))/i;
const GRADES: RegExp[] = [
  /\b(?:aluminium|aluminum|alu?)\s*(?:alloy\s*)?(\d{4}(?:-?T\d{1,3})?)\b/i,
  /\b(6082|6061|6063|7075|5083|5251|2014|2011)(?:-?T\d{1,3})\b/i,
  /\b(?:stainless(?:\s+steel)?|s\/s|ss)\s*(303|304L?|316L?|17-4\s?PH|410|420|431)\b/i,
  /\b(303|304L?|316L?|17-4\s?PH|410|420|431)\s*(?:stainless|s\/s|ss)\b/i,
  // "EN24 (T)" keeps its closing bracket; "EN24 T" and "EN24T" are as before.
  /\b(EN\s?(?:1A|3B|8|9|16T?|19T?|24T?|26|32|36|40B|43|353)(?:\s*\((?:T|U|V)\)|\s?(?:T|U|V)\b)?)(?!\w)/i,
  /\b(Ti-?6Al-?4V|grade\s*[25]\s*titanium|titanium(?:\s*grade\s*[25])?)\b/i,
  /\b(mild steel|carbon steel|tool steel|spring steel|cast iron|brass|phosphor bronze|bronze|copper|delrin|acetal|PEEK|nylon|PTFE|polycarbonate|HDPE|UHMWPE)\b/i,
];
const PART = /\b(?:part|drg|drawing|dwg)\s*(?:no\.?|number|num|#)?\s*[:=#-]?\s*([A-Z0-9][A-Z0-9_./-]{2,30}[A-Z0-9])\b/gi;

/** Quantity, material and part number as the text states them, or null for each it doesn't. */
export function parseRfqText(text: string): RfqParse {
  const source = String(text ?? "").slice(0, 40_000);
  let quantity: number | null = null;
  for (const pattern of QUANTITY) {
    const hit = pattern.exec(source);
    const value = hit ? Number(hit[1].replace(/,/g, "")) : NaN;
    if (Number.isInteger(value) && value >= 1 && value <= 1_000_000) { quantity = value; break; }
  }
  const labelled = LABELLED_MATERIAL.exec(source)?.[1]?.trim().replace(/[.,]$/, "");
  let material: string | null = labelled || null;
  if (!material) {
    for (const pattern of GRADES) {
      const hit = pattern.exec(source);
      if (hit) { material = hit[0].replace(/\s+/g, " ").trim(); break; }
    }
  }
  // A part number must hold a digit ("Drawing attached" is not one); the first label that gives one wins ("Drawing attached. Part no. BRK-100").
  const part = [...source.matchAll(PART)].map((m) => m[1]).find((p) => /\d/.test(p)) ?? null;
  return { quantity, material, partNumber: part };
}

export type RfqRow = { id: unknown; customer: unknown; email: unknown; description: unknown; quantity: unknown; material: unknown; notes: unknown; estimated_value: unknown };
export type RfqQuoteFrom = {
  id: string;
  customer: string;
  description: string;
  email: string;
  /** The text the parse and "Draft with AI" read: description and notes. */
  text: string;
  /** "Price this part" opens with these (prices still come only from costing). Blank with the switch off. */
  part: { description: string; quantity: number | null; material: string | null };
  /** A part number the RFQ's own text gives (the PDFs' never replaces it). */
  partNumber: string | null;
  /** The "From the RFQ" strip (Read attachments, Draft with AI) shows: only with inbox-flow:on. */
  assist: boolean;
};
export type RfqQuoteSeed = { rfq: RfqQuoteFrom; line: { description?: string; qty: number; unit: number; part?: string } | null };

const str = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : String(value));

/** The first meaningful line of the RFQ's description: the quote line's text. */
function firstLine(text: string): string {
  return text.split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim()).find(Boolean)?.slice(0, 300) ?? "";
}

/** The line description with the material, as the AI helper writes it (lib/ai-helper/rfq lineDescription's form). */
export function lineText(description: string, material: string | null): string {
  return [description, material ? `Material: ${material}` : ""].filter(Boolean).join(" · ").slice(0, 500);
}

/**
 * What the builder opens with for an RFQ. `extra` is more customer text (attached PDFs) read only for what the RFQ itself leaves blank.
 * `customer` is the saved customer the RFQ page matched or a person chose (&customer=), else the RFQ's own name.
 */
export function rfqQuoteSeed(row: RfqRow, customer?: string | null, extra = ""): RfqQuoteSeed {
  const description = str(row.description);
  const notes = str(row.notes);
  const text = [description, notes].filter((part) => part.trim()).join("\n\n");
  const parsed = parseRfqText([text, extra].filter(Boolean).join("\n\n"));
  const ownQty = Math.floor(Number(row.quantity));
  const quantity = Number.isFinite(ownQty) && ownQty > 0 ? ownQty : parsed.quantity;
  const material = str(row.material).trim() || parsed.material;
  const partText = firstLine(description);
  // The price is only ever the RFQ's own typed value over the RFQ's own typed quantity (rfqQuoteLine, as before). A quantity read from
  // the text never divides it (Codex #771: £100 and "Qty 300" must not become 300 at £0.33): with a value it stays 1 at the value.
  const ownQuantity = Number.isFinite(ownQty) && ownQty > 0 ? ownQty : 0;
  const priced = rfqQuoteLine(ownQuantity, row.estimated_value);
  const line = partText || quantity || priced
    ? { ...(partText ? { description: lineText(partText, material) } : {}), qty: priced?.qty ?? quantity ?? 1, unit: priced?.unit ?? 0, ...(parsed.partNumber ? { part: parsed.partNumber } : {}) }
    : null;
  return {
    rfq: {
      id: str(row.id),
      customer: (customer ?? "").trim().slice(0, 200) || str(row.customer),
      description,
      email: str(row.email),
      text,
      part: { description: partText, quantity, material },
      partNumber: parsed.partNumber,
      assist: true,
    },
    line,
  };
}

/** The switch off: exactly what the builder opened with before PR 8 (the RFQ's name, its quantity and value line), nothing parsed. */
export function plainRfqQuoteSeed(row: RfqRow): RfqQuoteSeed {
  const description = str(row.description);
  return {
    rfq: { id: str(row.id), customer: str(row.customer), description, email: str(row.email), text: description, part: { description: "", quantity: null, material: null }, partNumber: null, assist: false },
    line: rfqQuoteLine(row.quantity, row.estimated_value),
  };
}

/**
 * Lines from "Use what the PDFs say" or "Draft with AI" (all unpriced): they replace the builder's lines only while none has a price.
 * Once a line is priced (Price this part, or typed), they are added after it, so a click never wipes priced work (ChatGPT web review #771).
 */
export function placeAssistLines<T extends { unit: number }>(rows: T[], next: T[]): T[] {
  return rows.some((r) => r.unit > 0) ? [...rows, ...next] : next;
}

/** A costed line ("Price this part") replaces the blank-priced first line, keeping that line's part number (Codex #771); else it is added. */
export function placeCostedLine<T extends { unit: number; part?: string }>(rows: T[], costed: T): T[] {
  return rows.length === 1 && rows[0].unit === 0 ? [{ ...costed, part: costed.part || rows[0].part || "" }] : [...rows, costed];
}

type RfqReader = {
  from: (table: "rfqs") => { select: (columns: string) => { eq: (column: string, value: string) => { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> } } };
};

/**
 * Reads the RFQ (the person's session and row rules) and builds the seed, or null when it can't be read. The parse and &customer= only
 * with inbox-flow:on (`switchOn`, the company's settings row); off, plainRfqQuoteSeed (as before).
 */
export async function loadRfqQuoteSeed(db: RfqReader, rfqId: string, customer?: string | null, switchOn: () => Promise<boolean> = inboxFlowOnNow): Promise<RfqQuoteSeed | null> {
  const { data } = await db.from("rfqs").select("id, customer, email, description, quantity, material, notes, estimated_value").eq("id", rfqId).maybeSingle();
  if (!data) return null;
  return (await switchOn().catch(() => false)) ? rfqQuoteSeed(data as RfqRow, customer) : plainRfqQuoteSeed(data as RfqRow);
}
