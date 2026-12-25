"use client";

/**
 * BOUNDARY (module 4, Delivery notes): what happened to the invoice of each note that has gone out: "Draft invoice created", "Invoiced
 * INV-x", or why it isn't invoiced, from uninvoiced_delivery_notes() (migration 059).
 * Inputs: whether the person sees invoices (admin and office), the company, how many times the list has been read, every note and the notes
 * drawn. Outputs: one note's line, `checking` while it is read, or null when there is nothing to say.
 * Must not change: display only, nothing is saved. Which invoice a note is on comes with the note; it is asked again only for a note sent out
 * since the list was read, because the database can draft its invoice at that moment. A void or cancelled invoice is no invoice. A read that
 * failed says so; it is never shown as no invoice.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { DeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import { type LabelAnswer, useDrawnLabels } from "@/lib/purchase-orders/use-drawn-labels";
import { supabase } from "@/lib/supabase";
import { REASON_LABEL, isMissingFunction, toUninvoiced } from "@/lib/uninvoiced";

export type NoteInvoiceState = { label: string; detail?: string; attention: boolean; invoiceId?: string; checking?: boolean };

const CHUNK = 100;
const SENT_OUT = ["despatched", "delivered", "signed"];
const VOID_STATUSES = ["void", "voided", "cancelled", "canceled"];
const CHECKING: NoteInvoiceState = { label: "Checking its invoice…", attention: false, checking: true };
const NOT_CHECKED: NoteInvoiceState = { label: "Couldn't check its invoice", detail: "Refresh the page to try again.", attention: false };

type Raw = Record<string, unknown>;
type Known = {
  company: string | null;
  /** Invoices of the notes sent out since the list was read. */
  late: ReadonlyMap<string, string>;
  /** Notes sent out since, whose invoice couldn't be asked for. */
  lateFailed: ReadonlySet<string>;
  uninvoiced: ReadonlyMap<string, NoteInvoiceState>;
  uninvoicedFailed: boolean;
};

const goneOut = (note: DeliveryNoteRow) => !note.demo && SENT_OUT.includes(note.status);

/** Each invoice's line. Null: void or cancelled, so nothing to say. */
async function readInvoices(ids: string[]): Promise<LabelAnswer<NoteInvoiceState | null>> {
  const { data, error } = await supabase!.from("invoices").select("id, status, invoice_ref").in("id", ids);
  if (error) throw error;
  return {
    found: new Map(((data ?? []) as Raw[]).map((row) => {
      const invoiceId = String(row.id);
      const status = String(row.status ?? "draft");
      const state: NoteInvoiceState | null = VOID_STATUSES.includes(status.toLowerCase()) ? null
        : status === "draft" ? { label: "Draft invoice created", detail: "Waiting for a person to issue it (Invoicing).", attention: false, invoiceId }
        : { label: `Invoiced ${row.invoice_ref ? String(row.invoice_ref) : ""}`.trim(), attention: false, invoiceId };
      return [invoiceId, state] as const;
    })),
  };
}

async function readKnown(company: string | null, lateIds: string[]): Promise<Known> {
  const chunks: string[][] = [];
  for (let i = 0; i < lateIds.length; i += CHUNK) chunks.push(lateIds.slice(i, i + CHUNK));
  const [lateAnswers, uninvoiced] = await Promise.all([
    Promise.all(chunks.map((chunk) => supabase!.from("delivery_notes").select("id, invoice_id").in("id", chunk))),
    supabase!.rpc("uninvoiced_delivery_notes"),
  ]);
  const late = new Map<string, string>();
  const lateFailed = new Set<string>();
  lateAnswers.forEach(({ data, error }, i) => {
    if (error) for (const id of chunks[i]) lateFailed.add(id);
    for (const row of data ?? []) if (row.invoice_id) late.set(String(row.id), String(row.invoice_id));
  });
  // A database without 059 has no reasons to give: that is an answer, not a failure.
  const uninvoicedFailed = Boolean(uninvoiced.error) && !isMissingFunction(uninvoiced.error);
  if (uninvoicedFailed) console.error(uninvoiced.error);
  const reasons = new Map(((uninvoiced.data ?? []) as Raw[]).map(toUninvoiced)
    .map((row) => [row.id, { label: REASON_LABEL[row.reason], detail: row.detail, attention: row.reason !== "internal-job" }] as const));
  return { company, late, lateFailed, uninvoiced: reasons, uninvoicedFailed };
}

export function useInvoiceStates({ enabled, company, version, notes, drawn }: {
  enabled: boolean;
  company: string | null;
  /** Goes up each time the list has been read on this visit (0: not yet). */
  version: number;
  notes: readonly DeliveryNoteRow[];
  drawn: readonly DeliveryNoteRow[];
}): (note: DeliveryNoteRow) => NoteInvoiceState | null {
  const [answer, setAnswer] = useState<Known | null>(null);
  const known = answer?.company === company ? answer : null;
  const sentKey = useMemo(() => (enabled ? notes.filter(goneOut).map((note) => note.id).join(",") : ""), [enabled, notes]);
  /** The notes that had gone out when the list was last read: their rows say which invoice they are on. */
  const atRead = useRef<{ version: number; sent: ReadonlySet<string> }>({ version: 0, sent: new Set() });

  // Read again whenever the list is, and whenever a note goes out.
  useEffect(() => {
    if (!version || !supabase) return;
    const ids = sentKey ? sentKey.split(",") : [];
    if (atRead.current.version !== version) atRead.current = { version, sent: new Set(ids) };
    if (!ids.length) return;
    let active = true;
    void readKnown(company, ids.filter((id) => !atRead.current.sent.has(id)))
      .catch((error): Known => { console.error(error); return { company, late: new Map(), lateFailed: new Set(ids), uninvoiced: new Map(), uninvoicedFailed: true }; })
      .then((next) => { if (active) setAnswer(next); });
    return () => { active = false; };
  }, [company, version, sentKey]);

  const invoiceIdOf = useCallback((note: DeliveryNoteRow) => note.invoiceId ?? known?.late.get(note.id), [known]);
  const wanted = useMemo(() => (enabled ? drawn.flatMap((note) => (goneOut(note) ? invoiceIdOf(note) ?? [] : [])) : []), [enabled, drawn, invoiceIdOf]);
  const invoices = useDrawnLabels({ company, version, ids: wanted, read: readInvoices });

  return useCallback((note: DeliveryNoteRow) => {
    if (!enabled || !goneOut(note)) return null;
    const invoiceId = invoiceIdOf(note);
    if (!known) return invoiceId ? CHECKING : null;
    const reason = known.uninvoiced.get(note.id);
    if (reason) return reason;
    if (!invoiceId) return known.uninvoicedFailed || known.lateFailed.has(note.id) ? NOT_CHECKED : null;
    const invoice = invoices.of(invoiceId);
    if (invoice.state === "loading") return CHECKING;
    if (invoice.state === "failed") return NOT_CHECKED;
    return invoice.state === "found" ? invoice.value : null;
  }, [enabled, known, invoiceIdOf, invoices]);
}
