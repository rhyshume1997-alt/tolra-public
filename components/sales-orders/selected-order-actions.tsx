"use client";

/**
 * BOUNDARY (module 3, Sales Orders): e-mailing and downloading the ticked orders, beside Convert, Despatch and Archive.
 *   - "Email selected": the order acknowledgements. One ticked order goes the way it always has (the page's own "Send acknowledgement"). Several for one
 *     customer go in one e-mail, each as its own PDF: the PDFs are made first, then the send box opens. Orders for two or more customers open the review
 *     box (components/email/bulk-send-queue-dialog): one e-mail for each customer, all shown before its one Send button.
 *     NOTHING IS SENT until the person presses Send in one of those boxes. Like "Send acknowledgement", offered only when the company sends from Tolra.
 *   - "Download PDFs (.zip)" (components/pdf-batch-actions): the same PDFs and file names as "Download PDF".
 * Inputs: the ticked orders that the filters still show (`rows` of useListTicks), the page's own PDF builder, its one-order send and its
 * one-action-at-a-time guard (`run`). Outputs: none, a sales order has no "sent" date to show. Must not change: an order is acknowledged only under our
 * own number; one linked to another customer than it is made out to is left out by name; an order that changed since the list was loaded stops the e-mail and is named.
 */
import type { ReactElement } from "react";
import { useState } from "react";
import { toast } from "sonner";

import type { BulkSendRequest } from "@/components/email/bulk-send-queue-dialog";
import { type SendEmailRequest, SendEmailDialog } from "@/components/email/send-email-button";
import { PdfBatchActions } from "@/components/pdf-batch-actions";
import { panelOnDemand } from "@/components/ui/on-demand";
import { ackPdfName, ordersUnchanged, salesOrderQueueRequest } from "@/components/sales-orders/sales-order-email-queue";
import { Button } from "@/components/ui/button";
import { requireCompanyProfile } from "@/lib/company";
import { fetchCustomers } from "@/lib/customers";
import { DEMO_MODE } from "@/lib/demo";
import { pdfBlob } from "@/lib/download-pdf";
import { invoicePdfsTooBig } from "@/lib/email/attachment-check";
import { onFileFor } from "@/lib/email/bulk-send-queue";
import { errorText } from "@/lib/pdf-error-text";
import { type AckOrder, acknowledgementText, customersToEmail, pickForEmail } from "@/lib/sales-orders/ack-bundle";
import { ValidationError } from "@/lib/validation/schemas";

/** The review box: its code comes when several customers' acknowledgements are e-mailed. */
const BulkSendQueueDialog = panelOnDemand(() => import("@/components/email/bulk-send-queue-dialog").then((m) => m.BulkSendQueueDialog), { openWhen: ({ request }) => request !== null }) as typeof import("@/components/email/bulk-send-queue-dialog").BulkSendQueueDialog;

/** How many orders' PDFs are made at the same time. */
const AT_ONCE = 4;
const ORDERS = { one: "sales order", many: "sales orders" };
const pdfDetails = (order: AckOrder) => ({ label: order.ref, filename: `sales-order-${order.ref}.pdf`, entityTable: "sales_orders" as const, entityId: order.ref });

export function SelectedOrderActions<T extends AckOrder>({ ticked, disabled, connected, run, buildPdf, sendOne }: {
  /** Ticked AND still in the filtered list. */
  ticked: T[];
  /** Something is being saved, or the rows on screen aren't the fresh ones yet. */
  disabled: boolean;
  /** The company sends e-mail from inside Tolra. */
  connected: boolean;
  run: <R>(work: () => Promise<R>) => Promise<R | undefined>;
  buildPdf: (order: T) => Promise<ReactElement>;
  sendOne: (order: T) => Promise<void>;
}) {
  /** Several customers: the review box. A new object starts the review again, so it is made once for each press. */
  const [queue, setQueue] = useState<BulkSendRequest<T> | null>(null);
  const [request, setRequest] = useState<SendEmailRequest | null>(null);
  const [making, setMaking] = useState<string | null>(null);

  /** Every order's PDF, a few at a time. One that can't be made stops the lot and is named. */
  async function makePdfs(orders: T[]) {
    const files: Array<{ id: string; filename: string; blob: Blob }> = [];
    for (let at = 0; at < orders.length; at += AT_ONCE) {
      setMaking(`Making PDFs (${at} of ${orders.length})`);
      files.push(...await Promise.all(orders.slice(at, at + AT_ONCE).map(async (order) => {
        try {
          return { id: order.id ?? "", filename: ackPdfName(order), blob: await pdfBlob(await buildPdf(order)) };
        } catch (err) {
          throw new ValidationError(`${order.soNumber}: ${errorText(err)} Nothing was sent. Untick it to send the others.`);
        }
      })));
    }
    return files;
  }

  async function emailSelected() {
    // One ticked order: the page's own way, which also says why it can't go.
    if (ticked.length === 1) { await sendOne(ticked[0]); return; }
    await run(async () => {
      try {
        // Read first: an order linked to another customer than it is made out to must not go with others.
        const customers = ticked.length ? await fetchCustomers() : [];
        const pick = pickForEmail(ticked, customers);
        const several = customersToEmail(ticked, customers) > 1;
        if (!pick.ok && !several) { toast.error(pick.reason); return; }
        if (pick.ok && pick.leftOut) toast.info(pick.leftOut);
        if (pick.ok && pick.orders.length === 1) { await sendOne(pick.orders[0]); return; }
        const { name: companyName } = await requireCompanyProfile();
        if (!pick.ok) { setQueue(await salesOrderQueueRequest({ ticked, customers, companyName, buildPdf })); return; }
        const { orders } = pick;
        const unchanged = [...(await ordersUnchanged(orders)).values()];
        const [first, ...others] = await makePdfs(orders);
        const tooBig = invoicePdfsTooBig([first, ...others].reduce((sum, file) => sum + file.blob.size, 0), "sales orders");
        if (tooBig) throw new ValidationError(tooBig);
        // The address the server would accept for them, or none: never a guess between two customers of the same name.
        const { accepted: [to = null] } = onFileFor(orders.map((order) => ({ partyName: order.customer, partyId: order.customerId })), customers);
        if (!to) toast.info(`No email address on file for ${orders[0].customer}. Add one on the Customers page, or type it into the email.`);
        setRequest({
          // The template isn't used: `initial` is the text, as in salesOrderAckRequest.
          kind: "sales_order", recordId: first.id, templateKey: "quote", vars: {}, to, initial: acknowledgementText(orders, companyName),
          pdf: { filename: first.filename, build: async () => first.blob },
          also: others.map((file) => ({ recordId: file.id, pdf: { filename: file.filename, build: async () => file.blob } })),
          unchanged: async () => (await Promise.all(unchanged.map((check) => check()))).every(Boolean),
          mailAppOnlyAfterError: true,
        });
      } catch (err) {
        toast.error(errorText(err));
      } finally {
        setMaking(null);
      }
    });
  }

  return (
    <>
      {connected && !DEMO_MODE ? <Button variant="outline" disabled={disabled} onClick={() => void emailSelected()}>{making ?? "Email selected"}</Button> : null}
      <PdfBatchActions items={ticked} describe={pdfDetails} build={buildPdf} noun={ORDERS} zipName="Sales orders" print={false} disabled={disabled} />
      <BulkSendQueueDialog request={queue} onClose={() => setQueue(null)} />
      <SendEmailDialog request={request} onClose={() => setRequest(null)} />
    </>
  );
}
