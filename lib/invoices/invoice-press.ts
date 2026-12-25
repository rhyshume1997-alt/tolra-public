/**
 * BOUNDARY (module 4, Invoices): the press on an invoice starts what its details wait for (lib/record-press.ts has the rules): its lines, the
 * details recorded at issue, its payments, its delivery notes and, once issued, its credit notes.
 * Inputs: the pressed invoice, as the list has it. Output: `pressedInvoiceRead`: the answer of one of those reads for the invoice being opened.
 * Must not change: each is given out once, so a retry, or a read after something was saved, always asks again; none is given out once anything on
 * Invoices was changed after the press; one that failed is asked for again by whoever needs it, before it says so.
 */
import { fetchInvoiceNotes, type InvoiceNote } from "@/lib/invoice-delivery-notes";
import { invoiceAsIssued, module4Changes } from "@/lib/invoices/invoice-cache";
import { type InvoiceCredits, readInvoiceCredits } from "@/lib/invoices/invoice-credits";
import { fetchInvoiceLines, type InvoiceBase, type InvoiceLine } from "@/lib/invoices/invoice-model";
import { recordPress } from "@/lib/record-press";
import { supabase } from "@/lib/supabase";

export type InvoiceReads = { lines: InvoiceLine[]; issued: InvoiceBase; payments: Record<string, unknown>[]; notes: InvoiceNote[]; credits: InvoiceCredits };
type Held = { changes: number; reads: Map<keyof InvoiceReads, Promise<unknown>> };

const pressed = recordPress<Held>();

/** Every payment recorded on one invoice, oldest first. */
export async function readInvoicePayments(invoiceId: string): Promise<Record<string, unknown>[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("invoice_payments").select("*").eq("invoice_id", invoiceId).order("created_at").order("id");
  if (error) throw error;
  return (data ?? []) as Record<string, unknown>[];
}

export function pressInvoice(invoice: InvoiceBase): void {
  const { id } = invoice, db = supabase;
  if (!id || !db) return;
  pressed.press(id, () => {
    const reads: Held["reads"] = new Map([
      ["lines", fetchInvoiceLines(invoice)],
      ["issued", invoiceAsIssued(db, invoice)],
      ["payments", readInvoicePayments(id)],
      ["notes", fetchInvoiceNotes(db, { id, jobId: invoice.jobId })],
    ] as Array<[keyof InvoiceReads, Promise<unknown>]>);
    if (invoice.rawStatus !== "draft") reads.set("credits", readInvoiceCredits(db, id));
    // A failure is told to whoever takes the read; one nobody takes is nobody's error.
    for (const read of reads.values()) read.catch(() => undefined);
    return { changes: module4Changes(), reads };
  });
}

/** The read begun at the press, once; `ask` when there is none, or when it failed. */
export function pressedInvoiceRead<K extends keyof InvoiceReads>(invoiceId: string | undefined, what: K, ask: () => Promise<InvoiceReads[K]>): Promise<InvoiceReads[K]> {
  const held = invoiceId ? pressed.reads(invoiceId) : null;
  const read = held && held.changes === module4Changes() ? (held.reads.get(what) as Promise<InvoiceReads[K]> | undefined) : undefined;
  if (!read) return ask();
  held!.reads.delete(what);
  return read.catch(ask);
}
