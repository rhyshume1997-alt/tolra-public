/**
 * Inputs: quote rows, quote line items, builder lines, and company profile.
 * Outputs: typed QuoteRow/QuoteItem/BuilderLine models, status styles, pricing/totals checks, PO editability guard, and demo loaders.
 * Must not change: `STATUS_ORDER`, `lineInUse` non-empty detection, `canSetCustomerPo` allowed statuses (`draft`, `sent`, `accepted`), and `storedTotalsProblem` validation.
 */
import { storedTotalsProblem } from "@/components/pdf/pdf-totals";
import type { CompanyProfile } from "@/lib/company";
import type { LineHours } from "@/lib/costing/quote-line-hours";
import { DEMO_MODE } from "@/lib/demo";
import { gbp } from "@/lib/money";
import type { QuoteStatus } from "@/lib/quote-status";
import { describedLine, partField } from "@/lib/quote-versions";
import { supabase } from "@/lib/supabase";
import type { VatChoice } from "@/lib/vat";

export type QuoteRow = {
  id?: string;
  ref: string;
  customer: string;
  value: number;
  /** What to show (expired is derived from validUntil, lib/quote-status). */
  status: QuoteStatus;
  /** What is stored; transitions and writes use this. */
  rawStatus: QuoteStatus;
  /** Customer-facing scope of work (header description). */
  description: string;
  /** Concurrency token for draft correction (replace_draft_quote). */
  updatedAt?: string;
  /** ISO date (YYYY-MM-DD) or "". */
  validUntil: string;
  /** Date on the PDF of a draft sent with none; saved with the move to Sent. */
  fixValidUntil?: string;
  internalNotes: string;
  customerNotes: string;
  terms: string;
  /** ISO date the quote was issued. */
  date?: string;
  /** ISO timestamp it was last sent. */
  sentAt?: string;
  /** "Add VAT" on this quote (stored; existing quotes had VAT). */
  vatEnabled: boolean;
  /** Issuer / customer details recorded when the quote was created (migration 019); absent on older quotes. */
  issuerSnapshot?: unknown;
  customerSnapshot?: unknown;
  /** 1 for a quote as first made; a revision is the next version (068). ref already carries the suffix ("QUO-0123 v2"). */
  version: number;
  /** The version this one revises. */
  previousVersionId?: string | null;
  /** What its declined lines came to (accepted for part of its lines, 068): the figures count the rest as won. */
  declinedValue?: number;
  /** The latest e-mail Tolra sent for this quote came back undeliverable (p184): the customer may not have it. */
  notDelivered?: boolean;
  /** An e-mail from the customer, linked to this quote, arrived after it was sent: it is not chased. */
  replied?: boolean;
  /** The customer's own PO (migration 123), shown beside the quote number; "" when there is none. */
  customerPo: string;
};

export type QuoteItem = {
  id?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  source: string;
  vatPct?: number;
  vatExempt?: boolean;
  partNumber?: string | null;
  drawingNumber?: string | null;
  drawingRevision?: string | null;
  /** Left off the order when the quote was accepted (the customer's PO didn't cover it). */
  declined?: boolean;
} & LineHours;

export type BuilderLine = {
  description: string;
  qty: number;
  unit: number;
  source: string;
  vat: VatChoice;
  part: string;
  drawing: string;
  rev: string;
} & LineHours;

export const STATUS_ORDER: QuoteStatus[] = ["draft", "sent", "accepted", "rejected", "expired", "superseded"];

// Full class strings so Tailwind can see them.
export const STATUS_STYLES: Record<QuoteStatus, { label: string; border: string; badge: string; bar: string; card: string; text: string }> = {
  draft: { label: "Draft", border: "border-l-slate-400", badge: "bg-slate-100 text-slate-700", bar: "bg-slate-400", card: "border-slate-200 bg-slate-50", text: "text-slate-700" },
  sent: { label: "Sent", border: "border-l-blue-500", badge: "bg-blue-100 text-blue-700", bar: "bg-blue-500", card: "border-blue-200 bg-blue-50", text: "text-blue-700" },
  accepted: { label: "Accepted", border: "border-l-green-500", badge: "bg-green-100 text-green-700", bar: "bg-green-500", card: "border-green-200 bg-green-50", text: "text-green-700" },
  rejected: { label: "Rejected", border: "border-l-red-500", badge: "bg-red-100 text-red-700", bar: "bg-red-500", card: "border-red-200 bg-red-50", text: "text-red-700" },
  expired: { label: "Expired", border: "border-l-yellow-500", badge: "border-yellow-300 bg-yellow-100 text-yellow-900 dark:border-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-100", bar: "bg-yellow-400", card: "border-yellow-200 bg-yellow-50", text: "text-yellow-800 dark:text-yellow-300" },
  superseded: { label: "Superseded", border: "border-l-slate-300", badge: "bg-slate-100 text-slate-500", bar: "bg-slate-300", card: "border-slate-200 bg-slate-50", text: "text-slate-500" },
};

