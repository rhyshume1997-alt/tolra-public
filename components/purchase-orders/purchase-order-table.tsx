"use client";

/**
 * BOUNDARY (module 4, Purchase orders): the table of orders, as rows, cards or a list. Inputs: the orders to draw (the first of the filtered
 * list), how many the filters show, the ticks, the archive, the company's VAT settings and what each button does. Outputs: the drawn rows and
 * the presses a person makes. Must not change: nothing is read or saved here; every figure comes from lib/purchase-order-total; a button is
 * offered only when lib/purchase-order-update says the order's status allows it. The first rows are drawn at once and the rest straight after,
 * in a render a tap can interrupt; a row is drawn again only when something it shows has changed.
 */
import Link from "next/link";
import { type ChangeEvent, memo, useEffect, useMemo, useRef } from "react";

import { DateWithMonth } from "@/components/date-with-month";
import { ArchiveButton } from "@/components/phase-filter";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { SelectBox } from "@/components/ui/select-box";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ArchiveChoice, ManualState, Phase } from "@/lib/archive";
import { useDateFormat } from "@/lib/date-format-preference";
import { fmtDate } from "@/lib/dates";
import { gbp } from "@/lib/money";
import { PO_TOTAL_LABEL, purchaseOrderTotalIncVat } from "@/lib/purchase-order-total";
import { canReceivePurchaseOrder, canRecordPurchaseOrderSent } from "@/lib/purchase-order-update";
import type { PurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";
import { purchaseOrderStatusKey, purchaseOrderStatusText } from "@/lib/status-colours";
import { useFirstRows } from "@/lib/use-first-rows";


export type PurchaseOrderRowActions = {
  view: (po: PurchaseOrderRow) => void;
  edit: (po: PurchaseOrderRow) => void;
  issue: (po: PurchaseOrderRow) => void;
  recordSent: (po: PurchaseOrderRow) => void;
  markReceived: (po: PurchaseOrderRow) => void;
};

type Shared = {
  isVisible: (column: string) => boolean;
  saving: boolean;
  canArchive: boolean;
  setArchive: (id: string, state: ArchiveChoice) => Promise<void>;
  onTick: (key: string, event: ChangeEvent<HTMLInputElement>) => void;
};

type RowProps = Shared & {
  po: PurchaseOrderRow;
  ticked: boolean;
  phase: Phase;
  manual: ManualState | undefined;
  vatRegistered: boolean;
  standardRate: number;
  /** The person's date format: dates are written with it, so a row is drawn again when it changes. */
  dateFormat: string;
  act: PurchaseOrderRowActions;
};

const PurchaseOrderTableRow = memo(function PurchaseOrderTableRow({ po, ticked, phase, manual, vatRegistered, standardRate, isVisible, saving, canArchive, setArchive, onTick, act }: RowProps) {
  return (
    <TableRow className={po.status === "received" ? "block bg-green-50 md:table-row" : "block md:table-row"}>
      <TableCell className="block md:table-cell"><SelectBox aria-label={`Select ${po.ref}`} checked={ticked} onChange={(event) => onTick(po.id, event)} /></TableCell>
      {isVisible("ref") ? <TableCell data-label="PO Ref" className="block font-mono font-semibold md:table-cell">{po.ref}</TableCell> : null}
      {isVisible("supplier") ? <TableCell data-label="Supplier" className="block md:table-cell">{po.supplier}</TableCell> : null}
      {isVisible("date") ? <TableCell data-label="Order Date" className="block md:table-cell"><DateWithMonth date={po.date} /></TableCell> : null}
      {isVisible("delivery") ? <TableCell data-label="Expected Delivery" className="block md:table-cell">{fmtDate(po.delivery)}</TableCell> : null}
      {isVisible("value") ? <TableCell data-label={PO_TOTAL_LABEL} className="block md:table-cell">{gbp(purchaseOrderTotalIncVat(po, { registered: vatRegistered, standardRate }), 2)}</TableCell> : null}
      {isVisible("status") ? <TableCell data-label="Status" className="block md:table-cell"><StatusBadge status={purchaseOrderStatusKey(po.status)} label={purchaseOrderStatusText(po.status)} className={po.status === "partial_received" ? undefined : "capitalize"} />{po.status === "received" && po.receivedAt ? <p className="mt-1 text-xs text-slate-500">Received {fmtDate(po.receivedAt)}</p> : null}</TableCell> : null}
      <TableCell data-actions className="block md:table-cell"><div className="flex flex-wrap items-center gap-2">
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => act.view(po)}>View</Button>
          {canArchive ? <ArchiveButton id={po.id ? String(po.id) : undefined} phase={phase} manual={manual} onSet={setArchive} /> : null}
        </div>
        <Button variant="outline" size="sm" onClick={() => act.edit(po)}>Edit</Button>
        {po.status === "draft" ? <Button size="sm" disabled={saving} className="bg-brand text-brand-ink" onClick={() => act.issue(po)}>Issue</Button> : null}
        {canRecordPurchaseOrderSent(po.status) && !po.sentAt ? <Button variant="outline" size="sm" disabled={saving} onClick={() => act.recordSent(po)}>Record Sent</Button> : null}
        <Button variant="outline" size="sm" disabled={saving || !canReceivePurchaseOrder(po.status)} onClick={() => act.markReceived(po)}>Mark Received</Button>
        <Button asChild size="sm" className="bg-brand text-brand-ink"><Link prefetch={false} href={`/purchase-orders/${encodeURIComponent(po.id)}/print`}>Print PO</Link></Button>
      </div></TableCell>
    </TableRow>
  );
});

