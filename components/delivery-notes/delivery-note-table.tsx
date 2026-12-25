"use client";

/**
 * BOUNDARY (module 4, Delivery notes): the table of notes, as rows, cards or a list. Inputs: the notes to draw (the first of the filtered list),
 * how many the filters show, the ticks, the archive, each note's invoice line and what each button does. Outputs: the drawn rows and the presses a
 * person makes. Must not change: nothing is read or saved here; a note that has gone out can't be edited; "Email Customer" is offered only to
 * admin and office. The first rows are drawn at once and the rest straight after, in a render a tap can interrupt; a row is drawn again only
 * when something it shows has changed.
 */
import Link from "next/link";
import { type ChangeEvent, memo, useEffect, useMemo, useRef } from "react";

import { DateWithMonth } from "@/components/date-with-month";
import { ArchiveButton } from "@/components/phase-filter";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { SelectBox } from "@/components/ui/select-box";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ArchiveChoice, ManualState, Phase } from "@/lib/archive";
import { useDateFormat } from "@/lib/date-format-preference";
import { fmtDate, fmtDateTime } from "@/lib/dates";
import type { DeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import type { NoteInvoiceState } from "@/lib/delivery-notes/use-invoice-states";
import { invoiceHref } from "@/lib/invoice-link";
import { deliveryNoteStatusKey } from "@/lib/status-colours";
import { useFirstRows } from "@/lib/use-first-rows";

export type DeliveryNoteRowActions = {
  view: (note: DeliveryNoteRow) => void;
  edit: (note: DeliveryNoteRow) => void;
  despatch: (note: DeliveryNoteRow) => void;
  sign: (note: DeliveryNoteRow) => void;
  email: (note: DeliveryNoteRow) => void;
};

type Shared = {
  isVisible: (column: string) => boolean;
  saving: boolean;
  canEmail: boolean;
  canArchive: boolean;
  setArchive: (id: string, state: ArchiveChoice) => Promise<void>;
  onTick: (key: string, event: ChangeEvent<HTMLInputElement>) => void;
};

type RowProps = Shared & {
  note: DeliveryNoteRow;
  invoice: NoteInvoiceState | null;
  ticked: boolean;
  phase: Phase;
  manual: ManualState | undefined;
  /** The person's date format: dates are written with it, so a row is drawn again when it changes. */
  dateFormat: string;
  act: DeliveryNoteRowActions;
};

function InvoiceLine({ invoice }: { invoice: NoteInvoiceState }) {
  if (invoice.checking) return <p className="mt-1 text-xs text-slate-500">{invoice.label}</p>;
  return (
    <p className={`mt-1 text-xs ${invoice.attention ? "font-medium text-amber-800" : "text-slate-600"}`} data-testid="note-invoice-state" title={invoice.detail}>
      {invoice.invoiceId ? <Link prefetch={false} href={invoiceHref(invoice.invoiceId)} className="underline">{invoice.label}</Link> : invoice.label}
    </p>
  );
}

const DeliveryNoteTableRow = memo(function DeliveryNoteTableRow({ note, invoice, ticked, phase, manual, isVisible, saving, canEmail, canArchive, setArchive, onTick, act }: RowProps) {
  const goneOut = ["despatched", "delivered", "signed"].includes(note.status);
  return (
    <TableRow className={note.status === "signed" ? "block bg-green-50 md:table-row" : "block md:table-row"}>
      <TableCell className="block md:table-cell"><SelectBox aria-label={`Select ${note.ref}`} checked={ticked} onChange={(event) => onTick(note.id, event)} /></TableCell>
      {isVisible("ref") ? <TableCell data-label="DN Ref" className="block font-mono font-semibold md:table-cell">{note.ref}</TableCell> : null}
      {isVisible("customer") ? <TableCell data-label="Customer" className="block md:table-cell">{note.customer || "Customer not linked"}</TableCell> : null}
      {isVisible("job") ? <TableCell data-label="Job Ref" className="block md:table-cell">{note.job || "No linked job"}</TableCell> : null}
      {isVisible("date") ? <TableCell data-label="Delivery Date" className="block md:table-cell"><DateWithMonth date={note.date} /></TableCell> : null}
      {isVisible("status") ? <TableCell data-label="Status" className="block md:table-cell"><StatusBadge status={deliveryNoteStatusKey(note.status)} label={note.status} className="capitalize" />{note.signed_at ? <p className="mt-1 text-xs text-slate-500">Signed {fmtDate(note.signed_at)}</p> : null}{invoice ? <InvoiceLine invoice={invoice} /> : null}</TableCell> : null}
      {isVisible("email") ? <TableCell data-label="Email" className="block md:table-cell">{note.emailed_at ? <Badge variant="outline">Emailed {fmtDateTime(note.emailed_at)}</Badge> : <span className="text-sm text-slate-500">Not emailed</span>}</TableCell> : null}
      <TableCell data-actions className="block md:table-cell"><div className="flex flex-wrap items-center gap-2">
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => act.view(note)}>View</Button>
          {canArchive ? <ArchiveButton id={note.id ? String(note.id) : undefined} phase={phase} manual={manual} onSet={setArchive} /> : null}
        </div>
        <Button variant="outline" size="sm" disabled={goneOut} title={goneOut ? "A delivery note that has been despatched can't be edited" : undefined} onClick={() => act.edit(note)}>Edit</Button>
        <Button asChild size="sm" className="bg-brand text-brand-ink"><Link prefetch={false} href={`/delivery-notes/${encodeURIComponent(note.id)}/print`}>Print</Link></Button>
        {note.status === "awaiting" ? <Button size="sm" disabled={saving} className="bg-green-600 text-white hover:bg-green-700" onClick={() => act.despatch(note)}>Mark Despatched</Button> : null}
        {note.status === "signed" ? null : <Button variant="outline" size="sm" onClick={() => act.sign(note)}>Mark Signed</Button>}
        {canEmail ? <Button variant="outline" size="sm" onClick={() => act.email(note)}>Email Customer</Button> : null}
      </div></TableCell>
    </TableRow>
  );
});

