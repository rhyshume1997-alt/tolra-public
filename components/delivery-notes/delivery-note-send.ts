"use client";

/**
 * BOUNDARY (Module 4 — Delivery Notes): the in-app send box request for "Email Customer" when a mail provider is connected (PR 9).
 * Inputs: the note (with the address to use), its template values, its PDF and item loaders, and what to do once it was sent.
 * Output: a SendEmailRequest: the delivery note PDF attached, and when the note may have a CoC (a linked job with a passing or
 * concession inspection, and items), the cert pack: the CoC PDF plus the job's certificate files (the server reads those itself).
 * Must not change: nothing is sent here. The box sends only on its Send click; onSent (stamping the e-mailed time) runs only once the
 * provider accepted it. A cert pack whose certificates can't be looked up is not offered, and the box says so: the note can still go.
 * What the box was opened with (the job's number, the certificate count, the items) is checked again at Send: the server answers 409
 * if the job or its certificates changed, and the box refuses if the items did (see send-email-button's `unchanged`).
 */
import type { ReactElement } from "react";

import type { SendEmailRequest } from "@/components/email/send-email-button";
import { type CocNote, buildCocPdf, loadNoteCocContext } from "@/components/delivery-notes/coc-pdf";
import { cocIssueBlock } from "@/lib/delivery-cert-pack";
import { pdfBlob } from "@/lib/download-pdf";
import type { TemplateVars } from "@/lib/email/templates/defaults";

type Items = Array<{ description: string; quantity: number }>;

/** What the box says when the certificates couldn't be looked up and so no pack is offered. */
export const CERT_PACK_LOOKUP_FAILED = "The job's certificates couldn't be looked up, so the cert pack isn't offered. The delivery note itself can still be sent, or close this box and try again.";

const MAX_NAMED_CERTS = 5;

/** The tick's words: what the cert pack adds, with the certificate files by name. */
export function certPackLabel(ref: string, certFileNames: readonly string[]): string {
  const coc = `certificate-of-conformity-${ref}.pdf`;
  const count = certFileNames.length;
  if (!count) return `Attach the cert pack: ${coc}`;
  const shown = certFileNames.slice(0, MAX_NAMED_CERTS).join(", ") + (count > MAX_NAMED_CERTS ? ` and ${count - MAX_NAMED_CERTS} more` : "");
  return `Attach the cert pack: ${coc} and the job's ${count} certificate${count === 1 ? "" : "s"} (${shown})`;
}

/** The same items, in the same order. */
export function sameItems(a: Items, b: Items): boolean {
  return a.length === b.length && a.every((item, i) => item.description === b[i].description && item.quantity === b[i].quantity);
}

export async function deliveryNoteSendRequest(input: {
  note: CocNote & { id: string; email: string };
  vars: TemplateVars;
  buildPdf: () => Promise<ReactElement>;
  fetchItems: () => Promise<Items>;
  /** The note's items as they are in the database now (not the page's copy), read again when Send is clicked. Omitted: not re-checked. */
  recheckItems?: () => Promise<Items>;
  onSent: () => void;
}): Promise<SendEmailRequest> {
  const { note } = input;
  let pack: SendEmailRequest["pack"];
  let packNotice: string | undefined;
  let opened: Items | null = null;
  try {
    const [context, items] = await Promise.all([loadNoteCocContext(note), input.fetchItems()]);
    opened = items;
    if (items.length && !cocIssueBlock(context)) {
      pack = {
        label: certPackLabel(note.ref, context.certs.map((cert) => cert.file_name)),
        pdfs: [{ filename: `certificate-of-conformity-${note.ref}.pdf`, build: async () => pdfBlob(await buildCocPdf(note, async () => items, context)) }],
        jobCerts: context.certs.length > 0,
        expect: { jobNo: context.job?.jobNo ?? note.job, certCount: context.certs.length },
      };
    }
  } catch {
    pack = undefined;
    packNotice = CERT_PACK_LOOKUP_FAILED;
  }
  const recheck = input.recheckItems;
  const seen = opened;
  return {
    kind: "delivery_note", recordId: note.id, templateKey: "delivery_note", to: note.email, vars: input.vars,
    pdf: { filename: `delivery-note-${note.ref}.pdf`, build: async () => pdfBlob(await input.buildPdf()) },
    pack, packNotice, mailAppOnlyAfterError: true, onSent: input.onSent,
    // The items (and so the quantities) on the PDFs: unchanged since the box was opened, or Send is refused.
    unchanged: recheck && seen ? async () => sameItems(seen, await recheck()) : undefined,
  };
}
