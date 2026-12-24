// Delivery-note actions mirror and audit acknowledged writes while preserving database transitions.
"use client";

/** Delivery Notes presentation toggle. Both views use the existing roles, reads, selections and mutation handlers. */
/**
 * BOUNDARY (module 4): the delivery notes list. Inputs: the signed-in person, their company's delivery notes and archive choices. Outputs: the page and the
 * saves a person asks for. Must not change: last visit's rows can be seen, not used, until they are read again; a bulk action touches only rows
 * that are ticked and still in the filtered list (lib/invoices/use-module4-ticks); an e-mail goes only from the Send button of the box a person opened.
 */

import { ActivityPanel } from "@/components/activity-panel";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { financeCreateErrorMessage } from "@/lib/finance-create-error";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";

import { FilterBar } from "@/components/filter-bar";
import { ArchiveButton, PhaseFilter } from "@/components/phase-filter";
import { phaseOf, type PhaseFilterValue, useArchive } from "@/lib/archive";
import { ColumnToggle } from "@/components/column-toggle";
import { DateWithMonth } from "@/components/date-with-month";
import { ListLookupBar } from "@/components/list-lookup";
import { ListToolbar, SUMMARY_PRINT_TITLE } from "@/components/list-toolbar";
import { ViewSwitcher } from "@/components/view-switcher";
import { useViewMode } from "@/lib/view-mode";
import { DeliveryNotesRedesign } from "@/components/delivery-notes/delivery-notes-redesign";
import { Module4ArchiveSelected } from "@/components/invoices/module4-archive-selected";
import { UpdatingArea } from "@/components/invoices/updating-area";
import { useModule4Ticks } from "@/lib/invoices/use-module4-ticks";
import { useModule4List } from "@/lib/invoices/use-module4-list";
import { RoleGate } from "@/components/role-gate";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/status-badge";
import { deliveryNoteStatusKey } from "@/lib/status-colours";
import { Button } from "@/components/ui/button";
import { SelectBox } from "@/components/ui/select-box";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { CertPack } from "@/components/cert-pack";
import { DocumentAttachments } from "@/components/document-attachments";
import { DeliveryNoteInvoiceLink } from "@/components/delivery-note-invoice-link";
import { DespatchFromOrder } from "@/components/despatch-from-order";
import { CustomerSelect } from "@/components/customer-select";
import { thrownAwayEntry } from "@/lib/approval-queue";
import { auditEvent } from "@/lib/audit";
import { renderTemplate } from "@/lib/email/templates/defaults";
import { loadTemplateOverride } from "@/lib/email/templates/store";
import { type CompanyProfile, requireCompanyProfile, useCompanyProfile } from "@/lib/company";
import { linkedToAnother, noteAfterEdit } from "@/lib/customer-link";
import { resolveCustomer, resolveCustomerAddress } from "@/lib/customers";
import { NOT_GONE_OUT, NoDeliveryNotesUpdated, updateDeliveryNotes } from "@/lib/delivery-note-update";
import { canDeleteDeliveryNote, deleteDeliveryNote, noteToDelete } from "@/lib/delivery-notes/delete-delivery-note";
import { type DeliveryNoteRow, deliveryNoteEmailVars, toDeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import { linkedRecordId } from "@/lib/record-link";
import { deliveryNoteSignOffLines } from "@/lib/delivery-note-print";
import { deliveryNoteCustomerSignOff } from "@/lib/customer-signoff-print";
import { DEMO_MODE } from "@/lib/demo";
import { ListFilterNotice, useListFilter } from "@/components/list-filter-notice";
import { deliveryNoteMatchesFilter } from "@/lib/list-filter";
import { AWAITING_SIGNATURE_LABEL, AWAITING_SIGNATURE_STATUSES, countAwaitingSignature } from "@/lib/list-card-counts";
import { calendarDate, fmtDate, fmtDateTime, nowIso, toDateInput } from "@/lib/dates";
import { type LookupOf, NO_LOOKUP, inLookup, lookupWords, newestFirst } from "@/lib/list-lookup";
import { downloadPdf, pdfBlob } from "@/lib/download-pdf";
import { type SendEmailRequest, SendEmailDialog } from "@/components/email/send-email-button";
import { draftedInvoiceId, invoiceHref } from "@/lib/invoice-link";
import { esc } from "@/lib/html";
import { handMadeDeliveryNoteHeader } from "@/lib/hand-made-delivery-note";
import { openPrintPack } from "@/lib/print-pack";
import { useColumnVisibility } from "@/lib/org-settings";
import { confirmPageCompany } from "@/lib/page-company";
import { supabase } from "@/lib/supabase";
import { JobPicker } from "@/components/job-picker";
import { type PickerJob, jobSurvivesCustomerChange } from "@/lib/job-picker";
import { useUser } from "@/lib/use-user";
import { useSaving } from "@/lib/use-saving";
import { ValidationError, deliveryNoteEditSchema, deliveryNoteSaveSchema, parseOrThrow, signatureSchema, userMessage } from "@/lib/validation/schemas";
import { fetchAll, truncationNotice } from "@/lib/fetch-all";
import { type NoteSource, defaultNoteSource } from "@/lib/delivery-note-source";
import { REASON_LABEL, isMissingFunction, toUninvoiced } from "@/lib/uninvoiced";
import { customerPoText } from "@/lib/customer-po";
import { DeliveryCertPackActions } from "@/components/delivery-notes/delivery-cert-pack-actions";
import { type DeliveryNoteQuestion, DeliveryNoteQuestionDialog } from "@/components/delivery-notes/delivery-note-question";
import { deliveryNoteSendRequest } from "@/components/delivery-notes/delivery-note-send";
import { SelectedDeliveryNoteActions } from "@/components/delivery-notes/selected-delivery-note-actions";
import { emailProviderConnected } from "@/lib/email/provider-connected";

const DN_FILTER_LABELS: Record<string, string> = { "awaiting-old": "Delivery notes awaiting for over a day", "not-invoiced": "Delivery notes despatched with no invoice" };

/** "2026-10-08" -> an ISO timestamp at local noon, so it shows as the same day in UK time. */
const dateToIso = (day: string) => new Date(`${day}T12:00:00`).toISOString();

/** Demo mode only. JNR's real records are imported lazily so they never ship in the production bundle. */
async function loadDemoNotes(): Promise<DeliveryNoteRow[]> {
  const m = await import("@/lib/jnr-test-data");
  return m.JNR_TEST_DELIVERY_NOTES.map((note): DeliveryNoteRow => ({ id: note.ref, demo: true, ref: note.ref, customer: note.customer, email: note.email, job: note.jobNo, date: note.shipDate, status: note.status, signed_by_name: "", signed_at: "", signature_notes: "", emailed_at: "", invoiceRef: note.invoiceRef, taxDate: note.taxDate, shipDate: note.shipDate, shipVia: note.shipVia, items: note.items }));
}

/** "Flange x 10", "Flange | 10" or just "Flange" (quantity 1). */
function parseItemLine(line: string) {
  const match = /^(.*\S)\s+[x×]\s*(\d+(?:\.\d+)?)$/i.exec(line) ?? /^(.*\S)\s*\|\s*(\d+(?:\.\d+)?)$/.exec(line);
  return { description: (match?.[1] ?? line).trim(), quantity: match ? Number(match[2]) : 1 };
}

const NO_NOTES: DeliveryNoteRow[] = [];

/** Reads every delivery note. Throws when they couldn't be read. */
async function readDeliveryNotes(): Promise<DeliveryNoteRow[]> {
  if (!supabase) throw new Error("Supabase is not configured.");
  // Every row, page by page (lib/fetch-all): the API returns at most 1,000 per request.
  const { rows: data, truncated } = await fetchAll((from, to) => supabase!.from("delivery_notes").select("*").order("delivery_date", { ascending: false }).order("id").range(from, to));
  if (truncated) toast.warning(truncationNotice(data.length));
  // Trust the database, including an empty result.
  return (data ?? []).map(toDeliveryNoteRow);
}

/** What the Customer and date boxes look at (components/list-lookup). */
const lookupOf: LookupOf<DeliveryNoteRow> = { name: (note) => note.customer, date: (note) => calendarDate(note.date) };
/** What the archive's age rule looks at: finished or not, and since when. */
const finality = (note: DeliveryNoteRow) => ({ final: ["delivered", "signed"].includes(note.status), finalDate: note.signed_at || note.date });
const tickKeyOf = (note: DeliveryNoteRow) => note.id;
/** A sample row is in no database, so it can't be archived. */
const describeForArchive = (note: DeliveryNoteRow) => ({ id: note.demo ? undefined : note.id, tickKey: note.id, label: note.ref, ...finality(note) });

export default function DeliveryNotesPage() {
  const { isVisible } = useColumnVisibility("delivery-notes");
  // Cards / List / Table, remembered per person (lib/view-mode; styles in app/globals.css [data-view]). Table is the page as it was.
  const [view, setView] = useViewMode("delivery-notes", "table");
  const { profile: company } = useCompanyProfile();
  const { activeRole, hiddenSections, profile } = useUser();
  const orgId = profile?.organization_id ?? null;
  // E-mail history belongs to admin and office; workshop staff keep despatch and signature work.
  const canEmail = activeRole === "admin" || activeRole === "office";
  // Putting a note on a draft invoice (067): admin and office with Invoicing shown, as link_delivery_note_to_invoice requires.
  const canLinkInvoice = canEmail && !hiddenSections.includes("invoices");
  const { saving, run } = useSaving();
  const router = useRouter();
  // `updating`: last visit's notes are on screen while they are read again. They can be looked at, not used (UpdatingArea).
  // `setNotes` shows a saved change; `listsChanged` is for one whose result isn't known.
  const { value: notes, loading, updating, loadError, reload: loadNotes, patch: setNotes, changed: listsChanged } = useModule4List<DeliveryNoteRow[]>({
    orgId, scope: "delivery_notes", empty: NO_NOTES, read: readDeliveryNotes, failedText: "Couldn't load delivery notes.",
    whenFailed: () => (DEMO_MODE ? loadDemoNotes() : NO_NOTES),
  });
  const [filters, setFilters] = useState(new Set(["all"]));
  const [viewing, setViewing] = useState<DeliveryNoteRow | null>(null);
  const [editing, setEditing] = useState<DeliveryNoteRow | null>(null);
  const [editDraft, setEditDraft] = useState({ customer: "", job: "", date: "", shipDate: "", taxDate: "", shipVia: "" });
  const [emailing, setEmailing] = useState<DeliveryNoteRow | null>(null);
  const [emailRequest, setEmailRequest] = useState<SendEmailRequest | null>(null);
  const [signingIds, setSigningIds] = useState<string[]>([]);
  const [question, setQuestion] = useState<DeliveryNoteQuestion | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  // Where a new note comes from (migration 034): a sales order, a job, or by hand with no order behind it.
  // The form opens on "From a job" for the workshop, and for admin and office once a job made from an order exists (the same jobs the form lists);
  // a choice made on the form is kept until the page is left.
  const [jobsExist, setJobsExist] = useState(false);
  const [chosenSource, setNoteSource] = useState<NoteSource | null>(null);
  const noteSource = chosenSource ?? defaultNoteSource(activeRole, jobsExist);
  // "Without an order": the job is picked from this company's jobs (never typed), and picking one fills the customer from it.
  const [manualJob, setManualJob] = useState<PickerJob | null>(null);
  const [manualCustomer, setManualCustomer] = useState("");
  /** Picking a job fills the customer from it (cleared when the job has none); picking none changes nothing. */
  function pickManualJob(job: PickerJob | null) {
    setManualJob(job);
    if (job) setManualCustomer(job.customer);
  }
  /** Changing the customer to another one drops the picked job. */
  function changeManualCustomer(name: string) {
    setManualCustomer(name);
    if (manualJob && !jobSurvivesCustomerChange(manualJob, name)) setManualJob(null);
  }
  useEffect(() => {
    if (!supabase || !canEmail) return;
    let active = true;
    void supabase.from("jobs").select("id", { count: "exact", head: true }).not("converted_from_sales_order_id", "is", null)
      .then(({ count }) => { if (active) setJobsExist((count ?? 0) > 0); });
    return () => { active = false; };
  }, [canEmail]);
  // Open / Done / Archived (lib/archive, migration 028): finished records move out of the way; nothing is deleted.
  const archive = useArchive("delivery_notes");
  const [phase, setPhase] = useState<PhaseFilterValue>("open");
  // /delivery-notes?filter=awaiting-old|not-invoiced (the dashboard's "View all"): only those notes, whatever Show says.
  const [listFilter, clearListFilter] = useListFilter("delivery-notes");
  const phaseFor = useCallback((note: (typeof notes)[number]) => phaseOf(finality(note), note.id ? archive.manual.get(String(note.id)) : undefined, archive.months), [archive.manual, archive.months]);
  /** The customer and delivery dates picked: narrow the list, the Show counts and "Select all". A change unticks everything, so nothing hidden is acted on. */
  const [lookup, setLookup] = useState(NO_LOOKUP);
  const lookedUp = useMemo(() => inLookup(notes, lookup, lookupOf), [notes, lookup]);
  const phaseCounts = useMemo(() => ({ open: lookedUp.filter((x) => phaseFor(x) === "open").length, done: lookedUp.filter((x) => phaseFor(x) === "done").length, archived: lookedUp.filter((x) => phaseFor(x) === "archived").length }), [lookedUp, phaseFor]);
  const matching = useMemo(() => notes.filter((note) => (listFilter ? deliveryNoteMatchesFilter(listFilter, note, toDateInput(new Date())) : (phase === "all" || phaseFor(note) === phase) && (filters.has("all") || filters.has(note.status)))), [filters, listFilter, notes, phase, phaseFor]);
  const visible = useMemo(() => newestFirst(inLookup(matching, lookup, lookupOf), lookupOf), [matching, lookup]);
  // Only ticked rows still in the filtered list are emailed, downloaded, signed or archived; "Print Selected" keeps every tick. Every filtered row is drawn.
  const ticks = useModule4Ticks(visible, visible, tickKeyOf, "Print Selected");
  const { selected: selectedIds, setSelected: setSelectedIds } = ticks;
  const tickedNotes = visible.filter((note) => ticks.isTicked(note.id));
  // A link from the quick search names a note as /delivery-notes?note=<id>: once the list has been read on this visit, open that note's detail (once).
  const linkedNoteDone = useRef(false);
  useEffect(() => {
    if (linkedNoteDone.current || loading || updating || (loadError && !DEMO_MODE)) return;
    linkedNoteDone.current = true;
    const id = linkedRecordId(window.location.search, "note");
    if (!id) return;
    window.history.replaceState(null, "", window.location.pathname);
    const found = notes.find((note) => note.id === id);
    if (found) setViewing(found);
    else toast.info("That delivery note isn't in your list any more.");
  }, [loading, updating, loadError, notes]);
  const signingNotes = notes.filter((note) => signingIds.includes(note.id));

  // Stat cards come from the loaded notes.
  const stats = useMemo(() => {
    const today = toDateInput(new Date());
    const weekAgo = toDateInput(new Date(Date.now() - 7 * 86400000));
    const month = today.slice(0, 7);
    const sentOut = (status: string) => status === "despatched" || status === "delivered" || status === "signed";
    return {
      week: notes.filter((note) => sentOut(note.status) && toDateInput(note.date) >= weekAgo && toDateInput(note.date) <= today).length,
      signedMonth: notes.filter((note) => note.status === "signed" && toDateInput(note.signed_at || note.date).slice(0, 7) === month).length,
      awaitingSignature: countAwaitingSignature(notes),
    };
  }, [notes]);

  /**
   * What happened to the invoice of each sent-out note (admin and office, who see invoices): "Draft invoice created", "Invoiced INV-x",
   * or why it isn't invoiced, from uninvoiced_delivery_notes() (migration 059). Read again whenever a note's status changes.
   */
  const [invoiceState, setInvoiceState] = useState<Map<string, { label: string; detail?: string; attention: boolean; invoiceId?: string }>>(new Map());
  const sentKey = useMemo(() => notes.filter((note) => !note.demo && ["despatched", "delivered", "signed"].includes(note.status)).map((note) => note.id).join(","), [notes]);
  useEffect(() => {
    if (!canEmail || !supabase || !sentKey) return;
    let active = true;
    void (async () => {
      const ids = sentKey.split(",");
      const states = new Map<string, { label: string; detail?: string; attention: boolean; invoiceId?: string }>();
      const idChunks: string[][] = [];
      for (let i = 0; i < ids.length; i += 100) idChunks.push(ids.slice(i, i + 100));
      // Fetch note->invoice links and uninvoiced_delivery_notes RPC in parallel instead of serially.
      const [noteChunks, uninvoicedRes] = await Promise.all([
        Promise.all(idChunks.map((chunk) => supabase!.from("delivery_notes").select("id, invoice_id").in("id", chunk))),
        supabase!.rpc("uninvoiced_delivery_notes"),
      ]);
      const links = new Map<string, string>();
      for (const { data } of noteChunks) {
        for (const row of data ?? []) if (row.invoice_id) links.set(String(row.id), String(row.invoice_id));
      }
      const invoiceIds = [...new Set(links.values())];
      const invChunks: string[][] = [];
      for (let i = 0; i < invoiceIds.length; i += 100) invChunks.push(invoiceIds.slice(i, i + 100));
      const invResults = await Promise.all(
        invChunks.map((chunk) => supabase!.from("invoices").select("id, status, invoice_ref").in("id", chunk)),
      );
      const invoices = new Map<string, { status: string; ref: string | null }>();
      for (const { data } of invResults) {
        for (const row of data ?? []) invoices.set(String(row.id), { status: String(row.status ?? "draft"), ref: row.invoice_ref ? String(row.invoice_ref) : null });
      }
      for (const [noteId, invoiceId] of links) {
        const invoice = invoices.get(invoiceId);
        if (!invoice || ["void", "voided", "cancelled", "canceled"].includes(invoice.status.toLowerCase())) continue;
        states.set(noteId, invoice.status === "draft" ? { label: "Draft invoice created", detail: "Waiting for a person to issue it (Invoicing).", attention: false, invoiceId } : { label: `Invoiced ${invoice.ref ?? ""}`.trim(), attention: false, invoiceId });
      }
      if (uninvoicedRes.error && !isMissingFunction(uninvoicedRes.error)) console.error(uninvoicedRes.error);
      for (const row of ((uninvoicedRes.data ?? []) as Record<string, unknown>[]).map(toUninvoiced)) states.set(row.id, { label: REASON_LABEL[row.reason], detail: row.detail, attention: row.reason !== "internal-job" });
      if (active) setInvoiceState(states);
    })();
    return () => { active = false; };
  }, [canEmail, sentKey]);

  /** Mirrors acknowledged writes and local demo updates. `onlyFrom`: the statuses a note must still have to be changed. */
  async function persistNotes(targets: DeliveryNoteRow[], columns: Record<string, unknown>, patch: Partial<DeliveryNoteRow>, onlyFrom?: readonly string[]) {
    const real = targets.filter((note) => !note.demo);
    let updatedIds: string[] = [];
    if (real.length) {
      if (!supabase) throw new Error("Supabase is not configured.");
      try {
        updatedIds = await updateDeliveryNotes(supabase, real.map((note) => note.id), columns, onlyFrom);
      } finally {
        listsChanged(); // also when it failed: part of it, or a lost answer, may have been saved
      }
    } else if (targets.length && !DEMO_MODE) {
      throw new Error("Supabase is not configured.");
    }
    const confirmed = new Set([...updatedIds, ...targets.filter((note) => note.demo).map((note) => note.id)]);
    setNotes((current) => current.map((note) => confirmed.has(note.id) ? { ...note, ...patch } : note));
    return { confirmed, updatedIds };
  }

  async function markSentOut(note: DeliveryNoteRow) {
    await run(async () => {
      try {
        await persistNotes([note], { status: "despatched" }, { status: "despatched" }, NOT_GONE_OUT);
        void auditEvent({ action: "DESPATCH", entityTable: "delivery_notes", entityId: note.id, newData: { status: "despatched" } });
        // When sending it out made a draft invoice (migration 059; the trigger runs in the same update), offer to open it. Reading it back
        // is best effort and admin/office only (their policy): any failure just leaves the plain message.
        let draftId: string | null = null;
        if (canEmail && supabase && !note.demo) {
          try {
            const { data } = await supabase.from("invoice_queue_events").select("outcome, invoice_id").eq("delivery_note_id", note.id).eq("outcome", "drafted")
              .not("invoice_id", "is", null).order("created_at", { ascending: false }).limit(1);
            draftId = draftedInvoiceId(data);
          } catch {
            draftId = null;
          }
        }
        toast.success(`${note.ref} marked as despatched`, draftId ? { duration: 12_000, action: { label: "Open draft invoice", onClick: () => router.push(invoiceHref(draftId!)) } } : undefined);
      } catch (err) {
        const outOfDate = err instanceof NoDeliveryNotesUpdated;
        toast.error(outOfDate ? `${note.ref} wasn't changed. Someone may have already marked it. Refresh and check.` : userMessage(err, "Could not mark delivery note as despatched"));
        if (outOfDate) void loadNotes();
      } finally {
        setQuestion(null);
      }
    });
  }

  /** Asks about the note as it is now, not as the detail box shows it: it may have been emailed since. */
  async function askToDelete(note: DeliveryNoteRow) {
    await run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        setQuestion({ about: "delete", note: await noteToDelete(supabase, note) });
      } catch (err) {
        toast.error(userMessage(err, `Couldn't check ${note.ref}, so nothing was deleted. Try again.`));
        void loadNotes();
      }
    });
  }

  /** Asked for and confirmed on the note's detail. Whatever went wrong, the list is read again: the note may have changed, or be gone. */
  async function deleteNote(note: DeliveryNoteRow) {
    await run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const { filesLeft, draftsLeft, draftsGone } = await deleteDeliveryNote(supabase, note);
        setNotes((current) => current.filter((row) => row.id !== note.id));
        ticks.untick([note.id]);
        void auditEvent({ action: "DELETE", entityTable: "delivery_notes", entityId: note.ref });
        for (const draft of draftsGone) void auditEvent(thrownAwayEntry(draft));
        const deleted = `${note.ref} deleted.${note.salesOrderId ? " Its quantities are back on the order." : ""}`;
        const left = `${filesLeft ? " Some of its attached files couldn't be removed from storage." : ""}${draftsLeft ? " A draft email about it couldn't be removed. Don't send it." : ""}`;
        if (left) toast.warning(`${deleted}${left}`);
        else toast.success(deleted);
      } catch (err) {
        toast.error(userMessage(err, `Couldn't delete ${note.ref}. Refresh and check.`));
        void loadNotes();
      } finally {
        setQuestion(null);
        setViewing(null);
      }
    });
  }

  function printSelected() {
    if (!ticks.ticked.length) {
      toast.error("Select at least one delivery note to print.");
      return;
    }
    if (!company) {
      toast.error("Company details aren't set up. An admin can add them in Settings.");
      return;
    }
    const selected = notes.filter((note) => ticks.ticked.includes(note.id));
    const opened = openPrintPack(`${company.name} Delivery Note Pack`, selected.map((note) => `<section><h2>${esc(note.ref)}</h2><table><tr><th>Customer</th><td>${esc(note.customer)}</td></tr><tr><th>Job</th><td>${esc(note.job || "No linked job")}</td></tr><tr><th>Delivery Date</th><td>${esc(fmtDate(note.date))}</td></tr><tr><th>Status</th><td>${esc(note.status)}</td></tr></table>${deliveryNoteSignOffLines({ status: note.status, signedByName: note.signed_by_name, signedAt: note.signed_at }, fmtDate).map((line) => `<p>${esc(line)}</p>`).join("")}</section>`), "delivery_notes");
    if (!opened) {
      toast.error("Allow pop-ups to print.");
      return;
    }
    toast.success(`Preparing ${selected.length} delivery note print pack`);
  }

  async function markSigned(selectedTargets: DeliveryNoteRow[], form: FormData) {
    // A signed note keeps its signature (migration 034): leave those out of a bulk signing.
    const targets = selectedTargets.filter((note) => note.status !== "signed");
    await run(async () => {
      try {
        if (!targets.length) throw new ValidationError(selectedTargets.length ? "Those delivery notes are already signed." : "Select at least one delivery note first.");
        const input = parseOrThrow(signatureSchema, {
          signedByName: String(form.get("signed_by_name") || ""),
          signedAt: String(form.get("signed_at") || ""),
          signatureNotes: String(form.get("signature_notes") || ""),
        });
        const signedAt = dateToIso(input.signedAt);
        const { confirmed, updatedIds } = await persistNotes(
          targets,
          { status: "signed", signed_by_name: input.signedByName, signed_at: signedAt, signature_notes: input.signatureNotes || null },
          { status: "signed", signed_by_name: input.signedByName, signed_at: signedAt, signature_notes: input.signatureNotes },
        );
        if (updatedIds.length) {
          void auditEvent({ action: "MARK_SIGNED", entityTable: "delivery_notes", metadata: { ids: updatedIds, signed_by: input.signedByName } });
        }
        if (confirmed.size < targets.length) {
          setSelectedIds((current) => current.filter((id) => !confirmed.has(id)));
          setSigningIds([]);
          toast.warning(`${confirmed.size} of ${targets.length} delivery notes were signed. Refresh the list and check the remaining notes.`);
          return;
        }
        setSelectedIds([]);
        setViewing(null);
        setSigningIds([]);
        setFilters(new Set(["signed"]));
        setPhase("done"); // it moved to Done: show it there
        toast.success(`${confirmed.size} delivery note(s) moved to Signed`);
      } catch (err) {
        toast.error(userMessage(err, "Could not mark delivery note as signed"));
      }
    });
  }

  function markSelectedSigned() {
    if (!selectedIds.length) {
      toast.error("Select at least one delivery note first.");
      return;
    }
    setSigningIds(selectedIds);
  }

  function startEdit(note: DeliveryNoteRow) {
    setEditDraft({ customer: note.customer, job: note.job, date: toDateInput(note.date), shipDate: toDateInput(note.shipDate), taxDate: toDateInput(note.taxDate), shipVia: note.shipVia || "" });
    setEditing(note);
  }

  async function saveEdit() {
    const note = editing;
    if (!note) return;
    await run(async () => {
      try {
        const input = parseOrThrow(deliveryNoteEditSchema, editDraft);
        const shipDate = input.shipDate || input.date;
        const link = await noteAfterEdit(input.customer, note);
        await persistNotes(
          [note],
          { customer: input.customer, ...link.columns, job_ref: input.job || null, delivery_date: input.date, ship_date: shipDate, tax_date: input.taxDate || null, ship_via: input.shipVia || null },
          { customer: input.customer, ...link.patch, job: input.job, date: input.date, shipDate, taxDate: input.taxDate, shipVia: input.shipVia },
        );
        void auditEvent({ action: "UPDATE", entityTable: "delivery_notes", entityId: note.id, newData: { ...input, ...link.columns } });
        setEditing(null);
        toast.success(`${note.ref} updated`);
      } catch (err) {
        toast.error(userMessage(err, "Could not update delivery note"));
      }
    });
  }

  /**
   * Refuses a note that is made out to another customer than it is linked to, saying so. One with its own address (`own`) may go to that address, unless
   * it is the linked customer's too: the server accepts no other for it.
   */
  async function refusedForCustomer(note: DeliveryNoteRow, own: string): Promise<boolean> {
    try {
      const wrongCustomer = await linkedToAnother(note, own);
      if (wrongCustomer) toast.error(wrongCustomer);
      return Boolean(wrongCustomer);
    } catch (err) {
      toast.error(userMessage(err, "Couldn't open the e-mail. Try again."));
      return true;
    }
  }

  async function openEmail(note: DeliveryNoteRow) {
    // Use the email stored on the note, otherwise the customer's email from the customers list.
    const email = note.email || (await resolveCustomer(note.customer))?.email || "";
    // PR 9: a mail provider connected: straight to the in-app send box (PDF and cert pack attached; it goes only on Send). Else the
    // editor with Copy / Open in email app / Mark as Sent, as before.
    // Checked for both: the editor's Open in email app and Copy would go to the wrong customer too.
    if (!note.demo && (await refusedForCustomer(note, note.email))) return;
    if (company && supabase && !note.demo && (await emailProviderConnected())) {
      return void setEmailRequest(await deliveryNoteSendRequest({ note: { ...note, email }, vars: deliveryNoteEmailVars(note, company.name), buildPdf: () => buildDeliveryNotePdf(note), fetchItems: () => fetchNoteItems(note), recheckItems: () => fetchNoteItems(note, true), onSent: () => void stampEmailed(note) }));
    }
    setEmailing({ ...note, email });
  }

  /** History and (only when confirmed sent) the note's e-mailed time, in one transaction (migration 026). */
  async function logEmail(note: DeliveryNoteRow, subject: string, body: string, status: "copied" | "sent_manually") {
    if (!note.email) throw new ValidationError("There's no email address for this customer. Add one on the Customers page first.");
    if (!supabase || note.demo) {
      const sentAt = status === "sent_manually" ? nowIso() : "";
      if (sentAt) setNotes((current) => current.map((row) => row.id === note.id ? { ...row, emailed_at: sentAt } : row));
      return sentAt;
    }
    const { data, error } = await supabase.rpc("log_delivery_note_email", { p_note: note.id, p_to: note.email, p_subject: subject, p_body: body, p_status: status });
    if (error) throw error;
    const sentAt = typeof data === "string" ? data : "";
    if (sentAt) setNotes((current) => current.map((row) => row.id === note.id ? { ...row, emailed_at: sentAt } : row));
    return sentAt;
  }

  async function copyEmail(note: DeliveryNoteRow, subject: string, body: string) {
    await run(async () => {
      try {
        await navigator.clipboard.writeText(body);
        await logEmail(note, subject, body, "copied");
        void auditEvent({ action: "EMAIL_COPIED", entityTable: "email_history", entityId: note.ref, newData: { to: note.email, subject, status: "copied" } });
        toast.success("Email body copied. Mark it as sent once you\u2019ve sent it.");
      } catch (err) {
        toast.error(userMessage(err, "Could not copy the email."));
      }
    });
  }

  async function markEmailSent(note: DeliveryNoteRow, subject: string, body: string) {
    await run(async () => {
      try {
        const sentAt = await logEmail(note, subject, body, "sent_manually");
        void auditEvent({ action: "EMAIL_SENT_MANUALLY", entityTable: "email_history", entityId: note.ref, newData: { to: note.email, subject, status: "sent_manually", sent_at: sentAt } });
        setEmailing(null);
        toast.success(`${note.ref} marked as sent`);
      } catch (err) {
        toast.error(userMessage(err, "Could not mark email as sent"));
      }
    });
  }

  /** `fresh`: read the database, not the page's copy (the send box's check, when Send is clicked). */
  async function fetchNoteItems(note: DeliveryNoteRow, fresh = false) {
    if (!fresh && note.items?.length) return note.items;
    if (!supabase || note.demo) return [];
    const { data, error } = await supabase.from("delivery_note_items").select("description, quantity").eq("delivery_note_id", note.id).order("position");
    if (error) throw error;
    return (data ?? []).map((row) => ({ description: String(row.description || ""), quantity: Number(row.quantity || 0) }));
  }

  async function downloadDeliveryNotePdf(note: DeliveryNoteRow) {
    await downloadPdf(() => buildDeliveryNotePdf(note), `delivery-note-${note.ref}.pdf`, { entityTable: "delivery_notes", entityId: note.ref });
  }

  /** One-click send (E8) from the e-mail editor: the PDF attached; once it has gone, the note's e-mailed time is stamped. */
  async function sendEmailNow(note: DeliveryNoteRow, subject: string, body: string) {
    if (!company) return;
    if (note.demo || !supabase) return void toast.error("Sending isn't available in the demo. Open it in your email client instead.");
    // The editor's note may hold the address found by its name, so its own address is read from the list.
    if (await refusedForCustomer(note, notes.find((row) => row.id === note.id)?.email ?? "")) return;
    setEmailing(null);
    setEmailRequest({
      kind: "delivery_note", recordId: note.id, templateKey: "delivery_note", to: note.email, vars: deliveryNoteEmailVars(note, company.name), initial: { subject, body },
      pdf: { filename: `delivery-note-${note.ref}.pdf`, build: async () => pdfBlob(await buildDeliveryNotePdf(note)) },
      onSent: () => void stampEmailed(note),
    });
  }

  async function stampEmailed(note: DeliveryNoteRow) {
    if (!supabase) return;
    const sentAt = nowIso();
    try {
      await updateDeliveryNotes(supabase, [note.id], { emailed_at: sentAt });
    } catch {
      return void toast.info(`${note.ref} was sent, but its e-mailed time couldn't be recorded. It is in Email history.`);
    }
    setNotes((current) => current.map((row) => row.id === note.id ? { ...row, emailed_at: sentAt } : row));
  }

  /** Notes emailed together: the database confirmed each. Unticked, so they don't go twice by accident. */
  function showEmailed(ids: string[], sentAt: string) {
    setNotes((current) => current.map((row) => ids.includes(row.id) ? { ...row, emailed_at: sentAt } : row));
    ticks.untick(ids);
  }

  /** The delivery note's PDF element (Download and the one-click send attach the same). */
  async function buildDeliveryNotePdf(note: DeliveryNoteRow, known?: CompanyProfile) {
    const profile = known ?? await requireCompanyProfile();
    const items = await fetchNoteItems(note);
    if (!items.length) throw new ValidationError("This delivery note has no items, so there is nothing to print.");
    const billTo = await resolveCustomerAddress(note.customer);
    const shipDate = note.shipDate || note.date;
    // The job's customer sign-off (072), when it has one; none (or 072 not applied) leaves the note as it was.
    const customerSignOff = supabase && !note.demo ? await deliveryNoteCustomerSignOff(supabase, note.id) : undefined;
    // The customer's PO of the note's order (123), printed as "Customer PO" when it has one. A failed read prints none, as before.
    const customerPo = supabase && !note.demo && note.salesOrderId
      ? customerPoText((await supabase.from("sales_orders").select("customer_po").eq("id", note.salesOrderId).maybeSingle()).data?.customer_po as string | null | undefined) ?? undefined
      : undefined;
    // The PDF code is loaded when a PDF is made, not with the page.
    const { DeliveryNotePDF } = await import("@/components/pdf/DeliveryNotePDF");
    return (
      <DeliveryNotePDF
        data={{
          number: note.ref,
          // Design in force when it was issued (module J); a draft prints in the current design.
          issuedAt: note.status.toLowerCase() === "draft" ? undefined : note.date,
          taxDate: fmtDate(note.taxDate || shipDate),
          shipDate: fmtDate(shipDate),
          shipVia: note.shipVia,
          billTo,
          items,
          customerPo,
          customerSignOff,
          // Goods-out wording and the Received by / Signature / Date line are printed on the PDF too; a note recorded as signed names who signed.
          signedByName: note.status.toLowerCase() === "signed" ? note.signed_by_name : null,
          signedDate: note.signed_at ? fmtDate(note.signed_at) : null,
          company: profile,
        }}
      />
    );
  }

  /** A note made by hand: the next DLN number from the company's counter (an invoice number is a reference only, not the note's number). */
  async function createNote(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    await run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const input = parseOrThrow(deliveryNoteSaveSchema, {
          customer: String(form.get("customer") || ""),
          invoiceRef: String(form.get("invoice_ref") || "").trim().toUpperCase().replace(/^INV\s*(\d)/, "INV-$1"),
          job: String(form.get("job") || ""),
          shipDate: String(form.get("ship_date") || ""),
          taxDate: String(form.get("tax_date") || ""),
          notes: String(form.get("notes") || ""),
          items: String(form.get("items") || "").split("\n").map((line) => line.trim()).filter(Boolean).map(parseItemLine),
        });
        // create_with_lines files it in the session's company: refused if another tab switched it since this page opened (S5).
        await confirmPageCompany(supabase);
        if (input.invoiceRef && !/^INV-\d+$/.test(input.invoiceRef)) throw new ValidationError("Enter an invoice number like INV-0456, or leave it empty.");
        // The number is the next in the delivery note series, given by the database in the same save (release 147); an invoice number
        // named here is kept as a reference only.
        const { data: madeId, error } = await supabase.rpc("create_with_lines", {
          p_parent: "delivery_notes",
          p_header: handMadeDeliveryNoteHeader(input),
          p_child: "delivery_note_items",
          p_fk: "delivery_note_id",
          p_lines: input.items.map((item, position) => ({ position, description: item.description, quantity: item.quantity })),
        });
        if (error) throw error;
        const { data: made, error: readError } = await supabase.from("delivery_notes").select("dn_number").eq("id", String(madeId)).single();
        if (readError || !made?.dn_number) {
          void auditEvent({ action: "CREATE", entityTable: "delivery_notes", entityId: String(madeId) });
          toast.warning("Delivery note was saved, but its number could not be loaded. Refresh the list to view it.");
        } else {
          const ref = String(made.dn_number);
          void auditEvent({ action: "CREATE", entityTable: "delivery_notes", entityId: ref });
          toast.success(`Delivery note ${ref} created`);
        }
        // Reset and close only after a successful save.
        formEl.reset();
        setManualJob(null);
        setManualCustomer("");
        setNewOpen(false);
        void loadNotes();
      } catch (err) {
        listsChanged(); // a lost answer may have been saved
        toast.error(financeCreateErrorMessage(err, "delivery note"));
      }
    });
  }

  const today = toDateInput(new Date());

  const headerActions = (
      <Dialog open={newOpen} onOpenChange={setNewOpen}>
            <DialogTrigger asChild><Button className="min-h-11 bg-brand text-brand-ink hover:bg-brand-hover"><Plus className="size-4" /> New delivery note</Button></DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>New Delivery Note</DialogTitle><DialogDescription>Make it from a sales order or a job, with the quantity despatched on each line, or by hand. No invoice is needed first.</DialogDescription></DialogHeader>
              <div role="group" aria-label="Where the delivery note comes from" className="flex flex-wrap gap-2">
                {([["order", "From a sales order"], ["job", "From a job"], ["manual", "Without an order"]] as const)
                  .filter(([value]) => value !== "order" || activeRole !== "workshop")
                  .map(([value, text]) => (
                    <Button key={value} type="button" size="sm" variant={noteSource === value ? "default" : "outline"} aria-pressed={noteSource === value} onClick={() => setNoteSource(value)}>{text}</Button>
                  ))}
              </div>
              {noteSource === "manual" ? (
              <form onSubmit={createNote} className="grid gap-3">
                <Input name="invoice_ref" maxLength={20} placeholder="Invoice number, if there is one (for example INV-0456)" />
                <JobPicker name="job" selected={manualJob} active={newOpen && noteSource === "manual"} includeInternal valueIs="job_no" emptyLabel="No job (optional)" onPick={pickManualJob} />
                <CustomerSelect name="customer" required value={manualCustomer} onValueChange={changeManualCustomer} />
                <div className="grid gap-3 md:grid-cols-2"><label className="grid gap-1 text-sm text-slate-600">Ship date<Input name="ship_date" type="date" required defaultValue={today} /></label><label className="grid gap-1 text-sm text-slate-600">Tax date<Input name="tax_date" type="date" required defaultValue={today} /></label></div>
                <Textarea name="items" placeholder={"Items, one per line: description x quantity\nSpacer, 25 mm x 10"} required />
                <Textarea name="notes" maxLength={2000} placeholder="Notes" />
                <Button type="submit" disabled={saving} className="bg-brand text-brand-ink">{saving ? "Saving…" : "Save Delivery Note"}</Button>
              </form>
              ) : (
                <DespatchFromOrder source={noteSource} onCreated={() => { setNewOpen(false); void loadNotes(); }} />
              )}
            </DialogContent>
          </Dialog>
  );
  const selection = (
      <ListToolbar
        {...ticks.toolbar}
        actions={<>
          <Button onClick={printSelected} disabled={!ticks.ticked.length} title={ticks.ticked.length ? SUMMARY_PRINT_TITLE : "Select at least one delivery note"} className="bg-brand text-brand-ink">Print Selected</Button>
          <Button variant="outline" disabled={saving || !selectedIds.length} title={selectedIds.length ? undefined : "Select at least one delivery note"} onClick={markSelectedSigned}>Mark Selected Signed</Button>
          <SelectedDeliveryNoteActions ticked={tickedNotes} canEmail={canEmail} disabled={saving || loading || updating} run={run} sendOne={openEmail} buildPdf={buildDeliveryNotePdf} fetchItems={(note) => fetchNoteItems(note, true)} onSent={showEmailed} onTrouble={() => void loadNotes()} />
          <Module4ArchiveSelected rows={tickedNotes} describe={describeForArchive} archive={archive} noun={{ one: "delivery note", many: "delivery notes" }} disabled={saving || loading || updating} onConfirmed={ticks.untick} />
        </>}
      />
  );
  const filtersAndToolbar = (
      <>
        {listFilter ? <ListFilterNotice label={DN_FILTER_LABELS[listFilter] ?? listFilter} onClear={clearListFilter} /> : null}
      <div className="flex flex-wrap items-start justify-between gap-2"><PhaseFilter value={phase} onChange={setPhase} counts={phaseCounts} />
        <FilterBar activeValues={[...filters]} options={[{ label: "All", value: "all" }, { label: "Awaiting", value: "awaiting" }, { label: "Despatched", value: "despatched" }, { label: "Delivered", value: "delivered" }, { label: "Signed", value: "signed" }]} onChange={setFilters} /><ColumnToggle tableKey="delivery-notes" /><ViewSwitcher value={view} onChange={setView} /></div>
        <ListLookupBar who="Customer" dateLabel="Delivery date" all={notes} matching={matching} of={lookupOf} value={lookup} onChange={(picked) => { setLookup(picked); ticks.toolbar.onClear(); }} />
      </>
  );
  const recordTable = (
      <Card><CardContent className="p-0"><Table data-view={view}>
            <TableHeader className="hidden md:table-header-group"><TableRow>
              <TableHead><SelectBox aria-label={`Select all ${visible.length} filtered delivery notes`} checked={ticks.drawnTicked} onChange={ticks.onHeader} /></TableHead>
              {isVisible("ref") ? <TableHead>DN Ref</TableHead> : null}{isVisible("customer") ? <TableHead>Customer</TableHead> : null}{isVisible("job") ? <TableHead>Job Ref</TableHead> : null}{isVisible("date") ? <TableHead>Delivery Date</TableHead> : null}{isVisible("status") ? <TableHead>Status</TableHead> : null}{isVisible("email") ? <TableHead>Email</TableHead> : null}<TableHead>Actions</TableHead>
            </TableRow></TableHeader>
            <TableBody>{visible.map((note) => (
              <TableRow key={note.id} className={note.status === "signed" ? "block bg-green-50 md:table-row" : "block md:table-row"}>
                <TableCell className="block md:table-cell"><SelectBox aria-label={`Select ${note.ref}`} checked={ticks.isTicked(note.id)} onChange={(event) => ticks.onTick(note.id, event)} /></TableCell>
                {isVisible("ref") ? <TableCell data-label="DN Ref" className="block font-mono font-semibold md:table-cell">{note.ref}</TableCell> : null}
                {isVisible("customer") ? <TableCell data-label="Customer" className="block md:table-cell">{note.customer || "Customer not linked"}</TableCell> : null}
                {isVisible("job") ? <TableCell data-label="Job Ref" className="block md:table-cell">{note.job || "No linked job"}</TableCell> : null}
                {isVisible("date") ? <TableCell data-label="Delivery Date" className="block md:table-cell"><DateWithMonth date={note.date} /></TableCell> : null}
                {isVisible("status") ? <TableCell data-label="Status" className="block md:table-cell"><StatusBadge status={deliveryNoteStatusKey(note.status)} label={note.status} className="capitalize" />{note.signed_at ? <p className="mt-1 text-xs text-slate-500">Signed {fmtDate(note.signed_at)}</p> : null}{invoiceState.get(note.id) ? <p className={`mt-1 text-xs ${invoiceState.get(note.id)!.attention ? "font-medium text-amber-800" : "text-slate-600"}`} data-testid="note-invoice-state" title={invoiceState.get(note.id)!.detail}>{invoiceState.get(note.id)!.invoiceId ? <Link href={invoiceHref(invoiceState.get(note.id)!.invoiceId!)} className="underline">{invoiceState.get(note.id)!.label}</Link> : invoiceState.get(note.id)!.label}</p> : null}</TableCell> : null}
                {isVisible("email") ? <TableCell data-label="Email" className="block md:table-cell">{note.emailed_at ? <Badge variant="outline">Emailed {fmtDateTime(note.emailed_at)}</Badge> : <span className="text-sm text-slate-500">Not emailed</span>}</TableCell> : null}
                <TableCell data-actions className="block md:table-cell"><div className="flex flex-wrap items-center gap-2">
                  <div className="flex shrink-0 items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => setViewing(note)}>View</Button>
                    {archive.canManage ? <ArchiveButton id={note.id ? String(note.id) : undefined} phase={phaseFor(note)} manual={note.id ? archive.manual.get(String(note.id)) : undefined} onSet={archive.setState} /> : null}
                  </div>
                  <Button variant="outline" size="sm" disabled={["despatched", "delivered", "signed"].includes(note.status)} title={["despatched", "delivered", "signed"].includes(note.status) ? "A delivery note that has been despatched can't be edited" : undefined} onClick={() => startEdit(note)}>Edit</Button>
                  <Button asChild size="sm" className="bg-brand text-brand-ink"><Link href={`/delivery-notes/${encodeURIComponent(note.id)}/print`}>Print</Link></Button>
                  {note.status === "awaiting" ? <Button size="sm" disabled={saving} className="bg-green-600 text-white hover:bg-green-700" onClick={() => setQuestion({ about: "despatch", note })}>Mark Despatched</Button> : null}
                  {note.status === "signed" ? null : <Button variant="outline" size="sm" onClick={() => setSigningIds([note.id])}>Mark Signed</Button>}
                  {canEmail ? <Button variant="outline" size="sm" onClick={() => void openEmail(note)}>Email Customer</Button> : null}
                </div></TableCell>
              </TableRow>
            ))}</TableBody>
          </Table></CardContent></Card>
  );
  const dialogs = (
      <>
        <Dialog open={Boolean(viewing)} onOpenChange={(open) => !open && setViewing(null)}><DialogContent className="max-h-[85vh] overflow-y-auto"><DialogHeader><DialogTitle>{viewing?.ref}</DialogTitle><DialogDescription>Delivery note detail</DialogDescription></DialogHeader>{viewing ? <div className="space-y-3 text-sm"><p><strong>Customer:</strong> {viewing.customer}</p><p><strong>Job:</strong> {viewing.job || "No linked job"}</p><p><strong>Delivery date:</strong> {fmtDate(viewing.date)}</p><p><strong>Status:</strong> {viewing.status}</p>{viewing.signed_by_name ? <p><strong>Signed by:</strong> {viewing.signed_by_name} on {fmtDate(viewing.signed_at)}</p> : null}{viewing.signature_notes ? <p><strong>Signature notes:</strong> {viewing.signature_notes}</p> : null}{viewing.emailed_at ? <p><strong>Email history:</strong> Sent {fmtDateTime(viewing.emailed_at)}</p> : null}<div className="flex flex-wrap gap-2"><Button onClick={() => window.open(`/delivery-notes/${encodeURIComponent(viewing.id)}/print`, "_blank")} className="bg-brand text-brand-ink">Print</Button><Button variant="outline" onClick={() => void downloadDeliveryNotePdf(viewing)}>Download PDF</Button><DeliveryCertPackActions note={viewing} fetchItems={() => fetchNoteItems(viewing)} buildDeliveryNotePdf={() => buildDeliveryNotePdf(viewing)} />{canEmail ? <Button variant="outline" onClick={() => void openEmail(viewing)}>Email Customer</Button> : null}{canDeleteDeliveryNote(viewing, activeRole) ? <Button variant="destructive" disabled={saving} onClick={() => void askToDelete(viewing)}>Delete delivery note</Button> : null}</div>{viewing.demo ? null : <CertPack jobNo={viewing.job} canRemove={activeRole === "admin" || activeRole === "office"} />}{viewing.demo ? null : <DocumentAttachments parent={{ kind: "delivery_note", id: viewing.id }} canRemove={activeRole === "admin" || activeRole === "office" || activeRole === "workshop"} removeBlockedReason={["despatched", "delivered", "signed"].includes(viewing.status) ? "This note has gone out, so its files are kept as despatch evidence: more can be added, none removed." : null} />}{viewing.demo ? null : <DeliveryNoteInvoiceLink noteId={viewing.id} canLink={canLinkInvoice} onLinked={() => void loadNotes()} />}</div> : null}<ActivityPanel table="delivery_notes" recordId={viewing?.id} className="mt-4" /></DialogContent></Dialog>
        <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Edit {editing?.ref}</DialogTitle><DialogDescription>Update delivery note details.</DialogDescription></DialogHeader>
            {editing ? (
              <div className="grid gap-3">
                <CustomerSelect name="edit_customer" value={editDraft.customer} onValueChange={(customer) => setEditDraft((draft) => ({ ...draft, customer }))} />
                <Input aria-label="Job reference" placeholder="Job reference" maxLength={50} value={editDraft.job} onChange={(event) => setEditDraft((draft) => ({ ...draft, job: event.target.value }))} />
                <div className="grid gap-3 md:grid-cols-3">
                  <label className="grid gap-1 text-xs text-slate-500">Delivery date<Input type="date" value={editDraft.date} onChange={(event) => setEditDraft((draft) => ({ ...draft, date: event.target.value }))} /></label>
                  <label className="grid gap-1 text-xs text-slate-500">Ship date<Input type="date" value={editDraft.shipDate} onChange={(event) => setEditDraft((draft) => ({ ...draft, shipDate: event.target.value }))} /></label>
                  <label className="grid gap-1 text-xs text-slate-500">Tax date<Input type="date" value={editDraft.taxDate} onChange={(event) => setEditDraft((draft) => ({ ...draft, taxDate: event.target.value }))} /></label>
                </div>
                <Input aria-label="Ship via" placeholder="Ship via" maxLength={100} value={editDraft.shipVia} onChange={(event) => setEditDraft((draft) => ({ ...draft, shipVia: event.target.value }))} />
                <Button disabled={saving} onClick={() => void saveEdit()} className="bg-brand text-brand-ink">{saving ? "Saving…" : "Save Changes"}</Button>
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
        <Dialog open={signingIds.length > 0} onOpenChange={(open) => !open && setSigningIds([])}>
          <DialogContent>
            <DialogHeader><DialogTitle>{signingNotes.length === 1 ? `Mark ${signingNotes[0].ref} as signed` : `Mark ${signingNotes.length} delivery notes as signed`}</DialogTitle><DialogDescription>Record signature details for the delivery note{signingNotes.length === 1 ? "" : "s"}.{signingNotes.some((note) => NOT_GONE_OUT.includes(note.status)) ? (signingNotes.length === 1 ? " This also marks it as gone out." : " Any that are still waiting are also marked as gone out.") : ""}</DialogDescription></DialogHeader>
            {signingNotes.length ? (
              <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void markSigned(signingNotes, new FormData(event.currentTarget)); }}>
                <Input name="signed_by_name" maxLength={200} placeholder="Signed by" required />
                <Input name="signed_at" type="date" defaultValue={today} required />
                <Textarea name="signature_notes" maxLength={2000} placeholder="Signature notes" />
                <Button type="submit" disabled={saving} className="bg-brand text-brand-ink">{saving ? "Saving…" : "Confirm Signed"}</Button>
              </form>
            ) : null}
          </DialogContent>
        </Dialog>
        <DeliveryNoteQuestionDialog question={question} saving={saving} onDespatch={(note) => void markSentOut(note)} onDelete={(note) => void deleteNote(note)} onClose={() => setQuestion(null)} />
        <SendEmailDialog request={emailRequest} onClose={() => setEmailRequest(null)} />
        <Dialog open={Boolean(emailing) && canEmail} onOpenChange={(open) => !open && setEmailing(null)}>
          <DialogContent className="max-w-3xl">
            <DialogHeader><DialogTitle>Email delivery note</DialogTitle><DialogDescription>Send it from here with the PDF attached, or copy the text or open it in your email app, send it, then mark it as sent.</DialogDescription></DialogHeader>
            {emailing ? (
              company
                ? <EmailDraft note={emailing} companyName={company.name} saving={saving} onCopy={copyEmail} onSent={markEmailSent} onSendNow={(note, subject, body) => void sendEmailNow(note, subject, body)} />
                : <p className="text-sm text-red-700">Company details aren&apos;t set up. Ask an admin to add them in Settings.</p>
            ) : null}
          </DialogContent>
        </Dialog>
      </>
  );

  return (
    <RoleGate allowed={["admin", "office", "workshop"]}>
      <DeliveryNotesRedesign
        actions={headerActions}
        demo={DEMO_MODE}
        tiles={[["Despatched This Week", stats.week, ["despatched", "delivered", "signed"]], ["Signed This Month", stats.signedMonth, ["signed"]], [AWAITING_SIGNATURE_LABEL, stats.awaitingSignature, AWAITING_SIGNATURE_STATUSES]]}
        filters={filters}
        chooseFilter={(values) => { if (!updating) setFilters(new Set(values)); }}
        controls={<UpdatingArea updating={updating} className="space-y-4">{selection}{filtersAndToolbar}</UpdatingArea>}
        records={<div inert={updating}>{recordTable}</div>}
        dialogs={dialogs}
        loading={loading}
        error={loadError}
        retry={() => void loadNotes()}
        hasRecords={notes.length > 0}
        hasVisible={visible.length > 0}
        showAll={() => { setFilters(new Set(["all"])); if (lookupWords(lookup, "customer")) setPhase("all"); }}
        add={() => setNewOpen(true)}
      />
    </RoleGate>
  );

}