export function DeliveryNoteTable({ rows, held, total, view, phaseOf, manual, invoiceOf, drawnTicked, onHeader, isTicked, actions, ...shared }: Shared & {
  /** The notes to draw. */
  rows: readonly DeliveryNoteRow[];
  /** Last visit's rows on a page opened by a tap (lib/use-first-rows). */
  held?: boolean;
  /** How many the filters show. */
  total: number;
  view: string;
  phaseOf: (note: DeliveryNoteRow) => Phase;
  manual: ReadonlyMap<string, ManualState>;
  invoiceOf: (note: DeliveryNoteRow) => NoteInvoiceState | null;
  drawnTicked: boolean;
  onHeader: (event: ChangeEvent<HTMLInputElement>) => void;
  isTicked: (key: string) => boolean;
  actions: DeliveryNoteRowActions;
}) {
  const drawn = useFirstRows(rows.length, held);
  const dateFormat = useDateFormat();
  // The page makes its handlers again on every render: the rows get one set that always calls the newest.
  const latest = useRef(actions);
  useEffect(() => { latest.current = actions; });
  const act = useMemo<DeliveryNoteRowActions>(() => ({
    view: (note) => latest.current.view(note),
    edit: (note) => latest.current.edit(note),
    despatch: (note) => latest.current.despatch(note),
    sign: (note) => latest.current.sign(note),
    email: (note) => latest.current.email(note),
  }), []);
  const { isVisible } = shared;
  return (
    <Card><CardContent className="p-0"><Table data-view={view}>
      <TableHeader className="hidden md:table-header-group"><TableRow>
        <TableHead><SelectBox aria-label={rows.length < total ? `Select the ${rows.length} delivery notes on this page` : `Select all ${total} filtered delivery notes`} checked={drawnTicked} onChange={onHeader} /></TableHead>
        {isVisible("ref") ? <TableHead>DN Ref</TableHead> : null}{isVisible("customer") ? <TableHead>Customer</TableHead> : null}{isVisible("job") ? <TableHead>Job Ref</TableHead> : null}{isVisible("date") ? <TableHead>Delivery Date</TableHead> : null}{isVisible("status") ? <TableHead>Status</TableHead> : null}{isVisible("email") ? <TableHead>Email</TableHead> : null}<TableHead>Actions</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.slice(0, drawn).map((note) => (
        <DeliveryNoteTableRow
          key={note.id} note={note} invoice={invoiceOf(note)} ticked={isTicked(note.id)} phase={phaseOf(note)} manual={note.id ? manual.get(String(note.id)) : undefined}
          dateFormat={dateFormat} act={act} {...shared}
        />
      ))}</TableBody>
    </Table></CardContent></Card>
  );
}
