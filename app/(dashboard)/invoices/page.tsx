/**
 * BOUNDARY (module 4, Invoices).
 * Inputs: signed-in user/role, org settings, and live Supabase invoices/payments/credit tables and RPCs.
 * Outputs: interactive Invoices route delegating row derivation, totals checks, analytics, action dialogs, and payment history UI to `lib/invoices/*` and `components/invoices/*`. What shows only after a tap is fetched separately (components/invoices/on-demand-parts).
 * Must not change: invoice lifecycle/draft payment blocks, invoice display totals, credit-held loading, void guards, delivery-note PDF awaiting, and export column specs; a bulk action touches only rows that are ticked and still in the filtered list (lib/invoices/use-module4-ticks).
 */
"use client";

import { AGING, InvoiceNotices, InvoicesRedesign, LegacyInvoicesView } from "@/components/invoices/invoices-redesign";
import { ActivityPanel, BulkPayInFullDialog, CreditNotesPanel, CustomerCreditPanel, CustomerProgress, DraftInvoiceEditor, INVOICE_PARTS, InvoiceDeliveryNoteFiles, InvoiceDeliveryNotes, InvoiceFromDeliveryNotes, RecordCorrespondence, SendEmailDialog, VoidInvoiceDialog, WriteOffInvoiceDialog } from "@/components/invoices/on-demand-parts";
import { HeldRoom } from "@/components/ui/held-room";
import { useWarm } from "@/components/ui/on-demand";
import { RowsInParts } from "@/components/ui/rows-in-parts";
import { StillBehind } from "@/components/quotes/still-behind";
import { ConfirmPaymentsCompleteDialog, IssueInvoiceDialog, RecordPaymentDialog, ReversePaymentDialog } from "@/components/invoices/invoice-action-dialogs";
import { InvoicePaginationBar } from "@/components/invoices/invoice-pagination";
import { InvoicePaymentsSection } from "@/components/invoices/invoice-payments-section";
import { SentAndPaid } from "@/components/invoices/sent-and-paid";
import { Module4ArchiveSelected } from "@/components/invoices/module4-archive-selected";
import { UpdatingArea } from "@/components/invoices/updating-area";
import { useModule4Ticks } from "@/lib/invoices/use-module4-ticks";
import { type CachedInvoiceList, fetchInvoiceListRows, INVOICE_PAGE_SIZE, invoiceAsIssued } from "@/lib/invoices/invoice-cache";
import { useCreditHeld } from "@/lib/invoices/use-credit-held";
import { useDraftJobStage } from "@/lib/invoices/use-draft-job-stage";
import { useInvoiceChoices } from "@/lib/invoices/use-invoice-choices";
import { useInvoiceView } from "@/lib/invoices/use-invoice-view";
import { useModule4List } from "@/lib/invoices/use-module4-list";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { deletedOne } from "@/lib/delete-result";
import { EmptyList } from "@/components/empty-list";
import { type CSSProperties, Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { financeCreateErrorMessage } from "@/lib/finance-create-error";
import { Banknote, Plus, Send, Trash2, TrendingDown } from "lucide-react";

import { FilterBar } from "@/components/filter-bar";
import { ArchiveButton, PhaseFilter } from "@/components/phase-filter";
import { phaseOf, useArchive } from "@/lib/archive";
import { DateRangeFields } from "@/components/date-range-fields";
import { ColumnToggle } from "@/components/column-toggle";
import { DateWithMonth } from "@/components/date-with-month";
import { ListLookupBar } from "@/components/list-lookup";
import { ListToolbar } from "@/components/list-toolbar";
import { ViewSwitcher } from "@/components/view-switcher";
import { useViewMode } from "@/lib/view-mode";
import { CompactInvoiceList, invoiceHeaderTickLabel } from "@/components/invoices/compact-invoice-list";
import { SelectedInvoiceActions, TickedTotal } from "@/components/invoices/selected-invoice-actions";
import { type LookupOf, inLookup, lookupWords, newestFirst } from "@/lib/list-lookup";
import { useCompactList } from "@/lib/compact-list-pref";
import { RoleGate } from "@/components/role-gate";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/status-badge";
import { invoiceStatusKey } from "@/lib/status-colours";
import { Button } from "@/components/ui/button";
import { SelectBox } from "@/components/ui/select-box";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { CustomerSelect } from "@/components/customer-select";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { auditEvent } from "@/lib/audit";
import { type CompanyProfile, requireCompanyProfile, useCompanyProfile } from "@/lib/company";
import { resolveCustomer, resolveCustomerAddress } from "@/lib/customers";
import { DEMO_MODE } from "@/lib/demo";
import { ListFilterNotice } from "@/components/list-filter-notice";
import { draftInvoiceCounts, invoiceMatchesFilter } from "@/lib/list-filter";
import { fmtDate, fmtDateTime, nowIso, toDateInput } from "@/lib/dates";
import { downloadPdf, openMailDraft, pdfBlob, pdfErrorMessage } from "@/lib/download-pdf";
import type { SendEmailRequest } from "@/components/email/send-email-button";
import { SentConfirmDialog } from "@/components/email/sent-confirm-dialog";
import { openDocumentSend } from "@/lib/email/document-send";
import { useEmailProviderConnected } from "@/lib/email/provider-connected";
import { EXPORT_TITLES, exportRows, exportSpreadsheet } from "@/lib/export-records";
import { INVOICE_COLUMNS, PAYMENT_COLUMNS, paymentExportRows } from "@/lib/import-columns";
import { exportScopeRows, exportScopeTitle } from "@/lib/spreadsheet";
import { friendlyError } from "@/lib/friendly-error";
import { type FinanceCreateAttemptKey, createInvoiceWithIdempotency, financeRequestIdForAttempt } from "@/lib/finance-create-idempotency";
import { loadInvoiceCreditHeld } from "@/lib/invoice-credit";
import { linkedInvoiceId } from "@/lib/invoice-link";
import { viewOwner } from "@/lib/kept-view";
import { paidLeavesView, paymentSavedMessage } from "@/lib/invoice-pay-view";
import { useUser } from "@/lib/use-user";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useDatabaseHas067 } from "@/lib/use-database-has-067";
import { useDatabaseHas073 } from "@/lib/use-database-has-073";
import { chipsForPhase, isFinalInvoice } from "@/lib/invoice-phase-filters";
import { recordInvoiceSent } from "@/lib/invoice-sent";
import { isVoid, voidOffered } from "@/lib/invoice-void";
import { type WriteOffMode, isWrittenOff, writeOffOffered } from "@/lib/invoice-write-off";
import { deliveryAddressLines, optionalColumn } from "@/lib/invoice-fields";
import { loadScopedPaymentsForExport } from "@/lib/invoice-payment-export";
import { deliveryNotesPrintedLine, fetchInvoiceNotes } from "@/lib/invoice-delivery-notes";
import { invoiceCustomerSignOff } from "@/lib/customer-signoff-print";
import { UninvoicedDeliveryNotes } from "@/components/uninvoiced-delivery-notes";
import { issuedBillTo } from "@/lib/document-snapshot";
import { invoiceDisplayTotals, invoiceIssuer } from "@/lib/invoice-totals";
import { InvoiceRefCell } from "@/components/invoice-ref-cell";
import { draftKey, shownInvoiceRef } from "@/lib/invoice-ref";
import { INVOICE_SHOW_NOTE, raisedCaption } from "@/lib/range-label";
import { DRAFT_PAYMENT_REASON, balanceDue, customerCredit, invoiceDetailStatusLabel, invoiceLifecycle, invoiceStatus, paymentBlockedReason } from "@/lib/receivables";
import { invoicePdfCredits, invoicePdfPayments } from "@/lib/invoice-pdf-data";
import { databaseHasFunction } from "@/lib/db-features";
import { PaymentAttempts, recordBatch, recordWithRecovery, type PaymentOutcome } from "@/lib/payment-attempts";
import { type InvoicePayment, overpaymentOf, paymentAmountProblem, paymentDateProblem, paymentFromRow } from "@/lib/payments";
import { type ExtraQuestion, askAboutExtra, extraSavedMessage, questionStands, reversalOwesExtra, sendPayment } from "@/lib/invoices/record-payment";
import { documentTotals, fromPence, isTextLine, toPence } from "@/lib/money";
import { companyVat, fromVatChoice, type VatChoice } from "@/lib/vat";
import { VatRateSelect, VatToggle } from "@/components/vat-controls";
import { CustomerSaysPaid } from "@/components/chase/customer-says-paid";
import { resolveClaim } from "@/lib/chase/ui-store";
import { ChasePauseControl, ChasePausedBadge, useChasePauses } from "@/components/chase/chase-pause";
import { VatTotals } from "@/components/vat-totals";
import { useColumnVisibility } from "@/lib/org-settings";
import { confirmPageCompany } from "@/lib/page-company";
import { supabase } from "@/lib/supabase";
import { JobPicker } from "@/components/job-picker";
import { type PickerJob, invoiceFieldsFromJob, jobSurvivesCustomerChange } from "@/lib/job-picker";
import { useSaving } from "@/lib/use-saving";
import { ValidationError, invoiceSaveSchema, parseOrThrow, userMessage } from "@/lib/validation/schemas";
import { fetchAll, truncationNotice } from "@/lib/fetch-all";
import { addDays, termsDays } from "@/lib/invoice-due-dates";
import { AgedDebtorsCard } from "@/components/invoices/aged-debtors-card";
import { nudgeIntegrationSend } from "@/lib/integrations/nudge";
import { invoicesEmptyHint } from "@/lib/empty-hints";
import {
  INVOICE_FILTER_LABELS,
  type InvoiceBase,
  type InvoiceRow,
  PAYMENTS_READ_TIMEOUT_MS,
  UNCERTAIN_PAYMENT_MESSAGE as UNCERTAIN_MESSAGE,
  computeInvoiceTrends,
  computeLatePayers,
  deriveInvoiceRow as derive,
  fetchInvoiceLines,
  findPaymentOutcome,
  formatInvoiceCurrency as currency,
  invoiceEmailVars,
  invoiceStoredTotals,
  invoiceTotalsProblem,
  loadDemoInvoices,
} from "@/lib/invoices/invoice-model";

const EMPTY_LIST: CachedInvoiceList = { rows: [], autoDrafted: new Map() };

/** Reads every invoice and the drafts made automatically. Throws when the invoices couldn't be read. */
async function readInvoices(): Promise<CachedInvoiceList> {
  if (!supabase) throw new Error("Supabase is not configured yet.");
  // Read invoices (without heavy JSONB snapshots) and auto-drafted queue events in parallel, page by page.
  const [{ rows: data, truncated }, { rows: drafted }] = await Promise.all([
    fetchInvoiceListRows(supabase as unknown as Parameters<typeof fetchInvoiceListRows>[0]),
    fetchAll((from, to) => supabase!.from("invoice_queue_events").select("id, invoice_id, delivery_notes(dn_number)").eq("outcome", "drafted").not("invoice_id", "is", null).order("id").range(from, to))
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
  ]);
  if (truncated) toast.warning(truncationNotice(data.length));
  // Trust the database, including an empty result.
  const rows = ((data ?? []) as Array<Record<string, unknown>>).map((invoice): InvoiceBase => ({
    id: invoice.id ? String(invoice.id) : undefined,
    date: invoice.invoice_date ? String(invoice.invoice_date).slice(0, 10) : invoice.created_at ? toDateInput(String(invoice.created_at)) : undefined,
    createdAt: invoice.created_at ? String(invoice.created_at) : undefined,
    updatedAt: invoice.updated_at ? String(invoice.updated_at) : undefined,
    dueDate: invoice.due_date ? String(invoice.due_date).slice(0, 10) : undefined,
    taxPoint: invoice.tax_point ? String(invoice.tax_point).slice(0, 10) : undefined,
    terms: invoice.terms ? String(invoice.terms) : undefined,
    quoteRef: invoice.quote_ref ? String(invoice.quote_ref) : undefined,
    customerPo: invoice.customer_po ? String(invoice.customer_po) : undefined,
    jobId: invoice.job_id ? String(invoice.job_id) : undefined,
    carriage: Number(invoice.carriage || 0),
    vatEnabled: invoice.vat_enabled !== false,
    carriageVat: invoice.carriage_vat === true,
    amountPaid: Number(invoice.amount_paid || 0),
    credited: Number(invoice.credited_amount || 0),
    refunded: Number(invoice.refunded_amount || 0),
    paidAt: invoice.paid_at ? String(invoice.paid_at) : undefined,
    // Drafts have no number until issued: a stable key from the id keeps them apart in the list (shown as "Draft, no number yet").
    reference: invoice.invoice_ref ? String(invoice.invoice_ref) : draftKey(String(invoice.id)),
    unnumbered: !invoice.invoice_ref,
    sentAt: invoice.sent_date ? String(invoice.sent_date) : undefined,
    paymentUnverified: invoice.payment_unverified === true,
    paymentClaimedAt: invoice.payment_claimed_at === undefined ? undefined : invoice.payment_claimed_at ? String(invoice.payment_claimed_at) : null,
    customer: String(invoice.customer || ""),
    amount: Number(invoice.total || 0),
    subtotal: invoice.subtotal === null || invoice.subtotal === undefined ? undefined : Number(invoice.subtotal),
    vatAmount: invoice.vat === null || invoice.vat === undefined ? undefined : Number(invoice.vat),
    rawStatus: invoiceStatus(invoice.status as string | null),
    headerLine: invoice.description ? { description: String(invoice.description), quantity: Number(invoice.quantity || 1), unitPrice: Number(invoice.unit_price || 0), vatPct: 20 } : undefined,
    issuerSnapshot: invoice.issuer_snapshot ?? undefined,
    customerSnapshot: invoice.customer_snapshot ?? undefined,
    invoiceNote: optionalColumn(invoice, "invoice_note"),
    deliveryAddress: optionalColumn(invoice, "delivery_address"),
  }));
  const autoDrafted = new Map((drafted as Array<Record<string, unknown>>).map((row) => {
    const note = row.delivery_notes as { dn_number?: string } | Array<{ dn_number?: string }> | null;
    const ref = Array.isArray(note) ? note[0]?.dn_number : note?.dn_number;
    return [String(row.invoice_id), String(ref ?? "a delivery note")] as const;
  }));
  return { rows, autoDrafted };
}

