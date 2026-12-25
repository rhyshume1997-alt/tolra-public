/**
 * BOUNDARY (module 3, Quotes): the press on View starts what the opened quote waits for (lib/record-press.ts has the rules): its lines, the
 * company and customer details it was issued with, and its list of attachments.
 * Inputs: the pressed quote, as the list has it, and the page's own read of a quote's lines. Outputs: `pressedQuoteRead` and
 * `pressedQuoteFiles`: the answer of one of those reads for the quote being opened.
 * Must not change:
 * - each is given out once, so a read after something was saved always asks again; none is given out once a change was saved on Quotes, RFQs or
 *   Sales Orders after the press (lib/quotes/sales-cache.ts), nor the attachments once the Attachments panel added or removed a file;
 * - one that failed is asked for again by whoever needs it, and a second failure is that caller's error, never an empty answer;
 * - the attachments belong to every version of a quote, so they are held under the reference the versions share, not under the quote's id;
 * - what the opened quote reads after its lines (its progress, its e-mails) still waits for them and never starts here.
 */
import { listQuoteAttachments, type QuoteAttachmentReader } from "@/lib/quote-attachments";
import { baseQuoteRef } from "@/lib/quote-versions";
import type { QuoteItem, QuoteRow } from "@/lib/quotes/quote-model";
import { type QuoteSnapshots, readQuoteSnapshots } from "@/lib/quotes/quote-snapshots";
import { beginSalesRead } from "@/lib/quotes/sales-cache";
import { recordPress } from "@/lib/record-press";
import { supabase } from "@/lib/supabase";

export type QuoteReads = { lines: QuoteItem[]; issued: QuoteSnapshots };
type QuoteFiles = Awaited<ReturnType<typeof listQuoteAttachments>>;
type Held = { unchanged: () => boolean; reads: Map<string, Promise<unknown>> };

const pressed = recordPress<Held>();
const pressedFiles = recordPress<Held>();

function begin(reads: Array<[string, Promise<unknown>]>): Held {
  // A failure is told to whoever takes the read; one nobody takes is nobody's error.
  for (const [, read] of reads) read.catch(() => undefined);
  return { ...beginSalesRead(), reads: new Map(reads) };
}

/** The read begun at the press, once; `ask` when there is none, or when it failed. */
function takeOnce<T>(held: Held | null, what: string, ask: () => Promise<T>): Promise<T> {
  const read = held?.unchanged() ? (held.reads.get(what) as Promise<T> | undefined) : undefined;
  if (!read) return ask();
  held!.reads.delete(what);
  return read.catch(ask);
}

export function pressQuote(quote: QuoteRow, readItems: (quote: QuoteRow) => Promise<QuoteItem[]>): void {
  const { id } = quote, db = supabase;
  if (!id || !db) return;
  const ref = baseQuoteRef(quote.ref, quote.version);
  pressed.press(id, () => begin([["lines", readItems(quote)], ["issued", readQuoteSnapshots(id)]]));
  pressedFiles.press(ref, () => begin([["files", listQuoteAttachments(db as unknown as QuoteAttachmentReader, ref)]]));
}

export function pressedQuoteRead<K extends keyof QuoteReads>(quoteId: string | undefined, what: K, ask: () => Promise<QuoteReads[K]>): Promise<QuoteReads[K]> {
  return takeOnce(quoteId ? pressed.reads(quoteId) : null, what, ask);
}

/** `quoteRef` is the reference all versions of the quote share (baseQuoteRef), as the Attachments panel has it. */
export function pressedQuoteFiles(quoteRef: string, ask: () => Promise<QuoteFiles>): Promise<QuoteFiles> {
  return takeOnce(pressedFiles.reads(quoteRef), "files", ask);
}

/** A file was added or removed: a list begun before that may not have it. */
export const dropPressedQuoteFiles = (): void => pressedFiles.drop();
