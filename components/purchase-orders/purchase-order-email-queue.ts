"use client";

/**
 * BOUNDARY (module 4, Purchase orders): what a group e-mail (components/invoices/selected-documents-email) needs for ticked purchase orders.
 * Inputs: the ticked orders, the page's own PDF builder and what to tell the page. Output: the request, one e-mail for each supplier.
 * Must not change: NOTHING IS SENT here; drafts and cancelled orders are left out by name; no more orders than one review holds, said before any PDF
 * is made; every order is read again as the box opens, and its PDF and wording are made from that; just before an e-mail goes each of its orders is
 * read again, and one that has changed stops that e-mail; a supplier's record is never changed from here; an order shows as sent only once the
 * database confirmed it, and one already marked as sent or received is not marked again.
 */
import type { ReactElement } from "react";

import type { BulkSendRequest } from "@/components/email/bulk-send-queue-dialog";
import { auditEvent } from "@/lib/audit";
import type { CompanyProfile } from "@/lib/company";
import { fmtDate } from "@/lib/dates";
import { pdfBlob } from "@/lib/download-pdf";
import { queueSizeProblem } from "@/lib/email/bulk-send-queue";
import { unchangedSince } from "@/lib/email/document-send";
import { renderTemplate } from "@/lib/email/templates/defaults";
import { loadTemplateOverride } from "@/lib/email/templates/store";
import { purchaseOrderTotalIncVat } from "@/lib/purchase-order-total";
import { NON_RECEIVABLE_PO_STATUSES, updatePurchaseOrders } from "@/lib/purchase-order-update";
import { PO_COLUMNS, type PurchaseOrderRow, purchaseOrderEmailVars, toPurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";
import { purchaseOrderLeftOut, purchaseOrdersEmailText, recordsAsSent } from "@/lib/purchase-orders/purchase-orders-email";
import { readByIds } from "@/lib/read-by-ids";
import { supabase } from "@/lib/supabase";
import { fetchSuppliersFromSupabase } from "@/lib/supabase-business";
import { ValidationError } from "@/lib/validation/schemas";
import { companyVat } from "@/lib/vat";

export async function purchaseOrderEmailRequest({ ticked, profile, buildPdf, onSent, onTrouble }: {
  ticked: readonly PurchaseOrderRow[];
  profile: CompanyProfile;
  buildPdf: (po: PurchaseOrderRow, profile: CompanyProfile) => Promise<ReactElement>;
  /** These went: untick them. `marked`: the ones whose sent date was recorded now, to show it. */
  onSent: (ids: string[], marked: string[], sentAt: string) => void;
  /** Something wasn't recorded: read the list again. */
  onTrouble: () => void;
}): Promise<BulkSendRequest<PurchaseOrderRow>> {
  const client = supabase;
  if (!client) throw new Error("Supabase is not configured.");
  const tooMany = queueSizeProblem(ticked.filter((po) => !purchaseOrderLeftOut(po.status)).length, "purchase orders");
  if (tooMany) throw new ValidationError(tooMany);
  const [override, read] = await Promise.all([
    loadTemplateOverride(client, "purchase_order"),
    // The 50 a box holds are the ones to e-mail: any number of others (cancelled, draft) can be ticked with them.
    readByIds(ticked.map((po) => po.id), (ids) => client.from("purchase_orders").select(`${PO_COLUMNS}, updated_at`).in("id", ids)),
  ]);
  if (read.error) throw new ValidationError("The purchase orders couldn't be checked. Try again.");
  const now = new Map(((read.data ?? []) as unknown as Record<string, unknown>[]).map((row) => [String(row.id), { po: toPurchaseOrderRow(row), updatedAt: row.updated_at ? String(row.updated_at) : undefined }]));
  const { registered, standardRate } = companyVat(profile);
  const marked = new Set<string>();
  return {
    kind: "purchase_order",
    party: "supplier",
    documents: ticked.map((listed) => {
      const { po, updatedAt } = now.get(listed.id) ?? { po: listed, updatedAt: undefined };
      const sinceOpening = unchangedSince("purchase_orders", po.id, updatedAt);
      return {
        id: po.id, reference: po.ref, partyName: po.supplier, date: po.date, amount: purchaseOrderTotalIncVat(po, { registered, standardRate }), record: po,
        leftOut: now.has(listed.id) ? purchaseOrderLeftOut(po.status) : "It couldn't be read. Refresh the page and try again.",
        sentBefore: po.sentAt ? fmtDate(po.sentAt) : null,
        unchanged: async () => {
          if (sinceOpening && !await sinceOpening()) throw new ValidationError(`${po.ref} was changed after you opened this box, so this email was not sent. Close the box and start again.`);
          return true;
        },
        pdf: { filename: `purchase-order-${po.ref}.pdf`, build: async () => pdfBlob(await buildPdf(po, profile)) },
      };
    }),
    loadParties: fetchSuppliersFromSupabase,
    compose: (orders) => {
      if (orders.length > 1) return purchaseOrdersEmailText(orders, profile.name);
      const { subject, text } = renderTemplate("purchase_order", purchaseOrderEmailVars(orders[0], profile.name), override);
      return { subject, body: text };
    },
    recordSent: async (ids, sentAt) => {
      const toMark = ids.filter((id) => { const row = now.get(id); return !row || recordsAsSent(row.po); });
      const updated = toMark.length
        ? await updatePurchaseOrders(client, toMark, { sent_at: sentAt }, { excludeStatuses: NON_RECEIVABLE_PO_STATUSES }).catch((error: unknown) => { console.error(error); return [] as string[]; })
        : [];
      for (const id of updated) marked.add(id);
      if (updated.length < toMark.length) onTrouble();
      return { confirmed: ids.filter((id) => !toMark.includes(id) || updated.includes(id)) };
    },
    onRecorded: (ids, sentAt) => {
      const markedNow = ids.filter((id) => marked.has(id));
      onSent(ids, markedNow, sentAt);
      for (const id of markedNow) void auditEvent({ action: "SEND", entityTable: "purchase_orders", entityId: id, newData: { sent_at: sentAt } });
    },
  };
}
