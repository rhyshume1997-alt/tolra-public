"use client";

/**
 * BOUNDARY (module 3, Quotes): the "Keep the link to the RFQ" box in the quote builder when a quote is being copied.
 * Inputs: the link read from the copied quote (lib/quotes/copy-rfq-link.ts) and the customer now in the builder. Output: the box ticked or not.
 * Must not change: nothing is shown for a quote with no RFQ or once the copy is for another customer (the page then saves no link). When the
 * link can't be read the copy still opens, and the person is told. Nothing is saved or sent here.
 */
import { toast } from "sonner";

import { type CopyRfqLink, readCopyRfqLink, sameCopyCustomer } from "@/lib/quotes/copy-rfq-link";
import { supabase } from "@/lib/supabase";

/** The link to offer when the builder opens from `quote`: only for a copy. Never throws. */
export async function openCopyRfqLink(mode: "edit" | "copy", quote: { id?: string; customer: string }): Promise<CopyRfqLink | null> {
  if (mode !== "copy" || !quote.id || !supabase) return null;
  try {
    return await readCopyRfqLink(supabase, quote.id, quote.customer);
  } catch (err) {
    console.error(err);
    toast.warning("Couldn't check which RFQ this quote came from, so the copy won't be linked to it.");
    return null;
  }
}

export function CopyRfqLinkBox({ link, customer, onKeep }: { link: CopyRfqLink | null; customer: string; onKeep: (keep: boolean) => void }) {
  if (!link || !sameCopyCustomer(link, customer)) return null;
  return (
    <label className="flex items-start gap-2 text-sm text-slate-700">
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--brand)] pointer-coarse:size-6" checked={link.keep} onChange={(event) => onKeep(event.target.checked)} />
      <span>
        {link.rfqCustomer ? `Keep the link to the RFQ from ${link.rfqCustomer}` : "Keep the link to the RFQ this quote came from"}
        {link.rfqDescription ? <span className="line-clamp-2 text-xs text-slate-500">{link.rfqDescription}</span> : null}
      </span>
    </label>
  );
}
