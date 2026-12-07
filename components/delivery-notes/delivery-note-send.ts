"use client";

/**
 * BOUNDARY (Module 4 — Delivery Notes): the in-app send box request for "Email Customer" when a mail provider is connected (PR 9).
 * Inputs: the note (with the address to use), its template values, its PDF and item loaders, and what to do once it was sent.
 * Output: a SendEmailRequest: the delivery note PDF attached, and when the note may have a CoC (a linked job with a passing or
 * concession inspection, and items), the cert pack: the CoC PDF plus the job's certificate files (the server reads those itself).
 * Must not change: nothing is sent here. The box sends only on its Send click; onSent (stamping the e-mailed time) runs only once the
 * provider accepted it. A cert pack that can't be checked is simply not offered: the note can still go.
 */
import type { ReactElement } from "react";

import type { SendEmailRequest } from "@/components/email/send-email-button";
import { type CocNote, buildCocPdf, loadNoteCocContext } from "@/components/delivery-notes/coc-pdf";
import { cocIssueBlock } from "@/lib/delivery-cert-pack";
import { pdfBlob } from "@/lib/download-pdf";
import type { TemplateVars } from "@/lib/email/templates/defaults";

type Items = Array<{ description: string; quantity: number }>;

/** The tick's words: what the cert pack adds. */
export function certPackLabel(ref: string, jobCerts: number): string {
  const coc = `certificate-of-conformity-${ref}.pdf`;
  return jobCerts ? `Attach the cert pack: ${coc} and the job's ${jobCerts} certificate${jobCerts === 1 ? "" : "s"}` : `Attach the cert pack: ${coc}`;
}

export async function deliveryNoteSendRequest(input: {
  note: CocNote & { id: string; email: string };
  vars: TemplateVars;
  buildPdf: () => Promise<ReactElement>;
  fetchItems: () => Promise<Items>;
  onSent: () => void;
}): Promise<SendEmailRequest> {
  const { note } = input;
  let pack: SendEmailRequest["pack"];
  try {
    const [context, items] = await Promise.all([loadNoteCocContext(note), input.fetchItems()]);
    if (items.length && !cocIssueBlock(context)) {
      pack = {
        label: certPackLabel(note.ref, context.certs.length),
        pdfs: [{ filename: `certificate-of-conformity-${note.ref}.pdf`, build: async () => pdfBlob(await buildCocPdf(note, async () => items, context)) }],
        jobCerts: context.certs.length > 0,
      };
    }
  } catch {
    pack = undefined;
  }
  return {
    kind: "delivery_note", recordId: note.id, templateKey: "delivery_note", to: note.email, vars: input.vars,
    pdf: { filename: `delivery-note-${note.ref}.pdf`, build: async () => pdfBlob(await input.buildPdf()) },
    pack, mailAppOnlyAfterError: true, onSent: input.onSent,
  };
}