/** What the Customer and date boxes look at (components/list-lookup). */
const lookupOf: LookupOf<InvoiceRow> = { name: (invoice) => invoice.customer, date: (invoice) => invoice.date };
/** Invoices are ticked by their number (a draft by its stable key). */
const tickKeyOf = (invoice: InvoiceRow) => invoice.reference;
/** What the archive's age rule looks at: finished or not, and since when. */
const finality = (invoice: InvoiceRow) => ({ final: isFinalInvoice(invoice.rawStatus), finalDate: invoice.paidAt || invoice.date });
const describeForArchive = (invoice: InvoiceRow) => ({ id: invoice.id ? String(invoice.id) : undefined, tickKey: tickKeyOf(invoice), label: shownInvoiceRef(invoice), ...finality(invoice) });

export default function InvoicesPage() {
  const { profile: initialProfile } = useUser();
  const orgId = initialProfile?.organization_id ?? null;
  const redesign = useCompanyUiSwitch("ui-invoices-v2:on");
  const { isVisible } = useColumnVisibility("invoices");
  // Cards / List / Table, remembered per person (lib/view-mode; styles in app/globals.css [data-view]).
  const [view, setView] = useViewMode("invoices", "table");
  const [compact, setCompact] = useCompactList("invoices");
  const { profile: company } = useCompanyProfile();
  const vat = companyVat(company);
  const { saving, run } = useSaving();
  const chasePauses = useChasePauses();
  const [today] = useState(() => toDateInput(new Date()));
  /** How many times the list has been read on this visit (0: not yet). */
  const [listReads, setListReads] = useState(0);
  /** Goes up after every load so "Sent but not invoiced" and the credit held are read again (each already loads once on its own, so not for the first). */
  const backlogKey = Math.max(0, listReads - 1);
  // `updating`: last visit's rows are on screen while they are read again. They can be looked at, not used (UpdatingArea).
  const { value: list, loading, updating, loadError, reload, patch, changed: listsChanged } = useModule4List<CachedInvoiceList>({
    orgId, scope: "invoices", empty: EMPTY_LIST, read: readInvoices, failedText: "Couldn't load invoices.",
    whenFailed: async () => ({ ...EMPTY_LIST, rows: DEMO_MODE ? await loadDemoInvoices() : [] }),
    onSettled: () => setListReads((count) => count + 1),
  });
  /** `autoDrafted`: invoices drafted when a delivery note went out (059), id -> note number. */
  const { rows, autoDrafted } = list;
  /** A saved change, shown at once. */
  const setRows = useCallback((next: (current: InvoiceBase[]) => InvoiceBase[]) => patch((shown) => ({ ...shown, rows: next(shown.rows) })), [patch]);
  /** Reads every invoice again. Returns the rows as stored, or null when they couldn't be read (so a caller never trusts a stale copy). */
  const loadInvoices = useCallback(async () => (await reload())?.rows ?? null, [reload]);
  /** Kept for a return visit. The customer and dates (`lookup`) narrow the list, the Show counts and "Select all"; a change unticks everything, so nothing hidden is acted on. */
  const { choices, filters, setFilters, phase, setPhase, lookup, setLookup, listFilter, clearListFilter, showPaid, visibleLimit, setVisibleLimit } = useInvoiceChoices(viewOwner(initialProfile));
  useWarm(!loading, INVOICE_PARTS);
  const [open, setOpen] = useState(false);
  const createAttemptRef = useRef<FinanceCreateAttemptKey | null>(null);
  // Create form VAT: null = follow the company settings.
  const [formVat, setFormVat] = useState<boolean | null>(null);
  const [formVatChoice, setFormVatChoice] = useState<VatChoice | null>(null);
  const [formQty, setFormQty] = useState("1");
  // Optional: the job the invoice is for. Picking one fills the customer, our quote number and the customer's PO (still editable) and
  // links the invoice to the job (invoices.job_id, which create_with_lines accepts as a header column of the invoices table).
  const [formCustomer, setFormCustomer] = useState("");
  const [formQuoteRef, setFormQuoteRef] = useState("");
  const [formCustomerPo, setFormCustomerPo] = useState("");
  const [formJob, setFormJob] = useState<PickerJob | null>(null);
  /** Picking a job sets the customer, quote number and PO from it (a field the job lacks is cleared); picking none changes nothing. */
  function pickFormJob(job: PickerJob | null) {
    setFormJob(job);
    if (!job) return;
    const fields = invoiceFieldsFromJob(job);
    setFormCustomer(fields.customer);
    setFormQuoteRef(fields.quoteRef);
    setFormCustomerPo(fields.customerPo);
  }
  /** Changing the customer to another one drops the job link: the invoice would otherwise be linked to a job of someone else. */
  function changeFormCustomer(name: string) {
    setFormCustomer(name);
    if (formJob && !jobSurvivesCustomerChange(formJob, name)) setFormJob(null);
  }
  const [formUnit, setFormUnit] = useState("");
  /** Lines after the first (audit D16): each with its own description, quantity, price and VAT. */
  const [extraLines, setExtraLines] = useState<{ description: string; qty: string; unit: string; vat: VatChoice }[]>([]);
  const [formCarriage, setFormCarriage] = useState("0");
  /** The invoice a payment is being recorded against, and the dialog's fields (amount starts at the balance due). */
  const [paymentFor, setPaymentFor] = useState<InvoiceRow | null>(null);
  // When the payment dialog was opened: a payment recorded on the invoice after this (another tab, a double click) stops a second one.
  const [payOpenedAt, setPayOpenedAt] = useState(0);
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(today);
  const [payMethod, setPayMethod] = useState("BACS");
  const [payReference, setPayReference] = useState("");
  const [payError, setPayError] = useState<string | null>(null);
  /** The question asked when the amount is more than the invoice owes (p207): nothing is saved until it is answered. */
  const [payQuestion, setPayQuestion] = useState<ExtraQuestion | null>(null);
  /** One id per opening of the dialog: a repeated submit (double click, retry) is the same payment, recorded once. */
  /** The attempt stays (same request id, same values) while its outcome is uncertain, even if the dialog is closed. */
  const { user: signedIn, profile: signedInProfile } = useUser();
  // Registered per signed-in user and company, in this browser's storage, so an uncertain save survives a reload.
  const attempts = useMemo(() => (signedIn?.id && signedInProfile?.organization_id ? new PaymentAttempts(signedIn.id, signedInProfile.organization_id) : new PaymentAttempts("unknown", "unknown", null)), [signedIn?.id, signedInProfile?.organization_id]);
  const [payUncertain, setPayUncertain] = useState(false);
  // Bumped whenever an attempt may have changed, so the list of invoices with an unknown outcome is read again.
  const [attemptsVersion, setAttemptsVersion] = useState(0);
  /** The invoice being confirmed as having all its payments recorded (payment to confirm), and the note. */
  const [confirmFor, setConfirmFor] = useState<InvoiceRow | null>(null);
  const [confirmNote, setConfirmNote] = useState("");
  /** Bulk "pay in full" waiting for confirmation (audit D18): exactly these invoices are written, each for its balance. */
  const [bulkToPay, setBulkToPay] = useState<InvoiceRow[] | null>(null);
  // Reversing a payment and confirming imported payments stay with admins (the database refuses anyone else too).
  const { hasRole, hasAnyRole, session } = useUser();
  /** Edit Draft needs replace_draft_invoice (067): hidden until the database has it, so the app can go out before the SQL. */
  const draftEditAvailable = useDatabaseHas067() === true;
  /** Void, £0 text lines, the note, the delivery address and the customer's mobile need 073: hidden until the database has it. */
  const has073 = useDatabaseHas073() === true;
  /** The invoice being voided (asks for the reason). */
  const [voidFor, setVoidFor] = useState<InvoiceRow | null>(null);
  /** The invoice being written off, or whose write-off is being reversed (migration 105; asks for the reason). */
  const [writeOffFor, setWriteOffFor] = useState<{ invoice: InvoiceRow; mode: WriteOffMode } | null>(null);
  const isAdmin = hasRole("admin");
  /** "Issue & send" on a draft: admin and office (workshop and viewer never issue or send). */
  const canIssueAndSend = isAdmin || hasRole("office");
  /** The payment being reversed, and why. */
  const [reversing, setReversing] = useState<InvoicePayment | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [reverseTried, setReverseTried] = useState(false);
  /** Payment history of the invoice on screen; bumped to load it again after a payment or a reversal. */
  const [payments, setPayments] = useState<InvoicePayment[]>([]);
  const [paymentsVersion, setPaymentsVersion] = useState(0);
  /** Whether `payments` is what the database returned for the invoice on screen (false while it is being fetched). */
  const [paymentsLoaded, setPaymentsLoaded] = useState(false);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);
  /** Who recorded each payment, by display name (admins can read the company's members). */
  const [memberNames, setMemberNames] = useState<Map<string, string>>(new Map());
  const [viewingInvoice, setViewingInvoice] = useState<InvoiceRow | null>(null);
  const { viewLines, viewLinesPending, viewAddress, viewMobile, viewError, retryView } = useInvoiceView(viewingInvoice, setViewingInvoice, has073);
  // A prepared e-mail waiting for "I've sent it": opening a draft or downloading the PDF doesn't prove it went.
  const [sendConfirm, setSendConfirm] = useState<InvoiceRow | null>(null);
  const [emailRequest, setEmailRequest] = useState<SendEmailRequest | null>(null);
  /** A mail provider is connected: Send to Customer and Issue & send open the in-app send box (null while it is being asked). */
  const providerConnected = useEmailProviderConnected();
  const [issueConfirm, setIssueConfirm] = useState<InvoiceRow | null>(null);
  /** The issue confirmation was opened from "Issue & send": send it to the customer straight after issuing. */
  const [issueThenSend, setIssueThenSend] = useState(false);
  /** Deleting a draft asks first: it cannot be brought back. */
  const [deleteDraftConfirm, setDeleteDraftConfirm] = useState<InvoiceRow | null>(null);
  /** The draft on screen is being edited (migration 067); after a save the list is read again and the draft reopened from it. */
  const [editingDraft, setEditingDraft] = useState(false);
  const [reopenId, setReopenId] = useState<string | null>(null);
  const [trendRange, setTrendRange] = useState(() => ({ from: `${today.slice(0, 8)}01`, to: today }));
  // Create-invoice form state: due date follows the invoice date + terms until the user edits it.
  const [formTerms, setFormTerms] = useState("30 days");
  /** "Invoice from delivery notes" (migration 034). */
  const [fromNotesOpen, setFromNotesOpen] = useState(false);
  /** Customer credit held across all customers (migration 034), shown above the list. */
  const { creditHeld, creditWaiting, retryCredit } = useCreditHeld(orgId, `${backlogKey} ${paymentsVersion}`, () => (supabase ? loadInvoiceCreditHeld(supabase) : null));
  const [formDate, setFormDate] = useState(today);
  const [formDue, setFormDue] = useState(addDays(today, 30));
  const [dueTouched, setDueTouched] = useState(false);

  const invoices = useMemo(() => rows.map((row) => derive(row, today)), [rows, today]);
  // After a draft was corrected: show it again as now stored (its new totals and token).
  useEffect(() => {
    if (!reopenId) return;
    const fresh = invoices.find((invoice) => invoice.id === reopenId);
    if (fresh) { setViewingInvoice(fresh); setReopenId(null); }
  }, [invoices, reopenId]);
  // A link from elsewhere (a delivery note) names an invoice as /invoices?invoice=<id>: once the list has been read on this visit (last visit's
  // rows may not have it yet, and a failed read has none), open that invoice (once). It is looked up only among the invoices this person can already read, so an id from another company, or one that is gone, opens nothing.
  const linkedInvoiceDone = useRef(false);
  useEffect(() => {
    if (linkedInvoiceDone.current || loading || updating || (loadError && !DEMO_MODE)) return;
    linkedInvoiceDone.current = true;
    const id = linkedInvoiceId(window.location.search);
    if (!id) return;
    const found = invoices.find((invoice) => invoice.id === id);
    if (found) setViewingInvoice(found);
    else if (!loadError) toast.info("That invoice isn't available. It may have been deleted, or it isn't yours to see.");
  }, [loading, updating, loadError, invoices]);
  // Invoices with a payment attempt whose outcome is unknown (bulk or single): each can be checked and saved on its own.
  const uncertainInvoices = useMemo(() => invoices.filter((invoice) => attempts.isUncertain(invoice.id ?? invoice.reference)), [invoices, attempts, attemptsVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  // After a reload: an attempt whose outcome was unknown is looked up by its request id before anything can be sent again.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (const id of attempts.uncertainIds()) {
        const attempt = attempts.get(id);
        if (!attempt || !supabase) continue;
        const { outcome } = await findPaymentOutcome(id, attempt.requestId);
        if (cancelled || !outcome) continue;
        attempts.done(id);
        toast.info("A payment that was being saved when the page closed had been recorded.");
        void loadInvoices();
      }
    })();
    return () => { cancelled = true; };
  }, [attempts, loadInvoices]);

  // The payment history of the invoice on screen (invoice_payments, migration 032), newest last.
  useEffect(() => {
    let cancelled = false;
    setPayments([]);
    setPaymentsLoaded(false);
    setPaymentsError(null);
    // Never an endless "Loading payments…": a read that hasn't settled in time says so (an answer that comes later still counts).
    const giveUp = window.setTimeout(() => { if (!cancelled) setPaymentsError("Couldn't load the payments. Reload the page to try again."); }, PAYMENTS_READ_TIMEOUT_MS);
    if (viewingInvoice?.id && supabase) {
      void supabase.from("invoice_payments").select("*").eq("invoice_id", viewingInvoice.id).order("created_at").order("id").then(({ data, error }) => {
        if (cancelled) return;
        window.clearTimeout(giveUp);
        if (error) setPaymentsError(friendlyError(error, "Couldn't load the payments."));
        else {
          setPayments((data ?? []).map((row) => paymentFromRow(row as Record<string, unknown>)));
          setPaymentsError(null);
          setPaymentsLoaded(true);
        }
      });
    } else window.clearTimeout(giveUp);
    return () => { cancelled = true; window.clearTimeout(giveUp); };
  }, [viewingInvoice?.id, paymentsVersion]);

  useEffect(() => {
    if (!viewingInvoice || memberNames.size || !supabase) return;
    void supabase.rpc("org_members").then(({ data }) => {
      const names = new Map<string, string>();
      for (const member of (data ?? []) as Array<{ user_id: string; full_name?: string | null; email?: string | null }>) names.set(member.user_id, member.full_name || member.email || "");
      setMemberNames(names);
    });
  }, [viewingInvoice, memberNames.size]);

  useEffect(() => {
    if (!dueTouched) setFormDue(addDays(formDate || today, termsDays(formTerms)));
  }, [formDate, formTerms, dueTouched, today]);

  // Open / Done / Archived (lib/archive, migration 028): finished records move out of the way; nothing is deleted.
  const archive = useArchive("invoices");
  const phaseFor = useCallback((invoice: (typeof invoices)[number]) => phaseOf(finality(invoice), invoice.id ? archive.manual.get(String(invoice.id)) : undefined, archive.months), [archive.manual, archive.months]);
  // Open drafts of any age (archived ones are not waiting), and how many are over 2 days old (the dashboard counts only those).
  const drafts = useMemo(() => draftInvoiceCounts(invoices, today, (invoice) => phaseFor(invoice) === "archived"), [invoices, today, phaseFor]);
  const draftsWaiting = drafts.total;
  const lookedUp = useMemo(() => inLookup(invoices, lookup, lookupOf), [invoices, lookup]);
  const phaseCounts = useMemo(() => ({ open: lookedUp.filter((x) => phaseFor(x) === "open").length, done: lookedUp.filter((x) => phaseFor(x) === "done").length, archived: lookedUp.filter((x) => phaseFor(x) === "archived").length }), [lookedUp, phaseFor]);
  const matchingInvoices = useMemo(() => invoices.filter((invoice) => (listFilter ? invoiceMatchesFilter(listFilter, invoice, today, phaseFor(invoice) === "archived") : (phase === "all" || phaseFor(invoice) === phase) && (filters.has("all") || filters.has(invoice.status) || (filters.has("partial") && invoice.partPaid)))), [filters, invoices, listFilter, phase, phaseFor, today]);
  const visibleInvoices = useMemo(() => newestFirst(inLookup(matchingInvoices, lookup, lookupOf), lookupOf), [matchingInvoices, lookup]);
  const displayedInvoices = useMemo(() => (visibleInvoices.length > visibleLimit ? visibleInvoices.slice(0, visibleLimit) : visibleInvoices), [visibleInvoices, visibleLimit]);
  const draftJobStage = useDraftJobStage(orgId, listReads, compact ? [] : displayedInvoices); // the compact list has no such line
  // Only ticked rows still in the filtered list are sent, paid or archived; exports keep every tick.
  const ticks = useModule4Ticks(visibleInvoices, displayedInvoices, tickKeyOf, "exports");
  const { selected: selectedInvoices, setSelected: setSelectedInvoices } = ticks;
  const tickedInvoices = useMemo(() => { const ticked = new Set(selectedInvoices); return invoices.filter((invoice) => ticked.has(invoice.reference)); }, [invoices, selectedInvoices]);
  // Collectible invoices only (no drafts, void or cancelled), counted at what is still owed.
  const unpaid = useMemo(() => invoices.filter((invoice) => invoice.status === "overdue" || invoice.status === "outstanding"), [invoices]);
  const totalOwed = useMemo(() => fromPence(unpaid.reduce((sum, invoice) => sum + toPence(invoice.balance), 0)), [unpaid]);
  const aging = useMemo(() => AGING.map((bucket) => ({ ...bucket, value: fromPence(unpaid.filter((invoice) => bucket.test(invoice.daysOverdue)).reduce((sum, invoice) => sum + toPence(invoice.balance), 0)) })), [unpaid]);
  const overdueInvoices = useMemo(() => invoices.filter((invoice) => invoice.status === "overdue"), [invoices]);

  // Customers with overdue invoices, worst first, computed from the loaded invoices.
  const latePayers = useMemo(() => computeLatePayers(invoices), [invoices]);

  // Invoicing trends for the chosen date range, from real invoice and payment dates.
  const trends = useMemo(() => computeInvoiceTrends(invoices, trendRange), [invoices, trendRange]);

  const viewLineItems = viewLines;
  // The invoice's own VAT settings and the company as issued (snapshot): the same inputs and rules as its PDF (audit A3).
  const { showVat: viewVat, totals: viewTotals } = invoiceDisplayTotals(viewingInvoice ?? { carriage: 0, vatEnabled: false, carriageVat: false, rawStatus: "draft" }, viewLineItems, company);
  // Lines that don't add up to the stored totals (imported records): show the stored total and why it can't print.
  const viewProblem = viewingInvoice && viewLineItems.length && company ? invoiceTotalsProblem(viewingInvoice, viewLineItems, invoiceIssuer(viewingInvoice, company)) : null;
  // Create form: live preview of what will be saved.
  const formVatOn = vat.registered && (formVat ?? true);
  const formLineVat = fromVatChoice(formVatChoice ?? vat.defaultChoice);
  const formTotals = documentTotals([
    { quantity: Number(formQty) || 0, unitPrice: Number(formUnit) || 0, ...formLineVat },
    ...extraLines.map((line) => ({ quantity: Number(line.qty) || 0, unitPrice: Number(line.unit) || 0, ...fromVatChoice(line.vat) })),
  ], Number(formCarriage) || 0,
    { vatEnabled: formVatOn, carriageVat: true, standardRate: vat.standardRate });
  const scopeTitle = exportScopeTitle("invoice", ticks.ticked.length, visibleInvoices.length);
  const paymentsTitle = ticks.ticked.length ? `Exports the payments of the ${ticks.ticked.length} selected invoice${ticks.ticked.length === 1 ? "" : "s"}` : "Exports every payment recorded on every invoice (nothing is selected)";

  /** Payments CSV / Excel: those of the selected invoices if any, otherwise every payment (paid invoices are not in the default Open list, so the filter isn't used). */
  async function exportPayments(format: "csv" | "xlsx") {
    if (!supabase) return;
    try {
      const { scope, payments, truncatedError } = await loadScopedPaymentsForExport(supabase, invoices, ticks.ticked);
      if (truncatedError) { toast.error(truncatedError); return; }
      await exportSpreadsheet(format, "Invoice Payments", PAYMENT_COLUMNS, paymentExportRows(scope, payments), "invoices");
    } catch (err) {
      toast.error(friendlyError(err, "Couldn't load the payments to export."));
    }
  }

  async function createInvoice(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    await run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const profile = await requireCompanyProfile();
        const input = parseOrThrow(invoiceSaveSchema, {
          customer: String(form.get("customer") || ""),
          invoiceDate: String(form.get("invoice_date") || ""),
          dueDate: String(form.get("due_date") || ""),
          taxPoint: String(form.get("tax_point") || ""),
          terms: String(form.get("terms") || profile.defaultInvoiceTerms),
          quoteRef: String(form.get("quote_ref") || ""),
          customerPo: String(form.get("customer_po") || ""),
          carriage: Number(form.get("carriage") || 0),
          lines: [
            { description: String(form.get("description") || ""), quantity: Number(form.get("quantity")), unitPrice: Number(form.get("unit_price")) },
            ...extraLines.map((extra) => ({ description: extra.description, quantity: extra.qty.trim() === "" ? Number.NaN : Number(extra.qty), unitPrice: extra.unit.trim() === "" ? Number.NaN : Number(extra.unit) })),
          ],
        });
        if (input.dueDate < input.invoiceDate) throw new ValidationError("The due date can't be before the invoice date.");
        const line = input.lines[0];
        // Stored total includes carriage (taxed at the standard rate when VAT is on), and matches the preview and the PDF.
        const vatOn = profile.vatRegistered !== false && (formVat ?? true);
        const lineVats = [fromVatChoice(formVatChoice ?? companyVat(profile).defaultChoice), ...extraLines.map((extra) => fromVatChoice(extra.vat))];
        const totals = documentTotals(input.lines.map((l, i) => ({ quantity: l.quantity, unitPrice: l.unitPrice, ...lineVats[i] })), input.carriage,
          { vatEnabled: vatOn, carriageVat: true, standardRate: profile.defaultVatRate });
        // A draft: no number yet. Issuing gives it the next INV number (issue_invoice, migration 027).
        const header = {
          customer: input.customer,
          description: line.description,
          quantity: line.quantity,
          unit_price: line.unitPrice,
          subtotal: totals.subtotal,
          carriage: totals.carriage,
          vat: totals.vat,
          total: totals.total,
          vat_enabled: vatOn,
          carriage_vat: vatOn,
          invoice_date: input.invoiceDate,
          terms: input.terms || profile.defaultInvoiceTerms,
          quote_ref: input.quoteRef || null,
          customer_po: input.customerPo || null,
          ...(formJob ? { job_id: formJob.id } : {}),
          due_date: input.dueDate,
          // Only when it differs from the invoice date; fixed once the invoice is issued.
          tax_point: input.taxPoint && input.taxPoint !== input.invoiceDate ? input.taxPoint : null,
          status: "draft",
          amount_paid: 0,
        };
        const lines = input.lines.map((l, position) => ({ position, description: l.description, quantity: l.quantity, unit_price: l.unitPrice, vat_pct: lineVats[position].vatPct, vat_exempt: lineVats[position].vatExempt }));
        const attempt = financeRequestIdForAttempt(createAttemptRef.current, JSON.stringify({ header, lines }));
        createAttemptRef.current = attempt;
        // create_with_lines files it in the session's company: refused if another tab switched it since this page opened (S5).
        await confirmPageCompany(supabase);
        const { invoiceId: newId } = await createInvoiceWithIdempotency(supabase, { requestId: attempt.requestId, header, lines });
        createAttemptRef.current = null;
        void auditEvent({ action: "CREATE", entityTable: "invoices", entityId: newId });
        toast.success("Draft invoice saved. Check it, then issue it to give it a number.");
        // Reset and close only after a successful save.
        formEl.reset();
        setFormCustomer("");
        setFormQuoteRef("");
        setFormCustomerPo("");
        setFormJob(null);
        setFormTerms(profile.defaultInvoiceTerms);
        setFormDate(today);
        setDueTouched(false);
        setFormVat(null);
        setFormVatChoice(null);
        setFormQty("1");
        setFormUnit("");
        setExtraLines([]);
        setFormCarriage("0");
        setOpen(false);
        void loadInvoices();
      } catch (err) {
        listsChanged(); // a lost answer may have been saved
        toast.error(financeCreateErrorMessage(err, "invoice"));
      }
    });
  }

  /** Opens the payment dialog for one invoice: the amount starts as the balance due, the date as today. */
  function openPayment(invoice: InvoiceRow) {
    const blocked = paymentBlockedReason(invoice.rawStatus);
    if (blocked) {
      toast.error(blocked);
      return;
    }
    // An earlier attempt on this invoice (outcome unknown, or refused) comes back with the same values; it is checked on submit.
    const prior = attempts.get(invoice.id ?? invoice.reference);
    // On a paid invoice the box starts empty: only money the person types is recorded as extra.
    setPayAmount(invoice.status === "paid" && prior?.state !== "sent" ? "" : prior?.amount ?? balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded).toFixed(2));
    setPayDate(prior?.paidOn ?? today);
    setPayMethod(prior?.method ?? "BACS");
    setPayReference(prior?.reference ?? "");
    setPayUncertain(prior?.state === "sent");
    setPayError(prior?.state === "sent" ? UNCERTAIN_MESSAGE : null);
    setPayQuestion(null);
    setPayOpenedAt(Date.now());
    setPaymentFor(invoice);
  }

  /**
   * Records one payment through record_invoice_payment (migration 032): the database locks the invoice, checks the
   * balance, writes the payment, sets the amount paid and status (Part paid, then Paid) and the audit entry in one
   * transaction. The screen is updated from what it answers, never from a guess.
   */
  async function submitPayment(invoice: InvoiceRow, input: { amount: number; paidOn: string; method: string | null; reference: string | null; requestId: string }) {
    if (!supabase || !invoice.id) {
      if (!DEMO_MODE) throw new Error("Supabase is not configured.");
      const paidTotal = fromPence(toPence(invoice.amountPaid) + toPence(input.amount));
      const settled = toPence(paidTotal) >= toPence(invoice.amount);
      setRows((current) => current.map((item) => item.reference === invoice.reference ? { ...item, amountPaid: paidTotal, rawStatus: settled ? "paid" : "partial", paidAt: settled ? nowIso() : undefined } : item));
      return { status: settled ? "paid" : "partial", balance: balanceDue(invoice.amount, paidTotal, invoice.credited, invoice.refunded), amountPaid: paidTotal };
    }
    const { data, error } = await supabase.rpc("record_invoice_payment", { p_request_id: input.requestId, p_invoice: invoice.id, p_amount: input.amount, p_paid_on: input.paidOn, p_method: input.method, p_reference: input.reference });
    if (error) throw error;
    const result = data as { status: string; amount_paid: number; balance_due: number };
    setRows((current) => current.map((item) => item.id === invoice.id
      ? { ...item, amountPaid: Number(result.amount_paid), rawStatus: result.status, paidAt: result.status === "paid" ? `${input.paidOn}T12:00:00Z` : undefined }
      : item));
    return { status: result.status, balance: Number(result.balance_due), amountPaid: Number(result.amount_paid) };
  }

  /** Editing the amount or date drops the last check's message (e.g. "more than the balance due"); recordPayment checks again on submit. The "can't confirm it was saved" notice stays: editing doesn't answer it. */
  function clearPayProblem() {
    setPayQuestion(null);
    setPayError((current) => (current === UNCERTAIN_MESSAGE ? current : null));
  }

  /** Asks about an amount above the balance (or says why it is refused). Saves nothing. */
  async function askExtra(invoice: InvoiceRow, amount: string, paidOn: string) {
    const answer = await askAboutExtra(invoice, amount, paidOn);
    setPayError(answer.problem);
    setPayQuestion(answer.question);
  }

  /** The dialog's "Record payment" button. `agreed` is the extra above the balance the person has just said yes to (0: none asked). */
  async function recordPayment(agreed = 0) {
    if (!paymentFor) return;
    const invoice = { ...paymentFor };
    if (saving) return;
    const amount = Number(payAmount);
    const balance = balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded);
    // Exact pennies: what is typed must be pounds and at most two decimals; nothing is rounded-none for the person.
    const problem = !/^\d+(\.\d{1,2})?$/.test(payAmount.trim()) ? "Enter the amount in pounds and pence (two decimal places at most)." : paymentAmountProblem(amount, Math.max(amount, balance)) ?? paymentDateProblem(payDate, today);
    if (problem) { setPayError(problem); return; }
    setPayError(null);
    // More than is owed is asked about first. A payment that may already have been saved is looked up first instead (below).
    const extra = overpaymentOf(amount, balance);
    if (extra > 0 && extra !== agreed && attempts.get(invoice.id ?? invoice.reference)?.state !== "sent") {
      await run(() => askExtra(invoice, payAmount, payDate));
      return;
    }
    await run(async () => {
      const key = invoice.id ?? invoice.reference;
      let result: PaymentOutcome;
      let recovered = false;
      let sentAmount = amount;
      if (!supabase || !invoice.id) {
        try {
          result = await submitPayment(invoice, { amount, paidOn: payDate, method: payMethod || null, reference: payReference.trim() || null, requestId: crypto.randomUUID() });
        } catch (err) {
          setPayError(userMessage(err, "Could not record the payment. Nothing was saved."));
          return;
        }
      } else {
        const client = supabase;
        const outcome = await recordWithRecovery(key, { amount: payAmount.trim(), paidOn: payDate, method: payMethod, reference: payReference.trim() }, attempts, {
          record: (attempt) => sendPayment(client, invoice, attempt, agreed),
          find: (requestId) => findPaymentOutcome(String(invoice.id), requestId),
        }, () => crypto.randomUUID(), payOpenedAt);
        listsChanged(); // whatever the answer: a payment with a lost answer may have been saved
        if (outcome.kind === "stale") {
          setPayUncertain(false);
          setPayError(outcome.error.message);
          void loadInvoices();
          return;
        }
        if (outcome.kind === "no-lock") {
          setPayUncertain(false);
          setPayError(outcome.error.message);
          return;
        }
        if (outcome.kind === "not-saved") {
          // Nothing was sent: without a saved record a lost answer could be sent twice.
          setPayUncertain(false);
          setPayError(outcome.error.message);
          return;
        }
        if (outcome.kind === "refused") {
          setPayUncertain(false);
          setAttemptsVersion((n) => n + 1);
          setPayQuestion(null);
          const sent = outcome.attempt;
          // An earlier try that turned out not to have been saved, and is above the balance: nothing was saved, so it is asked about now.
          if (overpaymentOf(Number(sent.amount), balance) > 0 && !agreed && await databaseHasFunction("record_invoice_overpayment")) {
            setPayAmount(sent.amount);
            setPayDate(sent.paidOn);
            await askExtra(invoice, sent.amount, sent.paidOn);
            return;
          }
          setPayError(userMessage(outcome.error, "Could not record the payment. Nothing was saved."));
          if (agreed) { setPaymentsVersion((n) => n + 1); void loadInvoices(); void refreshCredits(invoice); } // what it owes may have changed: show it
          return;
        }
        if (outcome.kind === "unknown") {
          console.error(outcome.error);
          setAttemptsVersion((n) => n + 1);
          setPayUncertain(true);
          setPayQuestion(null);
          setPayError(UNCERTAIN_MESSAGE);
          return;
        }
        result = outcome.outcome;
        recovered = outcome.recovered;
        sentAmount = Number(outcome.attempt.amount);
        // An invoice that was already paid keeps the date it was settled.
        invoice.paidAt = result.status !== "paid" ? undefined : invoice.status === "paid" ? invoice.paidAt : `${payDate}T12:00:00Z`;
        setRows((current) => current.map((item) => item.id === invoice.id ? { ...item, amountPaid: result.amountPaid, rawStatus: result.status, paidAt: invoice.paidAt } : item));
        if (recovered) void loadInvoices();
      }
      if (invoice.paymentClaimedAt && supabase && invoice.id) {
        try { await resolveClaim(supabase, invoice.id, "confirmed"); invoice.paymentClaimedAt = null; }
        catch { toast.warning("The payment was saved, but the payment claim still needs checking. Do not record the payment again."); }
        void loadInvoices();
      }
      setPayUncertain(false);
      setAttemptsVersion((n) => n + 1);
      setPaymentFor(null);
      setSelectedInvoices([]);
      setPaymentsVersion((n) => n + 1);
      const paid = result.status === "paid";
      const updated = derive({ ...invoice, amountPaid: result.amountPaid, rawStatus: result.status }, today);
      const held = customerCredit({ status: updated.rawStatus, total: updated.amount, amount_paid: updated.amountPaid, credited_amount: updated.credited, refunded_amount: updated.refunded, payment_unverified: updated.paymentUnverified });
      if (held > 0) {
        // More than was owed: the invoice stays (or is) open, so its Customer credit, with Apply and Refund, is on screen at once.
        toast.success(extraSavedMessage(invoice.reference, { recovered, amount: sentAmount, extra: overpaymentOf(sentAmount, balance), held }));
        if (paidLeavesView(viewingInvoice, invoice)) { setViewingInvoice(updated); showPaid(); }
        return;
      }
      toast.success(paymentSavedMessage(invoice.reference, { paid, recovered, amount, balance: result.balance }));
      // Done: show it there, unless another invoice is open (paid from its remittance banner).
      if (paid && paidLeavesView(viewingInvoice, invoice)) { setViewingInvoice(null); showPaid(); }
      else if (!paid) setViewingInvoice((current) => current && current.reference === invoice.reference ? derive({ ...current, amountPaid: result.amountPaid, rawStatus: result.status }, today) : current);
    });
  }

  /** Pays each listed invoice's balance in full, dated the day the money came in, one payment each (so each has its own history and audit entry). */
  async function payInFull(references: string[], paidOn: string) {
    const invoicesToPay = invoices.filter((invoice) => references.includes(invoice.reference) && (invoice.status === "overdue" || invoice.status === "outstanding" || invoice.status === "unverified"));
    if (invoicesToPay.length === 0) {
      toast.info("Selected invoices are already paid");
      setSelectedInvoices([]);
      return;
    }
    await run(async () => {
      const succeeded: InvoiceRow[] = [];
      let failure: unknown = null;
      let unknown = 0;
      const client = supabase;
      const settle = (invoice: InvoiceRow, outcome: PaymentOutcome, receivedOn: string) => {
        succeeded.push(invoice);
        setRows((current) => current.map((item) => item.id === invoice.id ? { ...item, amountPaid: outcome.amountPaid, rawStatus: outcome.status, paidAt: outcome.status === "paid" ? `${receivedOn}T12:00:00Z` : undefined } : item));
      };
      // Without a database (demo) there is no answer to lose; with one, every invoice has its own registered attempt.
      const live = invoicesToPay.filter((invoice) => client && invoice.id);
      for (const invoice of invoicesToPay.filter((invoice) => !live.includes(invoice))) {
        try {
          await submitPayment(invoice, { amount: balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded), paidOn, method: null, reference: null, requestId: crypto.randomUUID() });
          succeeded.push(invoice);
        } catch (err) {
          failure = err;
        }
      }
      const byId = new Map(live.map((invoice) => [String(invoice.id), invoice]));
      const results = await recordBatch(live.map((invoice) => ({ id: String(invoice.id), values: { amount: balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded).toFixed(2), paidOn, method: "", reference: "" } })), attempts, (id) => ({
        record: (attempt) => sendPayment(client!, byId.get(id)!, attempt), // always the balance, never more
        find: (requestId) => findPaymentOutcome(id, requestId),
      }), () => crypto.randomUUID(), Date.now());
      listsChanged();
      for (const { id, result } of results) {
        const invoice = byId.get(id)!;
        if (result.kind === "done") settle(invoice, result.outcome, result.attempt.paidOn);
        else if (result.kind === "unknown") { console.error(result.error); unknown += 1; }
        else failure = result.error; // refused, or nothing was sent: definitely not saved
      }
      setAttemptsVersion((n) => n + 1);
      if (succeeded.length) {
        const totalPaid = fromPence(succeeded.reduce((sum, invoice) => sum + toPence(balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded)), 0));
        setSelectedInvoices([]);
        setViewingInvoice(null);
        showPaid(); // they moved to Done: show them there
        setPaymentsVersion((n) => n + 1);
        toast.success(`${succeeded.length} invoice${succeeded.length === 1 ? "" : "s"} paid in full - ${currency(totalPaid)}`);
      }
      if (unknown) toast.error(`${unknown} invoice${unknown === 1 ? "" : "s"} could not be confirmed: a payment may have been saved. Use Check and save on each one.`);
      if (failure) toast.error(succeeded.length || unknown ? `${invoicesToPay.length - succeeded.length - unknown} invoice(s) could not be updated. ${userMessage(failure)}` : userMessage(failure, "Could not record the payment."));
    });
  }

  /** Reverses one recorded payment (admin): a negative row with the reason, never a delete. */
  async function reversePayment() {
    const payment = reversing;
    const invoice = viewingInvoice;
    if (!payment || !invoice?.id || !supabase) return;
    if (!reverseReason.trim()) { setReverseTried(true); return; }
    await run(async () => {
      try {
        const { data, error } = await supabase!.rpc("reverse_invoice_payment", { p_payment: payment.id, p_reason: reverseReason.trim() });
        if (error) throw error;
        const result = data as { status: string; amount_paid: number };
        const updated = { amountPaid: Number(result.amount_paid), rawStatus: result.status, paidAt: result.status === "paid" ? invoice.paidAt : undefined };
        setRows((current) => current.map((item) => item.id === invoice.id ? { ...item, ...updated } : item));
        setViewingInvoice((current) => current && current.id === invoice.id ? derive({ ...current, ...updated }, today) : current);
        setPaymentsVersion((n) => n + 1);
        setReversing(null);
        setReverseReason("");
        setReverseTried(false);
        toast.success(`Payment of ${currency(payment.amount)} reversed on ${invoice.reference}`);
      } catch (err) {
        listsChanged();
        toast.error(userMessage(err, "Could not reverse the payment. Nothing was changed."));
      }
    });
  }

  /** After a credit was applied (migration 034): reads the invoice's receipts and credits back for the details (the list is read again too). */
  async function refreshCredits(invoice: InvoiceRow) {
    if (!supabase || !invoice.id) return;
    const { data } = await supabase.from("invoices").select("status, amount_paid, credited_amount, refunded_amount, paid_at").eq("id", invoice.id).single();
    if (!data) return;
    const updated = { amountPaid: Number(data.amount_paid || 0), credited: Number(data.credited_amount || 0), refunded: Number(data.refunded_amount || 0), rawStatus: invoiceStatus(data.status), paidAt: data.paid_at ? String(data.paid_at) : undefined };
    setViewingInvoice((current) => (current && current.id === invoice.id ? derive({ ...current, ...updated }, today) : current));
  }

  /**
   * Chase All Overdue (138): drafts today's chase step for each owed invoice, at most once per step per invoice, through the same chase
   * steps as the scheduled pass (POST /api/chase/run). Drafts only: nothing is e-mailed until someone approves it in Needs Approval.
   */
  async function chaseOverdue() {
    if (!overdueInvoices.length) {
      toast.info("No overdue invoices to chase.");
      return;
    }
    await run(async () => {
      try {
        const response = await fetch("/api/chase/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        const answer = (await response.json().catch(() => ({}))) as { drafted?: number; skipped?: number; failed?: number; error?: string };
        if (!response.ok) throw new Error(answer.error || "Could not draft the chaser emails.");
        const drafted = answer.drafted ?? 0;
        const skipped = answer.skipped ?? 0;
        const tail = skipped ? ` ${skipped} skipped (no step due today, already chased at this step, paused, or no customer email).` : "";
        if (answer.failed) toast.error(`${answer.failed} chaser email${answer.failed === 1 ? "" : "s"} couldn't be drafted. Try again.`);
        toast.success(drafted ? `${drafted} chaser email${drafted === 1 ? "" : "s"} drafted. Review them in Needs Approval.${tail}` : `Nothing new to draft.${tail}`);
      } catch (err) {
        toast.error(userMessage(err, "Could not draft the chaser emails."));
      }
    });
  }

  async function buildInvoicePdf(rawInvoice: InvoiceRow, currentProfile: CompanyProfile) {
    // Throws when the details recorded at issue can't be read: today's never stand in for them.
    const [lines, invoice] = await Promise.all([fetchInvoiceLines(rawInvoice), invoiceAsIssued(supabase, rawInvoice)]);
    if (!lines.length) throw new ValidationError("This invoice has no line items, so there is nothing to print.");
    // Issued: print the details recorded at issue, not today's. A draft prints with today's (lib/invoice-totals).
    const profile = invoiceIssuer(invoice, currentProfile);
    // The lines must add up to the stored totals, or the PDF would show amounts that weren't invoiced.
    const problem = invoiceTotalsProblem(invoice, lines, profile);
    if (problem) throw problem;
    const billTo = issuedBillTo(invoice.customerSnapshot, invoice.customer) ?? await resolveCustomerAddress(invoice.customer);
    // The notes on this invoice itself; a failed lookup leaves the line off rather than stopping the PDF.
    const ownNotes = invoice.id && supabase ? await fetchInvoiceNotes(supabase, { id: invoice.id }) : [];
    const deliveryNotes = deliveryNotesPrintedLine(ownNotes);
    // The customer sign-off (072) of the job those notes are on, when there is one; none (or 072 not applied) leaves the invoice as it was.
    const customerSignOff = supabase && ownNotes.length ? await invoiceCustomerSignOff(supabase, ownNotes) : undefined;
    // The PDF code is loaded when a PDF is made, not with the page.
    const { InvoicePDF } = await import("@/components/pdf/InvoicePDF");
    return (
      <InvoicePDF
        data={{
          deliveryNotes,
          customerSignOff,
          storedTotals: invoiceStoredTotals(invoice),
          number: invoice.reference,
          date: fmtDate(invoice.date ?? nowIso()),
          taxPoint: invoice.taxPoint ? fmtDate(invoice.taxPoint) : undefined,
          terms: invoice.terms || profile.defaultInvoiceTerms,
          quoteRef: invoice.quoteRef,
          customerPo: invoice.customerPo,
          billTo,
          deliverTo: deliveryAddressLines(invoice.deliveryAddress),
          note: invoice.invoiceNote ?? undefined,
          lineItems: lines,
          carriage: invoice.carriage,
          vatEnabled: invoice.vatEnabled,
          carriageVat: invoice.carriageVat,
          // Only a known amount is printed: never the invoice total in place of a payment nobody recorded.
          ...invoicePdfPayments({ status: invoice.rawStatus, amount_paid: invoice.amountPaid, payment_unverified: invoice.paymentUnverified, total: invoice.amount, credited_amount: invoice.credited, refunded_amount: invoice.refunded }),
          ...invoicePdfCredits({ credited_amount: invoice.credited, refunded_amount: invoice.refunded, total: invoice.amount, amount_paid: invoice.amountPaid }, currentProfile),
          company: profile,
        }}
      />
    );
  }

  async function downloadInvoicePdf(invoice: InvoiceRow) {
    await downloadPdf(async () => buildInvoicePdf(invoice, await requireCompanyProfile()), `invoice-${invoice.reference}.pdf`, { entityTable: "invoices", entityId: invoice.reference });
  }

  /** "Send to Customer" / "Issue & send" / "Email now": the in-app send box or the mail app (lib/email/document-send.ts). */
  async function sendInvoice(invoice: InvoiceRow, oneClick = false) {
    await run(async () => {
      try {
        const profile = await requireCompanyProfile();
        const element = await buildInvoicePdf(invoice, profile);
        const customer = await resolveCustomer(invoice.customer);
        if (!customer?.email) toast.info(`No email address on file for ${invoice.customer}. Add one on the Customers page, or type it into the email.`);
        // The old way (also the "Open in my mail app" link): the person's own mail app, the PDF downloaded to attach, then "has it gone?".
        const mailApp = async (subject: string, body: string, to?: string) => {
          openMailDraft(to ?? customer?.email ?? "", subject, body);
          const ok = await downloadPdf(element, `invoice-${invoice.reference}.pdf`, { entityTable: "invoices", entityId: invoice.reference }, { silent: true });
          if (!ok) return;
          toast.success("PDF downloaded \u2014 attach it to the email that just opened");
          setSendConfirm(invoice);
        };
        await openDocumentSend({
          request: {
            kind: "invoice", recordId: invoice.id, templateKey: "invoice", to: customer?.email, vars: invoiceEmailVars(invoice, profile.name),
            pdf: { filename: `invoice-${invoice.reference}.pdf`, build: () => pdfBlob(element) },
            // Not through run(): the e-mail has gone, so recording it must never be dropped because another action is in flight.
            onSent: () => confirmInvoiceSent(invoice, false),
          },
          oneClick, demo: DEMO_MODE, mailApp, openBox: setEmailRequest, closeBox: () => setEmailRequest(null),
        });
      } catch (err) {
        toast.error(err instanceof ValidationError ? err.message : pdfErrorMessage(err));
      }
    });
  }

  /** Staff confirmed the e-mail went: records when (sent_date). Issuing is separate and already happened. */
  async function confirmInvoiceSent(invoice: InvoiceRow, guarded = true) {
    const work = async () => {
      try {
        if (invoice.rawStatus === "draft") throw new ValidationError("Issue the invoice before sending it.");
        const sentAt = nowIso();
        if (supabase && invoice.id) {
          await recordInvoiceSent(supabase, invoice.id, sentAt);
        } else if (!DEMO_MODE) {
          throw new Error("Supabase is not configured.");
        }
        setRows((current) => current.map((item) => item.reference === invoice.reference ? { ...item, sentAt } : item));
        setViewingInvoice((current) => current && current.reference === invoice.reference ? { ...current, sentAt } : current);
        void auditEvent({ action: "SEND", entityTable: "invoices", entityId: invoice.reference });
        setSendConfirm(null);
        toast.success(`${invoice.reference} recorded as sent`);
      } catch (err) {
        listsChanged();
        toast.error(userMessage(err, "Couldn't record the invoice as sent."));
      }
    };
    await (guarded ? run(work) : work());
  }

  /** An admin confirms the payments recorded on an imported invoice are all there are (migration 032): it then counts as owed for its balance. */
  async function confirmPayments() {
    const invoice = confirmFor;
    if (!invoice) return;
    await run(async () => {
      try {
        if (!supabase || !invoice.id) throw new ValidationError("This invoice isn't saved.");
        const { error } = await supabase.rpc("confirm_invoice_payments", { p_invoice: invoice.id, p_note: confirmNote });
        if (error) throw error;
        setRows((current) => current.map((item) => item.id === invoice.id ? { ...item, paymentUnverified: false } : item));
        setPaymentsVersion((n) => n + 1);
        setConfirmFor(null);
        setConfirmNote("");
        setViewingInvoice(null);
        toast.success(`${invoice.reference}: payments confirmed, now counted as owed for the balance`);
      } catch (err) {
        listsChanged();
        toast.error(userMessage(err, "Couldn't confirm the payments."));
      }
    });
  }

  /** Draft -> issued: the next INV number, issuer/customer details recorded, contents fixed (migration 027). */
  async function issueInvoice(invoice: InvoiceRow, thenSend = false) {
    const issued = await run(async (): Promise<InvoiceRow | null> => {
      try {
        if (!supabase || !invoice.id) throw new ValidationError("Save the invoice before issuing it.");
        const { data: ref, error } = await supabase.rpc("issue_invoice", { p_invoice: invoice.id });
        if (error) throw error;
        nudgeIntegrationSend("invoice", invoice.id);
        setIssueConfirm(null);
        // The invoice stays open and is shown as now stored (number, issuer and customer details), so "Send to Customer" is there at once.
        const stored = (await loadInvoices())?.find((row) => row.id === invoice.id);
        const shown = stored ? derive(stored, today) : null;
        setViewingInvoice((current) => (current && current.id === invoice.id ? shown : current));
        toast.success(`Invoice ${String(ref)} issued. It now counts as money owed.`);
        return shown;
      } catch (err) {
        listsChanged();
        toast.error(friendlyError(err, "Couldn't issue the invoice."));
        return null;
      }
    });
    // "Issue & send": only once the invoice is issued and read back, and after the issuing has finished (one action at a time).
    if (thenSend && issued) await sendInvoice(issued);
  }

  /** Drafts can be thrown away (they have no number yet); issued invoices can't (019). */
  async function deleteDraftInvoice(invoice: InvoiceRow) {
    setDeleteDraftConfirm(null);
    await run(async () => {
      try {
        if (!supabase || !invoice.id || invoice.rawStatus !== "draft") throw new ValidationError("Only draft invoices can be deleted.");
        const { data: deleted, error } = await supabase.from("invoices").delete().eq("id", invoice.id).eq("status", "draft").select("id");
        if (error) throw error;
        if (!deletedOne(deleted)) {
          // Nothing was deleted: it was issued (or removed) by someone else first. Show what it is now, never "deleted".
          setViewingInvoice(null);
          await loadInvoices();
          toast.error("This invoice changed before it could be deleted. It may have been issued. The list is refreshed.");
          return;
        }
        setRows((current) => current.filter((item) => item.id !== invoice.id));
        setViewingInvoice(null);
        toast.success("Draft deleted");
      } catch (err) {
        listsChanged();
        toast.error(friendlyError(err, "Couldn't delete the draft."));
      }
    });
  }

  /** CSV / Excel / Word / PDF: the selected invoices if any, otherwise every invoice in the current filter. CSV / Excel use the import column spec, not the display columns. */
  async function exportInvoices(format: "csv" | "xlsx" | "word" | "pdf") {
    const ticked = new Set(ticks.ticked);
    const exportScope = exportScopeRows(invoices.filter((invoice) => ticked.has(invoice.reference)), visibleInvoices);
    if (format === "csv") return exportSpreadsheet("csv", "Invoices", INVOICE_COLUMNS, exportScope, "invoices");
    if (format === "xlsx") return exportSpreadsheet("xlsx", "Invoices", INVOICE_COLUMNS, exportScope, "invoices");
    const selectedInvoiceRows = exportScope.map((invoice) => ({
      Invoice: shownInvoiceRef(invoice),
      Customer: invoice.customer,
      Amount: currency(invoice.amount),
      Paid: currency(invoice.amountPaid),
      "Balance Due": currency(invoice.balance),
      Status: invoice.status,
      "Due Date": fmtDate(invoice.dueDate),
      "Days Overdue": invoice.daysOverdue > 0 ? invoice.daysOverdue : 0,
    }));
    return format === "word"
      ? exportRows("word", EXPORT_TITLES.invoices, selectedInvoiceRows, "invoices")
      : exportRows("pdf", EXPORT_TITLES.invoices, selectedInvoiceRows, "invoices");
  }

  const View = redesign ? InvoicesRedesign : LegacyInvoicesView;
  const notices = <HeldRoom place="invoice-notices" usual={20} waiting={loading || creditWaiting} failed={Boolean(loadError)} className="space-y-4"><InvoiceNotices draftsWaiting={draftsWaiting} oldDrafts={drafts.old} creditHeld={creditHeld} onRetryCredit={retryCredit} /></HeldRoom>;
  const actions = (
    <div className="flex flex-wrap gap-2">
          <Button variant="outline" className={overdueInvoices.length ? "border-amber-500 bg-amber-500 text-[#1c1917] hover:border-amber-400 hover:bg-amber-400" : undefined} disabled={saving || loading || updating || !overdueInvoices.length} onClick={() => void chaseOverdue()} title={overdueInvoices.length ? "Draft a chaser email for every overdue invoice" : "No overdue invoices"}>
            <Send className="size-4" /> Chase All Overdue
          </Button>
          <Button variant="outline" onClick={() => setFromNotesOpen(true)}>Invoice from Delivery Notes</Button>
          <ColumnToggle tableKey="invoices" /><Button type="button" variant="outline" size="sm" className="min-h-9" aria-pressed={compact} onClick={() => setCompact(!compact)}>Compact list</Button><ViewSwitcher value={view} onChange={setView} />
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button className="bg-brand text-brand-ink hover:bg-brand-hover"><Plus className="size-4" /> New invoice</Button>
            </DialogTrigger>
            <DialogContent className="max-w-3xl">
              <DialogHeader>
                <DialogTitle>Create Invoice</DialogTitle>
                <DialogDescription>Enter the invoice details. With VAT on, the line is taxed at its rate and carriage at the standard rate.</DialogDescription>
              </DialogHeader>
              <form onSubmit={createInvoice} className="grid gap-4">
                <div className="grid gap-3 md:grid-cols-2">
                  <CustomerSelect name="customer" required value={formCustomer} onValueChange={changeFormCustomer} />
                  <JobPicker name="job" selected={formJob} active={open} includeInternal={false} valueIs="id" emptyLabel="Job (optional): fills the customer, quote and PO" onPick={pickFormJob} />
                  <label className="grid gap-1 text-xs text-slate-500">Invoice date<Input name="invoice_date" type="date" required value={formDate} onChange={(event) => setFormDate(event.target.value)} /></label>
                  <label className="grid gap-1 text-xs text-slate-500">Due date<Input name="due_date" type="date" required value={formDue} onChange={(event) => { setDueTouched(true); setFormDue(event.target.value); }} /></label>
                  <label className="grid gap-1 text-xs text-slate-500">Terms<select name="terms" value={formTerms} onChange={(event) => setFormTerms(event.target.value)} className="h-9 rounded-lg border border-slate-300 px-3 text-sm text-slate-950"><option>30 days</option><option>14 days</option><option>Due on receipt</option></select></label>
                  <Input name="quote_ref" maxLength={50} placeholder="Our quote no. (QUO-0123)" value={formQuoteRef} onChange={(event) => setFormQuoteRef(event.target.value)} />
                  <Input name="customer_po" aria-label="Customer PO" maxLength={100} placeholder="Customer PO" value={formCustomerPo} onChange={(event) => setFormCustomerPo(event.target.value)} />
                  <label className="grid gap-1 text-xs text-slate-500">Tax point (only if different from the invoice date)<Input name="tax_point" type="date" /></label>
                </div>
                <Textarea name="description" placeholder="Description" maxLength={500} required />
                <div className="grid gap-3 md:grid-cols-3">
                  <label className="grid gap-1 text-xs text-slate-500">Quantity<Input name="quantity" type="number" step="0.001" min="0" inputMode="decimal" placeholder="Quantity" value={formQty} onChange={(event) => setFormQty(event.target.value)} required /></label>
                  <label className="grid gap-1 text-xs text-slate-500">Unit price (ex VAT)<Input name="unit_price" type="number" step="0.01" min="0" inputMode="decimal" placeholder="0.00" value={formUnit} onChange={(event) => setFormUnit(event.target.value)} required /></label>
                  <label className="grid gap-1 text-xs text-slate-500">Carriage (ex VAT)<Input name="carriage" type="number" step="0.01" min="0" inputMode="decimal" placeholder="0.00" value={formCarriage} onChange={(event) => setFormCarriage(event.target.value)} /></label>
                </div>
                {extraLines.map((extra, index) => (
                  <div key={index} className="grid gap-2 rounded-lg border border-slate-200 p-3 md:grid-cols-[1fr_100px_120px_100px_40px]">
                    <Input aria-label={`Line ${index + 2} description`} maxLength={500} placeholder="Description" value={extra.description} onChange={(event) => setExtraLines((rows) => rows.map((row, i) => i === index ? { ...row, description: event.target.value } : row))} />
                    <Input aria-label={`Line ${index + 2} quantity`} type="number" step="0.001" min="0" inputMode="decimal" placeholder="Qty" value={extra.qty} onChange={(event) => setExtraLines((rows) => rows.map((row, i) => i === index ? { ...row, qty: event.target.value } : row))} />
                    <Input aria-label={`Line ${index + 2} unit price`} type="number" step="0.01" min="0" inputMode="decimal" placeholder="0.00" value={extra.unit} onChange={(event) => setExtraLines((rows) => rows.map((row, i) => i === index ? { ...row, unit: event.target.value } : row))} />
                    <VatRateSelect label={`Line ${index + 2} VAT rate`} value={extra.vat} disabled={!formVatOn} onChange={(choice) => setExtraLines((rows) => rows.map((row, i) => i === index ? { ...row, vat: choice } : row))} />
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${index + 2}`} onClick={() => setExtraLines((rows) => rows.filter((_, i) => i !== index))}><Trash2 className="size-4" /></Button>
                  </div>
                ))}
                <Button type="button" variant="outline" className="w-fit" onClick={() => setExtraLines((rows) => [...rows, { description: "", qty: "1", unit: "", vat: vat.defaultChoice }])}>Add another line</Button>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-2">
                    <VatToggle registered={vat.registered} checked={formVatOn} onChange={setFormVat} />
                    {vat.registered ? <label className="flex items-center gap-2 text-xs text-slate-500">{extraLines.length ? "First line VAT" : "Line VAT"}<VatRateSelect value={formVatChoice ?? vat.defaultChoice} disabled={!formVatOn} onChange={setFormVatChoice} /></label> : null}
                  </div>
                  <VatTotals totals={formTotals} vatEnabled={formVatOn} showCarriage className="w-full max-w-xs space-y-1 rounded-lg bg-slate-50 p-4 text-sm" />
                </div>
                <Button type="submit" disabled={saving} className="bg-brand text-brand-ink hover:bg-brand-hover">{saving ? "Saving…" : "Save Invoice"}</Button>
              </form>
            </DialogContent>
          </Dialog>
        </div>
  );
  const legacyHeader = (
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="page-title">Invoicing</h1>
          <p className="mt-2 text-sm text-slate-500">Invoices are what customers owe us. See what is unpaid and chase it.</p>
          {notices}
        </div>
        {actions}
      </div>
  );

  return (
    <RoleGate allowed={["admin", "office"]}>
    <View actions={actions} legacyHeader={legacyHeader} notices={notices}>

      {DEMO_MODE ? <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Demo mode: sample data is shown if the database can&apos;t be reached.</div> : null}
      <UpdatingArea updating={updating} className={redesign ? "space-y-4" : "space-y-6"}>
      <HeldRoom place="aged-debtors" usual={38} waiting={loading} failed={Boolean(loadError)}><AgedDebtorsCard rows={loading || loadError ? null : invoices} today={today} /></HeldRoom>

      <Card className="overflow-hidden">
        <CardContent className="grid gap-4 p-6 lg:grid-cols-[1.2fr_2fr]">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-ink"><Banknote className="size-5 text-muted-foreground" /> Money Dashboard</div>
            <div className={`mt-4 text-5xl font-semibold tabular-nums tracking-tight ${overdueInvoices.length ? "text-red-600" : "text-ink"}`}>{loading ? "—" : currency(totalOwed)}</div>
            <p className="mt-2 text-sm text-slate-600">{loading ? "Loading…" : `Across ${unpaid.length} outstanding invoice${unpaid.length === 1 ? "" : "s"}`}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {aging.map(({ label, value, color }) => (
              <Card key={label} className="cursor-pointer transition hover:bg-canvas" onClick={() => setFilters(new Set(label === "Current" ? ["outstanding"] : ["overdue"]))}>
                <CardContent className="p-4">
                  <p className="text-xs font-medium text-slate-500">{label}</p>
                  <p className={`mt-2 text-xl font-semibold tabular-nums ${value > 0 ? color : "text-ink"}`}>{loading ? "—" : currency(value)}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><TrendingDown className="size-5 text-amber-600" /> Late Payer Patterns</CardTitle></CardHeader>
        <CardContent className="grid gap-3 lg:grid-cols-3">
          {loading ? <Skeleton className="h-20" /> : latePayers.length ? latePayers.map((payer) => (
            <div key={payer.customer} className="rounded-lg border border-slate-200 p-4">
              <Badge className={`${payer.color} ${payer.color === "bg-amber-500" ? "" : "text-white"}`} style={payer.color === "bg-amber-500" ? { color: "#0f172a" } : undefined}>{payer.label}</Badge>
              <p className="mt-3 font-semibold text-slate-950">{payer.customer}</p>
              <p className="mt-1 text-sm text-slate-500">{payer.late} · {payer.avg} · {currency(payer.owed)} owed</p>
            </div>
          )) : <p className="text-sm text-slate-500 lg:col-span-3">No customers have overdue invoices.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Invoicing Trends</CardTitle></CardHeader>
        <CardContent className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
          <DateRangeFields from={trendRange.from} to={trendRange.to} onApply={setTrendRange} />
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border p-4"><p className="field-label">Invoices Raised</p><p className="mt-2 text-2xl font-bold">{loading ? "—" : trends.raised}</p><p className="mt-1 text-xs text-slate-500" data-testid="raised-caption">{raisedCaption(trendRange.from, trendRange.to)}</p></div>
            <div className="rounded-lg border p-4"><p className="field-label">Paid On Time</p><p className="mt-2 text-2xl font-bold text-green-700" data-testid="paid-on-time">{loading ? "—" : trends.onTime}</p><p className="mt-1 text-xs text-slate-500" data-testid="paid-on-time-note">{loading ? "" : trends.onTimeOf}</p></div>
            <div className="rounded-lg border p-4"><p className="field-label">Average days late</p><p className="mt-2 text-2xl font-bold text-amber-700">{loading ? "—" : trends.avgLate}</p></div>
          </div>
        </CardContent>
      </Card>

      {listFilter ? <ListFilterNotice label={INVOICE_FILTER_LABELS[listFilter] ?? listFilter} onClear={clearListFilter} /> : null}
      <PhaseFilter value={phase} onChange={(next) => { setPhase(next); setFilters((current) => chipsForPhase(current, next)); }} counts={phaseCounts} note={INVOICE_SHOW_NOTE} />
        <FilterBar
        activeValues={[...filters]}
        options={[
          { label: "All", value: "all" },
          { label: "Overdue", value: "overdue" },
          { label: "Outstanding", value: "outstanding" },
          { label: "Part paid", value: "partial" },
          { label: "Paid", value: "paid" },
          { label: "Draft / void", value: "closed" },
        ]}
        onChange={setFilters}
      />
      <ListLookupBar who="Customer" dateLabel="Invoice date" all={invoices} matching={matchingInvoices} of={lookupOf} value={lookup} onChange={(picked) => { setLookup(picked); ticks.toolbar.onClear(); }} />
      <ListToolbar
        {...ticks.toolbar}
        statusText={<TickedTotal ticked={tickedInvoices} visibleCount={visibleInvoices.length} />}
        exports={[
          { label: "CSV", title: scopeTitle, onSelect: () => void exportInvoices("csv") },
          { label: "Excel", title: scopeTitle, onSelect: () => void exportInvoices("xlsx") },
          { label: "Payments CSV", title: paymentsTitle, onSelect: () => void exportPayments("csv") },
          { label: "Payments Excel", title: paymentsTitle, onSelect: () => void exportPayments("xlsx") },
          { label: "Word", title: scopeTitle, onSelect: () => void exportInvoices("word") },
          { label: "PDF", title: scopeTitle, onSelect: () => void exportInvoices("pdf") },
        ]}
        actions={<>
          {canIssueAndSend ? <SelectedInvoiceActions ticked={tickedInvoices} visible={visibleInvoices} saving={saving} run={run} buildPdf={buildInvoicePdf} sendOne={sendInvoice} onTrouble={listsChanged} onSent={(references, sentAt) => {
            const sent = new Set(references);
            setRows((current) => current.map((item) => (sent.has(item.reference) ? { ...item, sentAt } : item)));
            setViewingInvoice((current) => (current && sent.has(current.reference) ? { ...current, sentAt } : current));
            setSelectedInvoices((current) => current.filter((reference) => !sent.has(reference)));
          }} /> : null}
          <Button variant="outline" disabled={saving} onClick={() => {
            const eligible = invoices.filter((invoice) => selectedInvoices.includes(invoice.reference) && !paymentBlockedReason(invoice.rawStatus) && (invoice.status === "overdue" || invoice.status === "outstanding" || invoice.status === "unverified"));
            const draftsSelected = invoices.some((invoice) => selectedInvoices.includes(invoice.reference) && paymentBlockedReason(invoice.rawStatus));
            if (!selectedInvoices.length) toast.error("Select at least one invoice first");
            else if (!eligible.length) toast.info(draftsSelected ? `None of the selected invoices is waiting for payment. ${DRAFT_PAYMENT_REASON}.` : "None of the selected invoices is waiting for payment");
            else setBulkToPay(eligible);
          }}>{saving ? "Saving…" : "Pay Selected in Full"}</Button>
          <Module4ArchiveSelected rows={visibleInvoices.filter((invoice) => ticks.isTicked(invoice.reference))} describe={describeForArchive} archive={archive} noun={{ one: "invoice", many: "invoices" }} disabled={saving || loading || updating} onConfirmed={ticks.untick} />
        </>}
      />

      {uncertainInvoices.length ? (
        <div role="alert" data-testid="uncertain-payments" className="grid gap-2 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <span>{UNCERTAIN_MESSAGE}</span>
          {uncertainInvoices.map((invoice) => (
            <div key={invoice.reference} className="flex flex-wrap items-center justify-between gap-3">
              <span className="font-mono">{invoice.reference}</span>
              <Button size="sm" variant="outline" disabled={saving} onClick={() => openPayment(invoice)}>Check and save</Button>
            </div>
          ))}
        </div>
      ) : null}

      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <span>{loadError}</span>
          <Button variant="outline" size="sm" onClick={() => void loadInvoices()}>Retry</Button>
        </div>
      ) : null}
      <UninvoicedDeliveryNotes refreshKey={backlogKey} onInvoiceFromNotes={() => setFromNotesOpen(true)} />
      {loading ? (
        <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-16" /><Skeleton className="h-16" /></div>
      ) : loadError && !DEMO_MODE ? null : visibleInvoices.length === 0 ? (
        <EmptyList
          title={invoices.length ? "No invoices match this filter" : "No invoices yet"}
          hint={invoices.length ? (phase !== "all" ? `Nothing${lookupWords(lookup, "customer")} in Show: ${phase[0].toUpperCase()}${phase.slice(1)} matches this status. Try Show: All, or a different status.` : "Try a different filter.") : invoicesEmptyHint()}
          hintTestId={invoices.length ? undefined : "empty-hint"}
          action={invoices.length ? <Button variant="outline" onClick={() => { setFilters(new Set(["all"])); if (lookupWords(lookup, "customer")) setPhase("all"); }}>Show all</Button> : <Button className="bg-brand text-brand-ink hover:bg-brand-hover" onClick={() => setOpen(true)}><Plus className="size-4" /> New invoice</Button>}
        />
      ) : (
        <StillBehind covered={Boolean(open || viewingInvoice || paymentFor || confirmFor || reversing)} watch={[visibleInvoices, visibleLimit, selectedInvoices, compact, view, isVisible, phaseFor, archive.canManage, autoDrafted, draftJobStage, chasePauses.invoices, chasePauses.customers, saving]}>
        {compact ? (
        <Fragment key={choices}><CompactInvoiceList rows={visibleInvoices} onOpen={setViewingInvoice} selected={selectedInvoices} onSelect={setSelectedInvoices} onTick={ticks.onTick} onHeader={ticks.onHeader} limit={visibleLimit} onLimit={setVisibleLimit} /></Fragment>
      ) : (
        <>
          <Card>
            <CardContent className="p-0">
              <Table data-view={view}>
                <TableHeader className="hidden md:table-header-group">
                  <TableRow><TableHead><SelectBox aria-label={invoiceHeaderTickLabel(displayedInvoices.length, visibleInvoices.length)} checked={ticks.drawnTicked} onChange={ticks.onHeader} /></TableHead>{isVisible("invoice") ? <TableHead>Invoice</TableHead> : null}{isVisible("date") ? <TableHead>Date</TableHead> : null}{isVisible("customer") ? <TableHead>Customer</TableHead> : null}{isVisible("status") ? <TableHead>Status</TableHead> : null}{isVisible("amount") ? <TableHead>Amount</TableHead> : null}<TableHead className="text-right">Actions</TableHead></TableRow>
                </TableHeader>
                {/* Another choice starts a new list, so its first rows are drawn at once and the rest straight after. */}
                <TableBody key={choices} data-rows-offscreen="" style={{ "--row-offscreen": "28.3rem" } as CSSProperties}>
                  <RowsInParts rows={displayedInvoices}>{(drawn) => drawn.map((invoice) => (
                    <TableRow key={invoice.id ?? invoice.reference} className={`block md:table-row ${invoice.status === "paid" ? "opacity-60" : ""}`}>
                      <TableCell className="block md:table-cell"><SelectBox aria-label={`Select ${shownInvoiceRef(invoice)}`} checked={ticks.isTicked(invoice.reference)} onChange={(event) => ticks.onTick(invoice.reference, event)} /></TableCell>
                      {isVisible("invoice") ? <TableCell data-label="Invoice" className="block font-mono font-semibold md:table-cell"><InvoiceRefCell invoice={invoice} autoDraftedFrom={invoice.id ? autoDrafted.get(invoice.id) : null} jobStage={draftJobStage(invoice)} /></TableCell> : null}
                      {isVisible("date") ? <TableCell data-label="Date" className="block whitespace-nowrap md:table-cell"><DateWithMonth date={invoice.date} /></TableCell> : null}
                      {isVisible("customer") ? <TableCell data-label="Customer" className="block md:table-cell">{invoice.customer}{chasePauses.pausedFor(invoice.id, invoice.customer) ? <span className="block"><ChasePausedBadge customer={!(invoice.id && chasePauses.invoices.has(invoice.id))} /></span> : null}</TableCell> : null}
                      {isVisible("status") ? <TableCell data-label="Status" className="block md:table-cell">
                        <StatusBadge status={invoiceStatusKey(invoice)} unmapped={{ variant: "outline" }} label={invoice.status === "paid" ? "PAID" : invoice.status === "unverified" ? "PAYMENT TO CONFIRM" : invoice.status === "closed" ? invoice.rawStatus.toUpperCase() : invoice.partPaid ? "PART PAID" : !invoice.dueDate ? "No due date" : invoice.daysOverdue > 0 ? `${invoice.daysOverdue} days overdue` : invoice.daysOverdue === 0 ? "Due today" : `Due in ${Math.abs(invoice.daysOverdue)} days`} />
                        <SentAndPaid invoice={invoice} />
                        {invoice.partPaid && invoice.dueDate ? <span className="block text-xs text-slate-500">{invoice.daysOverdue > 0 ? `${invoice.daysOverdue} days overdue` : invoice.daysOverdue === 0 ? "Due today" : `Due in ${Math.abs(invoice.daysOverdue)} days`}</span> : null}
                      </TableCell> : null}
                      {isVisible("amount") ? <TableCell data-label="Amount" className="block font-semibold md:table-cell">{currency(invoice.amount)}{invoice.amountPaid > 0 && invoice.balance > 0 ? <span className="block text-xs font-normal text-slate-500">{currency(invoice.amountPaid)} paid{invoice.credited > 0 ? `, ${currency(invoice.credited)} credited` : ""}, {currency(invoice.balance)} still owed</span> : invoice.credited > 0 && invoice.balance > 0 ? <span className="block text-xs font-normal text-slate-500">{currency(invoice.credited)} credited, {currency(invoice.balance)} still owed</span> : null}</TableCell> : null}
                      <TableCell data-actions className="block md:table-cell"><div className="flex flex-wrap items-center gap-2 md:justify-end">
                        <div className="flex shrink-0 items-center gap-2">
                          <Button variant="outline" size="sm" onClick={() => setViewingInvoice(invoice)}>View</Button>
                          {archive.canManage ? <ArchiveButton id={invoice.id ? String(invoice.id) : undefined} phase={phaseFor(invoice)} manual={invoice.id ? archive.manual.get(String(invoice.id)) : undefined} onSet={archive.setState} /> : null}
                        </div>
                        {paymentBlockedReason(invoice.rawStatus) ? null : <Button variant="outline" size="sm" disabled={invoice.status === "paid" || invoice.status === "closed" || saving} onClick={() => openPayment(invoice)}>Record payment</Button>}
                      </div></TableCell>
                    </TableRow>
                  ))}</RowsInParts>
                </TableBody>
              </Table>
            </CardContent>
          </Card>
          <InvoicePaginationBar shownCount={displayedInvoices.length} totalCount={visibleInvoices.length} pageSize={INVOICE_PAGE_SIZE} onShowMore={() => setVisibleLimit(visibleLimit + INVOICE_PAGE_SIZE)} onShowAll={() => setVisibleLimit(visibleInvoices.length)} />
        </>
        )}
        </StillBehind>
      )}
      </UpdatingArea>
      <IssueInvoiceDialog
        invoice={issueConfirm}
        thenSend={issueThenSend}
        providerConnected={providerConnected}
        saving={saving}
        onClose={() => setIssueConfirm(null)}
        onConfirm={(invoice, thenSend) => void issueInvoice(invoice, thenSend)}
      />
      <SendEmailDialog request={emailRequest} onClose={() => setEmailRequest(null)} />
      <SentConfirmDialog reference={sendConfirm?.reference ?? null} description="Attach the PDF and send the email first, then record it here." saving={saving} onNotYet={() => setSendConfirm(null)} onSent={() => sendConfirm && void confirmInvoiceSent(sendConfirm)} />
      <RecordPaymentDialog
        invoice={paymentFor}
        today={today}
        payAmount={payAmount}
        payDate={payDate}
        payMethod={payMethod}
        payReference={payReference}
        payError={payError}
        payUncertain={payUncertain}
        question={questionStands(payQuestion, { reference: paymentFor?.reference, amount: payAmount, paidOn: payDate })}
        saving={saving}
        onClose={() => setPaymentFor(null)}
        onAmountChange={(value) => { setPayAmount(value); clearPayProblem(); }}
        onDateChange={(value) => { setPayDate(value); clearPayProblem(); }}
        onMethodChange={setPayMethod}
        onReferenceChange={setPayReference}
        onPayFullBalance={(fullAmount) => { setPayAmount(fullAmount); clearPayProblem(); }}
        onSubmit={() => void recordPayment()}
        onBack={() => setPayQuestion(null)}
        onYes={(extra) => void recordPayment(extra)}
      />

      <BulkPayInFullDialog
        invoices={bulkToPay}
        today={today}
        saving={saving}
        onClose={() => setBulkToPay(null)}
        onConfirm={(refs, paidOn) => { setBulkToPay(null); void payInFull(refs, paidOn); }}
      />

      <InvoiceFromDeliveryNotes open={fromNotesOpen} onClose={() => setFromNotesOpen(false)} terms={company?.defaultInvoiceTerms || formTerms} termsDays={termsDays(company?.defaultInvoiceTerms || formTerms)} onCreated={() => { setFromNotesOpen(false); void loadInvoices(); }} />
      <ConfirmPaymentsCompleteDialog
        invoice={confirmFor}
        note={confirmNote}
        saving={saving}
        onNoteChange={setConfirmNote}
        onClose={() => setConfirmFor(null)}
        onConfirm={() => void confirmPayments()}
      />

      <ReversePaymentDialog
        payment={reversing}
        reason={reverseReason}
        tried={reverseTried}
        warning={reversing && reversalOwesExtra(viewingInvoice, reversing.amount)}
        saving={saving}
        onReasonChange={setReverseReason}
        onClose={() => { setReversing(null); setReverseReason(""); setReverseTried(false); }}
        onConfirm={() => void reversePayment()}
      />

      <Dialog open={Boolean(viewingInvoice)} onOpenChange={(nextOpen) => !nextOpen && setViewingInvoice(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{viewingInvoice ? shownInvoiceRef(viewingInvoice) : ""} invoice details</DialogTitle>
            <DialogDescription>Invoice details and payments received.</DialogDescription>
          </DialogHeader>
          {viewingInvoice ? (
            <div className="space-y-5">
              <CustomerProgress key={`prog-${viewingInvoice.id}`} invoiceId={viewingInvoice.id} invoiceJobId={viewingInvoice.jobId} />
              <RecordCorrespondence key={`mail-${viewingInvoice.id}`} invoiceId={viewingInvoice.id} />
              <div className="grid gap-4 rounded-lg border bg-slate-50 p-4 text-sm md:grid-cols-2">
                <div>
                  <span className="field-label block">Customer</span>
                  <p className="font-semibold text-slate-950">{viewingInvoice.customer}</p>
                  <p className="text-slate-600">{viewAddress.slice(1).join(", ")}</p>
                  {viewMobile ? <p className="text-slate-600">Mobile {viewMobile}</p> : null}
                </div>
                <div>
                  <span className="field-label block">Status</span>
                  <p><StatusBadge status={invoiceStatusKey(viewingInvoice)} label={invoiceDetailStatusLabel(viewingInvoice)} /></p>
                </div>
                <div><span className="field-label block">Invoice Date</span><p className="font-medium text-slate-950">{fmtDate(viewingInvoice.date) || "-"}</p></div>
                <div><span className="field-label block">Due Date</span><p className="font-medium text-slate-950">{fmtDate(viewingInvoice.dueDate) || "-"}{viewingInvoice.status === "overdue" ? ` (${viewingInvoice.daysOverdue} days overdue)` : ""}</p></div>
                <div><span className="field-label block">Payment Terms</span><p className="font-medium text-slate-950">{viewingInvoice.terms || company?.defaultInvoiceTerms || "-"}</p></div>
                {viewingInvoice.quoteRef ? <div><span className="field-label block">Our Quote No.</span><p className="font-mono font-medium text-slate-950">{viewingInvoice.quoteRef}</p></div> : null}
                {viewingInvoice.customerPo ? <div><span className="field-label block">Customer PO</span><p className="font-mono font-medium text-slate-950">{viewingInvoice.customerPo}</p></div> : null}
                {viewingInvoice.deliveryAddress ? <div><span className="field-label block">Delivery Address</span><p className="whitespace-pre-line font-medium text-slate-950">{viewingInvoice.deliveryAddress}</p></div> : null}
                {viewingInvoice.invoiceNote ? <div className="sm:col-span-2"><span className="field-label block">Invoice Note</span><p className="font-medium text-slate-950">{viewingInvoice.invoiceNote}</p></div> : null}
                {viewingInvoice.status === "paid" && viewingInvoice.amountPaid <= 0 ? <div><span className="field-label block">Paid</span><p className="font-medium text-slate-950">Marked paid; the amount received was never recorded</p></div>
                  : viewingInvoice.amountPaid > 0 ? <div><span className="field-label block">Paid</span><p className="font-medium text-slate-950">{currency(viewingInvoice.amountPaid)} received{viewingInvoice.status === "paid" && viewingInvoice.paidAt ? `, settled ${fmtDate(viewingInvoice.paidAt)}` : ""}{viewingInvoice.paymentUnverified ? "; payment to confirm" : viewingInvoice.partPaid ? `; balance due ${currency(viewingInvoice.balance)}` : ""}</p></div> : null}
              </div>

              {viewingInvoice.id && viewingInvoice.paymentClaimedAt !== undefined && invoiceLifecycle(viewingInvoice.rawStatus) === "collectible" && hasAnyRole(["admin", "office"]) && !session?.support && !session?.read_only ? <CustomerSaysPaid key={`${viewingInvoice.id}-${viewingInvoice.paymentClaimedAt ?? "none"}`} invoiceId={viewingInvoice.id} invoiceNumber={shownInvoiceRef(viewingInvoice)} paymentToConfirm={!!viewingInvoice.paymentClaimedAt} disabled={saving}
                confirmationOpensForm
                confirmationMessage="Record the payment in the form. Chasing stays paused until the payment is saved."
                onCustomerSaysPaid={async (id) => {
                  if (!supabase) throw new Error("Changes are not available.");
                  const { error } = await supabase.rpc("mark_payment_claimed", { p_invoice: id, p_source: "manual", p_evidence: "Customer says paid", p_message_id: null });
                  if (error) throw error;
                  const claimed = new Date().toISOString();
                  setRows((rows) => rows.map((row) => row.id === id ? { ...row, paymentClaimedAt: claimed } : row));
                  setViewingInvoice((row) => row?.id === id ? { ...row, paymentClaimedAt: claimed } : row);
                }}
                onConfirmPaymentReceived={() => { openPayment(viewingInvoice); }}
                onNotReceivedResumeChasing={async (id) => {
                  if (!supabase) throw new Error("Changes are not available.");
                  await resolveClaim(supabase, id, "not_received");
                  setRows((rows) => rows.map((row) => row.id === id ? { ...row, paymentClaimedAt: null } : row));
                  setViewingInvoice((row) => row?.id === id ? { ...row, paymentClaimedAt: null } : row);
                }} /> : null}
              {viewingInvoice.id && viewingInvoice.rawStatus !== "draft" && !isVoid(viewingInvoice.rawStatus) ? <ChasePauseControl target={{ kind: "invoice", id: viewingInvoice.id, name: shownInvoiceRef(viewingInvoice) }} onChange={() => void chasePauses.reload()} /> : null}

              {viewError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><span>{viewError}</span><Button variant="outline" size="sm" onClick={retryView}>Retry</Button></div> : null}
              <Table>
                <TableHeader><TableRow><TableHead>Description</TableHead><TableHead>Qty</TableHead><TableHead>Unit Price</TableHead><TableHead>Total</TableHead></TableRow></TableHeader>
                <TableBody>
                  {viewLineItems.length ? viewLineItems.map((item, index) => (
                    isTextLine(item) ? (
                      <TableRow key={`${item.description}-${index}`} data-testid="text-line">
                        <TableCell className="whitespace-pre-line italic" colSpan={4}>{item.description}</TableCell>
                      </TableRow>
                    ) : (
                    <TableRow key={`${item.description}-${index}`}>
                      <TableCell className="whitespace-pre-line">{item.description}</TableCell>
                      <TableCell>{item.quantity}</TableCell>
                      <TableCell>{currency(item.unitPrice)}</TableCell>
                      <TableCell>{currency(documentTotals([{ quantity: item.quantity, unitPrice: item.unitPrice, vatPct: 0 }]).subtotal)}</TableCell>
                    </TableRow>
                    )
                  )) : viewLinesPending ? (
                    <TableRow><TableCell colSpan={4}><Skeleton className="h-5" /></TableCell></TableRow>
                  ) : (
                    <TableRow><TableCell colSpan={4} className="text-slate-500">{viewError ? "Couldn't load the invoice lines." : "No line items recorded for this invoice."}</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>

              <div className={`ml-auto w-full max-w-xs space-y-1 rounded-lg bg-slate-50 p-4 text-sm ${viewLinesPending ? "min-h-[6.875rem]" : ""}`}>
                {viewLineItems.length && !viewProblem ? (
                  <>
                    <VatTotals totals={viewTotals} vatEnabled={viewVat} className="space-y-1" />
                  </>
                ) : (
                  <div className="flex justify-between font-bold"><span>Invoice total</span><span>{currency(viewingInvoice.amount)}</span></div>
                )}
              </div>

              {viewProblem ? <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800">{viewProblem.message}</div> : null}
              {viewingInvoice.id ? <InvoiceDeliveryNoteFiles invoiceId={viewingInvoice.id} /> : null}
              {viewingInvoice.id && viewingInvoice.rawStatus === "draft" ? (
                <DraftInvoiceEditor
                  open={editingDraft}
                  invoice={{ ...viewingInvoice, id: viewingInvoice.id }}
                  lines={viewLineItems}
                  vat={{ vatEnabled: viewingInvoice.vatEnabled, carriageVat: viewingInvoice.carriageVat, registered: vat.registered, standardRate: vat.standardRate }}
                  defaultVat={vat.defaultChoice}
                  textLines={has073}
                  onClose={() => setEditingDraft(false)}
                  onSaved={() => { const savedId = viewingInvoice.id ?? null; setEditingDraft(false); void loadInvoices().then((loaded) => { if (loaded) setReopenId(savedId); else setViewingInvoice(null); }); }}
                />
              ) : null}
              {viewingInvoice.rawStatus !== "draft" ? (
                <InvoicePaymentsSection
                  invoice={viewingInvoice}
                  invoices={invoices}
                  payments={payments}
                  paymentsLoaded={paymentsLoaded}
                  paymentsError={paymentsError}
                  memberNames={memberNames}
                  isAdmin={isAdmin}
                  saving={saving}
                  onOpenPayment={openPayment}
                  onReverse={setReversing}
                />
              ) : null}
              {viewingInvoice.id && customerCredit({ status: viewingInvoice.rawStatus, total: viewingInvoice.amount, amount_paid: viewingInvoice.amountPaid, credited_amount: viewingInvoice.credited, refunded_amount: viewingInvoice.refunded, payment_unverified: viewingInvoice.paymentUnverified }) > 0 ? (
                <CustomerCreditPanel key={`credit-${viewingInvoice.id}-${viewingInvoice.credited}-${viewingInvoice.refunded}`} invoice={{ id: viewingInvoice.id, reference: viewingInvoice.reference, customer: viewingInvoice.customer }}
                  credit={customerCredit({ status: viewingInvoice.rawStatus, total: viewingInvoice.amount, amount_paid: viewingInvoice.amountPaid, credited_amount: viewingInvoice.credited, refunded_amount: viewingInvoice.refunded })}
                  isAdmin={isAdmin} onChanged={() => { void refreshCredits(viewingInvoice); void loadInvoices(); }} />
              ) : null}
              {viewingInvoice.id ? <InvoiceDeliveryNotes key={`dn-${viewingInvoice.id}`} invoiceId={viewingInvoice.id} jobId={viewingInvoice.jobId} /> : null}
              {viewingInvoice.rawStatus !== "draft" && viewingInvoice.id ? (
                <CreditNotesPanel key={viewingInvoice.id} invoice={{ id: viewingInvoice.id, reference: viewingInvoice.reference, customer: viewingInvoice.customer, vatEnabled: viewingInvoice.vatEnabled, rawStatus: viewingInvoice.rawStatus }} onChanged={() => { void refreshCredits(viewingInvoice); void loadInvoices(); }} />
              ) : null}
              {viewingInvoice.status === "unverified" ? (
                <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
                  <span className="mr-auto">Imported without payment details. Check your records: record each payment you find, then confirm the payments are complete (with none recorded, that it is still owed in full). Recording a payment does not settle that by itself. Until you confirm, it isn&apos;t counted as money owed or chased.</span>
                  {isAdmin ? <Button variant="outline" disabled={saving} onClick={() => { setConfirmNote(""); setConfirmFor(viewingInvoice); }}>Confirm Still Owed</Button> : null}
                  <Button className="bg-green-600 text-white hover:bg-green-700" disabled={saving} onClick={() => openPayment(viewingInvoice)}>Record payment</Button>
                </div>
              ) : null}
              {viewingInvoice.rawStatus === "draft" ? (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <p className="mr-auto text-sm text-slate-600">Draft: no number yet and not money owed. Issue it to give it a number; then it can be printed and sent.</p>
                  <Button variant="outline" disabled={saving} onClick={() => setDeleteDraftConfirm(viewingInvoice)}>Delete Draft</Button>
                  {viewingInvoice.id && !viewError && draftEditAvailable ? <Button variant="outline" disabled={saving || viewLinesPending} onClick={() => setEditingDraft(true)}>Edit Draft</Button> : null}
                  <Button variant={canIssueAndSend ? "outline" : "default"} className={canIssueAndSend ? "" : "bg-brand text-brand-ink hover:bg-brand-hover"} disabled={saving || Boolean(viewProblem)} onClick={() => { setIssueThenSend(false); setIssueConfirm(viewingInvoice); }}>Issue Invoice</Button>
                  {canIssueAndSend ? <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving || Boolean(viewProblem)} onClick={() => { setIssueThenSend(true); setIssueConfirm(viewingInvoice); }}>Issue &amp; send</Button> : null}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <p className="mr-auto text-sm text-slate-600">{isVoid(viewingInvoice.rawStatus) ? "Void: not owed." : isWrittenOff(viewingInvoice.rawStatus) ? "Written off: not owed." : viewingInvoice.sentAt ? `Sent ${fmtDateTime(viewingInvoice.sentAt)}` : "Not recorded as sent yet"}</p>
                  {has073 && viewingInvoice.id && voidOffered(viewingInvoice) ? <Button variant="outline" className="border-red-300 text-red-700 hover:bg-red-50" disabled={saving} onClick={() => setVoidFor(viewingInvoice)}>Void Invoice</Button> : null}
                  {canIssueAndSend && viewingInvoice.id && writeOffOffered(viewingInvoice) ? <Button variant="outline" className="border-red-300 text-red-700 hover:bg-red-50" disabled={saving} onClick={() => setWriteOffFor({ invoice: viewingInvoice, mode: "write_off" })}>Write off</Button> : null}
                  {canIssueAndSend && viewingInvoice.id && isWrittenOff(viewingInvoice.rawStatus) ? <Button variant="outline" disabled={saving} onClick={() => setWriteOffFor({ invoice: viewingInvoice, mode: "reverse" })}>Reverse write-off</Button> : null}
                  <Button variant="outline" disabled={Boolean(viewProblem)} onClick={() => void downloadInvoicePdf(viewingInvoice)}>Download PDF</Button>
                  {viewingInvoice.id && !DEMO_MODE && !isVoid(viewingInvoice.rawStatus) && providerConnected === false ? <Button variant="outline" disabled={saving || Boolean(viewProblem)} onClick={() => void sendInvoice(viewingInvoice, true)}>Email now</Button> : null}
                  {isVoid(viewingInvoice.rawStatus) ? null : <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving || Boolean(viewProblem)} onClick={() => void sendInvoice(viewingInvoice)}>{saving ? "Sending…" : "Send to Customer"}</Button>}
                </div>
              )}
            </div>
          ) : null}
        <ActivityPanel table="invoices" recordId={viewingInvoice?.id} className="mt-4" />
      {voidFor?.id ? (
        <VoidInvoiceDialog
          open
          invoice={{ id: voidFor.id, reference: voidFor.reference, customer: voidFor.customer }}
          onClose={() => setVoidFor(null)}
          onVoided={() => { const voidedId = voidFor.id ?? null; setVoidFor(null); void loadInvoices().then((loaded) => { if (loaded) setReopenId(voidedId); else setViewingInvoice(null); }); }}
        />
      ) : null}
      {writeOffFor?.invoice.id ? (
        <WriteOffInvoiceDialog
          open
          mode={writeOffFor.mode}
          invoice={{ id: writeOffFor.invoice.id, reference: writeOffFor.invoice.reference, customer: writeOffFor.invoice.customer }}
          onClose={() => setWriteOffFor(null)}
          onDone={() => { const doneId = writeOffFor.invoice.id ?? null; setWriteOffFor(null); void loadInvoices().then((loaded) => { if (loaded) setReopenId(doneId); else setViewingInvoice(null); }); }}
        />
      ) : null}
      <ConfirmDialog
        open={Boolean(deleteDraftConfirm)}
        title={`Delete this draft invoice for ${deleteDraftConfirm?.customer ?? "the customer"}?`}
        description="The draft has no invoice number yet. Deleting it removes it for good and it cannot be brought back."
        confirmLabel="Delete draft"
        cancelLabel="Keep draft"
        destructive
        busy={saving}
        onCancel={() => setDeleteDraftConfirm(null)}
        onConfirm={() => deleteDraftConfirm && void deleteDraftInvoice(deleteDraftConfirm)}
      />
        </DialogContent>
      </Dialog>
    </View>
    </RoleGate>
  );
}

