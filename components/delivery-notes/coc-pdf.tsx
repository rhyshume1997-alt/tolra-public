"use client";

/**
 * BOUNDARY (Module 4 — Delivery Notes): the Certificate of Conformity PDF element for one delivery note, used by the CoC / cert pack
 * buttons (delivery-cert-pack-actions.tsx) and the in-app send box's cert pack (delivery-note-send.ts).
 * Inputs: the note, its item loader, and optionally its already-loaded CoC context. Output: the PDF element.
 * Must not change: NEVER statically import @react-pdf/renderer or components/pdf/* (lazy-load guardrail); read only; refuses
 * (ValidationError) when the note may not have a CoC (cocIssueBlock) or has no items.
 */
import type { ReactElement } from "react";

import { requireCompanyProfile } from "@/lib/company";
import { resolveCustomerAddress } from "@/lib/customers";
import { fmtDate } from "@/lib/dates";
import { type CocReadClient, type DeliveryCocContext, buildCocData, cocIssueBlock, loadDeliveryCocContext } from "@/lib/delivery-cert-pack";
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

export type CocNote = { ref: string; customer: string; job: string; date: string; shipDate?: string; salesOrderId?: string; demo?: boolean };

/** The note's CoC context (job, inspection, certificates); an empty one in the demo or without a database. */
export function loadNoteCocContext(note: CocNote): Promise<DeliveryCocContext> {
  return supabase && !note.demo
    ? loadDeliveryCocContext(supabase as unknown as CocReadClient, { jobNo: note.job, salesOrderId: note.salesOrderId })
    : Promise.resolve({ job: null, customerPo: null, inspectionLine: null, certs: [] });
}

export async function buildCocPdf(note: CocNote, fetchItems: () => Promise<Array<{ description: string; quantity: number }>>, preloaded?: DeliveryCocContext): Promise<ReactElement> {
  const profile = await requireCompanyProfile();
  const items = await fetchItems();
  if (!items.length) throw new ValidationError("This delivery note has no items, so there is nothing to certify.");
  const [billTo, context] = await Promise.all([resolveCustomerAddress(note.customer), preloaded ? Promise.resolve(preloaded) : loadNoteCocContext(note)]);
  const blocked = cocIssueBlock(context);
  if (blocked) throw new ValidationError(blocked);
  const shipDate = fmtDate(note.shipDate || note.date);
  // Loaded only on button press, never statically imported with the page.
  const { CertificateOfConformityPDF } = await import("@/components/pdf/CertificateOfConformityPDF");
  return <CertificateOfConformityPDF data={buildCocData({ deliveryRef: note.ref, shipDate, billTo, items, context, company: profile })} />;
}