export function PurchaseOrderTable({ rows, held, total, view, vat, phaseOf, manual, drawnTicked, onHeader, isTicked, actions, ...shared }: Shared & {
  /** The orders to draw. */
  rows: readonly PurchaseOrderRow[];
  /** Last visit's rows on a page opened by a tap (lib/use-first-rows). */
  held?: boolean;
  /** How many the filters show. */
  total: number;
  view: string;
  vat: { registered: boolean; standardRate: number };
  phaseOf: (po: PurchaseOrderRow) => Phase;
  manual: ReadonlyMap<string, ManualState>;
  drawnTicked: boolean;
  onHeader: (event: ChangeEvent<HTMLInputElement>) => void;
  isTicked: (key: string) => boolean;
  actions: PurchaseOrderRowActions;
}) {
  const drawn = useFirstRows(rows.length, held);
  const dateFormat = useDateFormat();
  // The page makes its handlers again on every render: the rows get one set that always calls the newest.
  const latest = useRef(actions);
  useEffect(() => { latest.current = actions; });
  const act = useMemo<PurchaseOrderRowActions>(() => ({
    view: (po) => latest.current.view(po),
    edit: (po) => latest.current.edit(po),
    issue: (po) => latest.current.issue(po),
    recordSent: (po) => latest.current.recordSent(po),
    markReceived: (po) => latest.current.markReceived(po),
  }), []);
  const { isVisible } = shared;
  return (
    <Card><CardContent className="p-0"><Table data-view={view}>
      <TableHeader className="hidden md:table-header-group"><TableRow>
        <TableHead><SelectBox aria-label={rows.length < total ? `Select the ${rows.length} purchase orders on this page` : `Select all ${total} filtered purchase orders`} checked={drawnTicked} onChange={onHeader} /></TableHead>
        {isVisible("ref") ? <TableHead>PO Ref</TableHead> : null}{isVisible("supplier") ? <TableHead>Supplier</TableHead> : null}{isVisible("date") ? <TableHead>Order Date</TableHead> : null}{isVisible("delivery") ? <TableHead>Expected Delivery</TableHead> : null}{isVisible("value") ? <TableHead>{PO_TOTAL_LABEL}</TableHead> : null}{isVisible("status") ? <TableHead>Status</TableHead> : null}<TableHead>Actions</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.slice(0, drawn).map((po) => (
        <PurchaseOrderTableRow
          key={po.id} po={po} ticked={isTicked(po.id)} phase={phaseOf(po)} manual={po.id ? manual.get(String(po.id)) : undefined}
          vatRegistered={vat.registered} standardRate={vat.standardRate} dateFormat={dateFormat} act={act} {...shared}
        />
      ))}</TableBody>
    </Table></CardContent></Card>
  );
}