function EmailDraft({ note, companyName, saving, onCopy, onSent, onSendNow }: { note: DeliveryNoteRow; companyName: string; saving: boolean; onCopy: (note: DeliveryNoteRow, subject: string, body: string) => Promise<void>; onSent: (note: DeliveryNoteRow, subject: string, body: string) => Promise<void>; onSendNow: (note: DeliveryNoteRow, subject: string, body: string) => void }) {
  const vars = deliveryNoteEmailVars(note, companyName);
  const [subject, setSubject] = useState(() => renderTemplate("delivery_note", vars).subject);
  const [draftBody, setDraftBody] = useState(() => renderTemplate("delivery_note", vars).text);
  // A ref, not state: the template answer (which may arrive late) must see typing that happened after the effect started.
  const edited = useRef(false);
  // The company's own text (Settings > Email templates) replaces the default once loaded, unless the person has started editing.
  useEffect(() => {
    let live = true;
    void loadTemplateOverride(supabase, "delivery_note").then((override) => {
      if (!live || !override || edited.current) return;
      const email = renderTemplate("delivery_note", deliveryNoteEmailVars(note, companyName), override);
      setSubject(email.subject);
      setDraftBody(email.text);
    });
    return () => { live = false; };
    // Loaded once per opened note; `edited.current` is read when the answer arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.ref, companyName]);
  const [confirming, setConfirming] = useState(false);
  const mailto = `mailto:${encodeURIComponent(note.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(draftBody)}`;

  return (
    <div className="grid gap-3">
      <Input value={note.email} readOnly placeholder="No email address saved for this customer" />
      <Input value={subject} onChange={(event) => { edited.current = true; setSubject(event.target.value); }} />
      <Textarea className="min-h-56" value={draftBody} onChange={(event) => { edited.current = true; setDraftBody(event.target.value); }} />
      <div className="flex flex-wrap gap-2">
        <Button className="bg-brand text-brand-ink" disabled={saving} onClick={() => onSendNow(note, subject, draftBody)}>Send now</Button>
        <Button variant="outline" disabled={saving} onClick={() => void onCopy(note, subject, draftBody)}>Copy Email Body</Button>
        <Button asChild variant="outline"><a href={mailto}>Open in email app</a></Button>
        {confirming ? null : <Button className="bg-brand text-brand-ink" disabled={saving} onClick={() => setConfirming(true)}>Mark as Sent</Button>}
      </div>
      {confirming ? (
        <div role="group" aria-label="Confirm sent" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <span>Only confirm once the e-mail has actually gone from your mailbox. This records it as sent to {note.email}.</span>
          <Button className="bg-brand text-brand-ink" disabled={saving} onClick={() => void onSent(note, subject, draftBody)}>{saving ? "Saving\u2026" : "I\u2019ve sent it"}</Button>
          <Button variant="outline" disabled={saving} onClick={() => setConfirming(false)}>Not yet</Button>
        </div>
      ) : null}
    </div>
  );
}