export function statusStyle(status: string) {
  return STATUS_STYLES[status as QuoteStatus] ?? STATUS_STYLES.draft;
}

/** Demo mode only. JNR's real records are imported lazily so they never ship in the production bundle. */
export async function loadDemoQuotes(): Promise<QuoteRow[]> {
  const m = await import("@/lib/jnr-test-data");
  return m.JNR_TEST_QUOTES.map((quote): QuoteRow => ({
    ref: quote.ref,
    customer: quote.customer,
    value: quote.total,
    vatEnabled: true,
    status: quote.status,
    rawStatus: quote.status,
    description: "",
    validUntil: quote.validUntil,
    internalNotes: "",
    customerNotes: "",
    terms: "",
    date: quote.date,
    version: 1,
    customerPo: "",
  }));
}

export async function loadDemoItems(ref: string): Promise<QuoteItem[]> {
  const m = await import("@/lib/jnr-test-data");
  const quote = m.JNR_TEST_QUOTES.find((item) => item.ref === ref);
  return (quote?.lines ?? []).map((line) => ({ description: line.description, quantity: line.quantity, unitPrice: line.unitPrice, source: "manual" }));
}

export function formatQuoteCurrency(value: number) {
  return gbp(value, 2);
}

export const defaultBuilderLine = (vat: VatChoice = "20"): BuilderLine => ({ description: "CNC machining", qty: 1, unit: 0, source: "manual", vat, part: "", drawing: "", rev: "" });

/** A line's part / drawing / revision as saved: only the ones filled in (blank = none). */
export const linePartFields = (line: BuilderLine | undefined) => Object.fromEntries(
  ([["part_number", line?.part], ["drawing_number", line?.drawing], ["drawing_revision", line?.rev]] as const)
    .map(([key, value]) => [key, partField(value)] as const)
    .filter(([, value]) => value !== null),
);

/** The same quote (two versions share their number's root, never their id). */
export const sameQuote = (a: QuoteRow, b: QuoteRow) => (a.id && b.id ? a.id === b.id : a.ref === b.ref);

export const lineVat = (line: { vatPct?: number; vatExempt?: boolean }) => ({ vatPct: line.vatPct, vatExempt: line.vatExempt });

/** A row counts once it has a description or a price; a priced row without a description is refused, never dropped. */
export const lineInUse = (line: BuilderLine) => line.description.trim() !== "" || Number(line.unit) > 0;

export function quoteStoredTotals(quote: QuoteRow) {
  return { reference: quote.ref, issued: quote.rawStatus !== "draft", total: quote.value };
}

// Each line's part, drawing and revision print under its description (one row per part).
export const quotePdfLines = (items: QuoteItem[]) => items.map((item) => ({ description: describedLine(item.description, item), quantity: item.quantity, unitPrice: item.unitPrice, ...lineVat(item) }));

/** Why this quote can't be printed from its lines (they don't add up to its stored total), or null. */
export function quoteTotalsProblem(quote: QuoteRow, items: QuoteItem[], company: CompanyProfile) {
  return storedTotalsProblem({ lineItems: quotePdfLines(items), showVat: quote.vatEnabled !== false, company, storedTotals: quoteStoredTotals(quote) });
}

/** The customer's PO can be added or changed on a draft, sent or accepted quote (migration 123); a rejected or replaced one is final. */
export function canSetQuoteCustomerPo(quote: Pick<QuoteRow, "id" | "rawStatus">, hasSupabase = Boolean(supabase), isDemo = DEMO_MODE): boolean {
  return Boolean(quote.id && hasSupabase && !isDemo) && ["draft", "sent", "accepted"].includes(quote.rawStatus);
}
