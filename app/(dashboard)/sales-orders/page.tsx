"use client";

/** Sales Orders route. The redesign receives the existing selection state, handlers, feature gate and dialogs.
 * PR 12: with an e-mail provider connected, a saved order's detail has "Send acknowledgement": it opens the in-app send box with the
 * order PDF attached (lib/email/sales-order-ack-email.ts); only the box's Send click sends. An order that changed since the list was loaded, or is made
 * out to another customer than it is linked to, is refused; saving its customer from Edit puts the link right (lib/customer-link.ts).
 * The Customer and Order date boxes (components/list-lookup) narrow the list and the Show counts; a change there unticks everything.
 * The orders show as soon as they are read, but can't be used until their jobs' states are in (lib/sales-orders/order-jobs.ts), which decide what
 * each order offers. A long list is drawn 100 at a time: totals, filters, ticks, exports and print work on every filtered order, drawn or not.
 * Show, Filters, the customer and dates are as they were left when a person comes back (lib/quotes/list-view.ts).
 * While a box is open over the rows they aren't drawn again unless something they show has changed (components/quotes/still-behind.tsx): `covered` names
 * every box this page opens, `watch` everything the rows show.
 * Bulk Convert, Despatch, Email, Download PDFs, Archive and Restore only touch orders that are ticked and still in the filtered list
 * (components/quotes/list-ticks.tsx). Despatch and Put back to open ask first (components/sales-orders/order-status-question.tsx) and only move
 * orders the database still allows (lib/sales-orders/despatch-status.ts). A saved customer PO is corrected in "Change customer PO"
 * (lib/sales-orders/change-customer-po.ts); Edit saves only an order nobody changed meanwhile (lib/sales-orders/save-order-edit.ts). "Email selected" (components/sales-orders/selected-order-actions.tsx) sends nothing before a person's Send click. */

import { ActivityPanel } from "@/components/activity-panel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";

import { FilterBar } from "@/components/filter-bar";
import { ArchiveButton, PhaseFilter } from "@/components/phase-filter";
import { phaseOf, type PhaseFilterValue, useArchive } from "@/lib/archive";
import { ColumnToggle } from "@/components/column-toggle";
import { DateWithMonth } from "@/components/date-with-month";
import { ListLookupBar } from "@/components/list-lookup";
import { ListToolbar, SUMMARY_PRINT_TITLE } from "@/components/list-toolbar";
import { type LookupOf, inLookup, lookupWords } from "@/lib/list-lookup";
import { ViewSwitcher } from "@/components/view-switcher";
import { useViewMode } from "@/lib/view-mode";
import { SalesOrdersRedesign } from "@/components/sales-orders/sales-orders-redesign";
import { ordersUnchanged } from "@/components/sales-orders/sales-order-email-queue";
import { CancelOrderDialog, type CancelRequest, CancelSalesOrderButton } from "@/components/jobs/cancel-order-dialog";
import { assertOrderNotClosed, OrderClosedError } from "@/lib/sales-orders/act-on-open-orders";
import { SelectedOrderActions } from "@/components/sales-orders/selected-order-actions";
import { type OrderStatusAsk, OrderStatusQuestion } from "@/components/sales-orders/order-status-question";
import { loadSalesOrderLines, type SalesOrderReadClient, salesOrderPdfLines } from "@/lib/sales-order-lines";
import { linkAfterEdit, linkedToAnother } from "@/lib/customer-link";
import { resolveCustomerAddress } from "@/lib/customers";
import { type SendEmailRequest, SendEmailDialog } from "@/components/email/send-email-button";
import { useEmailProviderConnected } from "@/lib/email/provider-connected";
import { SALES_ORDER_NEEDS_NUMBER, salesOrderAckRequest, salesOrderPdfNumbers } from "@/lib/email/sales-order-ack-email";
import { ArchiveTicked, useListTicks } from "@/components/quotes/list-ticks";
import { ListUntilFresh } from "@/components/quotes/list-until-fresh";
import { panelOnDemand, useWarm } from "@/components/ui/on-demand";
import { RowsInParts } from "@/components/ui/rows-in-parts";
import { ShowMoreRows } from "@/components/quotes/show-more";
import { StillBehind } from "@/components/quotes/still-behind";
import { useSalesListView } from "@/lib/quotes/list-view";
import { usePageOpen } from "@/lib/quotes/page-open";
import { clearSalesCache, readNewest, readSalesCache, SALES_PAGE_SIZE, SUPERSEDED, writeSalesCache } from "@/lib/quotes/sales-cache";
import { useUser } from "@/lib/use-user";
import { RoleGate } from "@/components/role-gate";
import { StatusBadge } from "@/components/status-badge";
import { salesOrderStatusKey } from "@/lib/status-colours";
import { Button } from "@/components/ui/button";
import { SelectBox } from "@/components/ui/select-box";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CustomerSelect } from "@/components/customer-select";
import { totalHours } from "@/lib/so-machines";
import { ukDateTime } from "@/lib/auto-booking";
import { quoteAcceptBlock } from "@/lib/quote-status";
import { changeCustomerPo } from "@/lib/sales-orders/change-customer-po";
import { dateAndNotesChange, saveOrderEdit } from "@/lib/sales-orders/save-order-edit";
import { despatchSalesOrders, despatchShortfall, reopenSalesOrder } from "@/lib/sales-orders/despatch-status";
import { canDespatch, canPutBackToOpen, editBlockedReason, isClosedOrder, isConverted, ordersToConvert, ordersToDespatch } from "@/lib/sales-order-convert";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { auditEvent } from "@/lib/audit";
import { requireCompanyProfile, useCompanyProfile } from "@/lib/company";
import { DEMO_MODE } from "@/lib/demo";
import { useDateFormat } from "@/lib/date-format-preference";
import { fmtDate, toDateInput } from "@/lib/dates";
import { downloadPdf, pdfBlob } from "@/lib/download-pdf";
import { friendlyError } from "@/lib/friendly-error";
import { esc } from "@/lib/html";
import { documentTotals, gbp } from "@/lib/money";
import { countPhases, SALES_ORDER_OPEN_CARD_NOTE, SALES_ORDER_OPEN_CARD_STATUSES, salesOrderCardCounts } from "@/lib/list-card-counts";
import { allocateNumber } from "@/lib/numbering";
import { orderTermsFromQuote, type QuoteLineRow } from "@/lib/order-from-quote";
import { databaseHas068 } from "@/lib/db-features";
import { openPrintPack } from "@/lib/print-pack";
import { exportSpreadsheet } from "@/lib/export-records";
import { SALES_ORDER_COLUMNS } from "@/lib/import-columns";
import { exportScopeTitle } from "@/lib/spreadsheet";
import { useColumnVisibility } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";
import { getCurrentOrganizationId } from "@/lib/supabase-business";
import { useSaving } from "@/lib/use-saving";
import { salesCreateErrorMessage } from "@/lib/sales-create-error";
import { type CreateAttemptKey, createSalesOrderWithIdempotency, requestIdForAttempt } from "@/lib/sales-create-idempotency";
import { ValidationError, parseOrThrow, salesOrderSaveSchema, userMessage } from "@/lib/validation/schemas";
import { companyVat, fromVatChoice, type VatChoice } from "@/lib/vat";
import { VatRateSelect, VatToggle } from "@/components/vat-controls";
import { VatTotals } from "@/components/vat-totals";
import { fetchAll, truncationNotice } from "@/lib/fetch-all";
import { type AcceptQuoteResult, awaitsCustomerPo, customerPoInput } from "@/lib/accept-quote";
import { jobHref } from "@/lib/job-link";
import { linkedRecordId } from "@/lib/record-link";
import { orderJobIds, ordersWithJobs, readOrderJobs } from "@/lib/sales-orders/order-jobs";
import type { SalesOrder } from "@/lib/sales-orders/sales-order-row";
import { useOrderPlan } from "@/lib/sales-orders/use-order-plan";

// Only an opened order needs these: their code comes on its own, once the list is in.
const ChangeCustomerPoDialog = panelOnDemand(() => import("@/components/sales-orders/change-customer-po-dialog").then((m) => m.ChangeCustomerPoDialog), { openWhen: ({ order }) => order !== null });
const SoMachinesDialog = panelOnDemand(() => import("@/components/so-machines-dialog").then((m) => m.SoMachinesDialog), { openWhen: ({ order }) => order !== null });
const SalesOrderLinesSection = panelOnDemand(() => import("@/components/sales-orders/sales-order-lines-section").then((m) => m.SalesOrderLinesSection), { height: "min-h-20" });
const LATER_PARTS = [ChangeCustomerPoDialog, SoMachinesDialog, SalesOrderLinesSection];

type AcceptedQuote = { id: string; ref: string; customer: string; total: number };

const currency = (value: number) => gbp(value, 2);

/** Demo mode only. JNR's real records are imported lazily so they never ship in the production bundle. */
async function loadDemoOrders(): Promise<SalesOrder[]> {
  const m = await import("@/lib/jnr-test-data");
  return m.JNR_TEST_SALES_ORDERS.map((order): SalesOrder => ({ ref: order.ref, customer: order.customer, date: order.orderDate, delivery: order.dueDate, value: order.value, vatEnabled: false, vat: "20", status: order.status, convertedJob: order.jobNo, quoteRef: order.quoteRef }));
}

const emptyForm: { quoteId: string; customer: string; customerPo: string; orderDate: string; deliveryDate: string; value: string; notes: string; vatOn: boolean | null; vat: VatChoice | null } = { quoteId: "", customer: "", customerPo: "", orderDate: "", deliveryDate: "", value: "", notes: "", vatOn: null, vat: null };

const keyOf = (order: SalesOrder) => order.id ?? order.ref;
/** What the Customer and date boxes look at (components/list-lookup). */
const lookupOf: LookupOf<SalesOrder> = { name: (order) => order.customer, date: (order) => order.date };
const ORDER_NOUN = { one: "sales order", many: "sales orders" };

export default function SalesOrdersPage() {
  const { isVisible } = useColumnVisibility("sales-orders");
  const dateFormat = useDateFormat();
  const { profile: userProfile, hiddenSections } = useUser();
  const orgId = userProfile?.organization_id ?? null;
  const cachedOnMount = supabase ? readSalesCache<SalesOrder[]>(orgId, "sales_orders") : null;
  // Cards / List / Table, remembered per person (lib/view-mode; styles in app/globals.css [data-view]).
  const [view, setView] = useViewMode("sales-orders", "table");
  const { profile: company } = useCompanyProfile();
  const vat = companyVat(company);
  const router = useRouter();
  const { saving, run } = useSaving();
  const [orders, setOrders] = useState<SalesOrder[]>(() => cachedOnMount ?? []);
  const [loading, setLoading] = useState(() => !cachedOnMount);
  // The rows on screen are cached ones: shown, but not usable (ListUntilFresh) until a fresh read lands.
  const [updating, setUpdating] = useState(() => Boolean(cachedOnMount));
  /** Called as soon as a change is saved: the cached lists it may affect go, and a read already running asks again (lib/quotes/sales-cache). */
  const listsChanged = () => clearSalesCache(orgId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { phase, setPhase, jumpToPhase, filters, setFilters, jumpToFilters, lookup, setLookup, limit, setLimit } = useSalesListView<PhaseFilterValue>({ profile: userProfile, page: "sales_orders", firstPhase: "open" });
  useWarm(!loading && !updating, LATER_PARTS);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [selected, setSelected] = useState<SalesOrder | null>(null);
  const connected = useEmailProviderConnected() === true;
  const [emailRequest, setEmailRequest] = useState<SendEmailRequest | null>(null);
  const [editing, setEditing] = useState<SalesOrder | null>(null);
  const [editDraft, setEditDraft] = useState<{ customer: string; date: string; delivery: string; value: string; vatOn: boolean; vat: VatChoice; notes: string }>({ customer: "", date: "", delivery: "", value: "", vatOn: false, vat: "20", notes: "" });
  const [newOpen, setNewOpen] = useState(false);
  const createAttemptRef = useRef<CreateAttemptKey | null>(null);
  const [form, setForm] = useState({ ...emptyForm, orderDate: toDateInput(new Date()) });
  const [quoteLink, setQuoteLink] = useState<{ state: "none" | "loading" | "ready" | "error"; quoteId?: string; message?: string }>({ state: "none" });
  // New order: VAT follows the company settings until changed on the form.
  const formVatOn = vat.registered && (form.vatOn ?? true);
  const formVatChoice = form.vat ?? vat.defaultChoice;
  const [acceptedQuotes, setAcceptedQuotes] = useState<AcceptedQuote[]>([]);
  // The machines planned on the opened order's lines (migration 043): "Mill 6 h, Lathe 2.5 h", edited in a dialog.
  const [machinesOrder, setMachinesOrder] = useState<SalesOrder | null>(null);
  const [plansChanged, setPlansChanged] = useState(0);
  const plan = useOrderPlan(selected?.id, plansChanged);
  const [quotesError, setQuotesError] = useState<string | null>(null);
  // "Add customer PO" (migration 058): the order, and what is typed.
  const [poOrder, setPoOrder] = useState<SalesOrder | null>(null);
  const [poDraft, setPoDraft] = useState("");
  // "Change customer PO": the order whose saved number is being corrected.
  const [changePo, setChangePo] = useState<SalesOrder | null>(null);
  // Despatch and Put back to open: the question, with the orders as they were when it was opened.
  const [statusAsk, setStatusAsk] = useState<OrderStatusAsk | null>(null);
  /** Cancel order or Put back was pressed: one box for the whole page. */
  const [cancelRequest, setCancelRequest] = useState<CancelRequest | null>(null);

  // Open / Done / Archived (lib/archive, migration 028): finished records move out of the way; nothing is deleted.
  const archive = useArchive("sales_orders");
  // An order waiting for its customer PO (058: accepted with none, so converted at once when the setting is automatic) stays Open
  // until the PO is added: that is still to do here.
  const phaseFor = useCallback((order: (typeof orders)[number]) => phaseOf({ final: ["despatched", "converted", "closed"].includes(order.status) && !awaitsCustomerPo(order), finalDate: order.delivery || order.date }, order.id ? archive.manual.get(String(order.id)) : undefined, archive.months), [archive.manual, archive.months]);
  // A change of the customer or order dates picked unticks everything, so nothing hidden is acted on.
  const phaseCounts = useMemo(() => countPhases(inLookup(orders, lookup, lookupOf), phaseFor), [lookup, orders, phaseFor]);
  const matching = useMemo(() => orders.filter((order) => (phase === "all" || phaseFor(order) === phase) && (filters.has("all") || filters.has(order.status))), [filters, orders, phase, phaseFor]);
  const visible = useMemo(() => inLookup(matching, lookup, lookupOf), [lookup, matching]);
  const drawn = useMemo(() => (visible.length > limit ? visible.slice(0, limit) : visible), [limit, visible]);
  const ticks = useListTicks({ visible, drawn, keyOf, ticked: selectedKeys, setTicked: setSelectedKeys, hiddenKeptIn: "exports and print" });
  // The Open card is the Open tab's count without Converted orders (they are already jobs); its click shows exactly those.
  const counts = useMemo(() => salesOrderCardCounts(orders, phaseFor), [orders, phaseFor]);

  const pageOpen = usePageOpen();
  const loadOrders = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true;
    if (!silent) setLoading(true);
    setLoadError(null);
    try {
      if (!supabase) throw new Error("Supabase is not configured.");
      // An answer already out of date when it lands is not used (readNewest).
      const read = await readNewest("sales_orders", async (ticket) => {
        const { rows, truncated } = await fetchAll((from, to) => supabase!.from("sales_orders").select("*").order("order_date", { ascending: false }).order("id").range(from, to));
        const jobIds = orderJobIds(rows);
        if (jobIds.length && !silent && ticket.newest() && pageOpen.current) {
          // Shown, but not usable: what an order offers depends on its job, which is read next.
          setOrders(ordersWithJobs(rows));
          setUpdating(true);
          setLoading(false);
        }
        // The job number (J-####) of converted orders rather than the job's UUID, and whether that job is cancelled or complete.
        return { rows, truncated, jobs: await readOrderJobs(supabase!, jobIds) };
      }, pageOpen);
      if (read === SUPERSEDED) return; // the newer read fills the list and ends the loading state
      const { rows, truncated, jobs } = read;
      if (truncated) toast.warning(truncationNotice(rows.length));
      // Trust the database, including an empty result.
      const next = ordersWithJobs(rows, jobs);
      setOrders(next);
      writeSalesCache(orgId, "sales_orders", next);
    } catch (err) {
      clearSalesCache(orgId);
      setLoadError(friendlyError(err, "Couldn't load sales orders."));
      setOrders(DEMO_MODE ? await loadDemoOrders() : []);
    }
    setUpdating(false);
    setLoading(false);
  }, [orgId, pageOpen]);

  useEffect(() => {
    const cached = supabase ? readSalesCache<SalesOrder[]>(orgId, "sales_orders") : null;
    if (cached) {
      setOrders(cached);
      setLoading(false);
      setUpdating(true);
      void loadOrders({ silent: true });
    } else {
      void loadOrders();
    }
  }, [loadOrders, orgId]);

  // /sales-orders?order=<id> (quick search, lib/record-link salesOrderHref): open that order once a fresh list has loaded, whatever the filters show.
  useEffect(() => {
    if (loading || updating || loadError) return;
    const id = linkedRecordId(window.location.search, "order");
    if (!id) return;
    window.history.replaceState(null, "", window.location.pathname);
    const found = orders.find((order) => order.id === id);
    if (found) setSelected(found);
    else toast.info("That sales order isn't in your list any more.");
  }, [loadError, loading, orders, updating]);

  // Accepted quotes for the New Sales Order picker.
  useEffect(() => {
    if (!newOpen || !supabase) return;
    let cancelled = false;
    setQuotesError(null);
    supabase.from("quotes").select("id, quote_ref, customer, total_value").eq("status", "accepted").order("created_at", { ascending: false }).limit(200)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) { console.error(error); setQuotesError("Couldn't load accepted quotes. You can still enter the order by hand."); return; }
        setAcceptedQuotes((data ?? []).map((row) => ({ id: String(row.id), ref: String(row.quote_ref || ""), customer: String(row.customer || ""), total: Number(row.total_value || 0) })));
      });
    return () => { cancelled = true; };
  }, [newOpen]);

  /**
   * Linking an accepted quote (audit R2, R3): the previous quote's value and VAT are cleared at once, and a linked
   * order can't be saved until this quote's lines have loaded. Value (net) and VAT setting come from the quote when
   * one order can hold them exactly; otherwise linking is refused (lib/order-from-quote). No quote: entered by hand.
   */
  async function pickQuote(quoteId: string) {
    const quote = acceptedQuotes.find((item) => item.id === quoteId);
    setForm((current) => ({ ...current, quoteId, customer: quote?.customer ?? current.customer, ...(quoteId !== current.quoteId ? { value: "", vatOn: null, vat: null } : {}) }));
    if (!quoteId) return setQuoteLink({ state: "none" });
    setQuoteLink({ state: "loading", quoteId });
    const fail = (message: string) => setQuoteLink((current) => (current.quoteId === quoteId ? { state: "error", quoteId, message } : current));
    if (!quote || !supabase) return fail("Couldn't load that quote. Choose it again or enter the order by hand.");
    // declined (068): lines the customer's PO didn't cover; before 068 there is no such column and every line is ordered.
    const lineColumns: string = `quantity, unit_price, vat_pct, vat_exempt${await databaseHas068() ? ", declined" : ""}`;
    const [{ data: head, error: headError }, { data: lines, error: linesError }] = await Promise.all([
      supabase.from("quotes").select("vat_enabled, total_value").eq("id", quote.id).maybeSingle(),
      supabase.from("quote_line_items").select(lineColumns).eq("quote_id", quote.id),
    ]);
    if (headError || linesError || !head) return fail("Couldn't load that quote's lines. Choose it again, or choose \"No linked quote\" and enter the order by hand.");
    const terms = orderTermsFromQuote(head, (lines ?? []) as unknown as QuoteLineRow[], vat.registered);
    if (!terms.ok) return fail(terms.reason);
    setForm((current) => (current.quoteId === quoteId ? { ...current, value: String(terms.value), vatOn: terms.vatOn, vat: terms.vat } : current));
    setQuoteLink((current) => (current.quoteId === quoteId ? { state: "ready", quoteId } : current));
  }

  async function createOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const quote = acceptedQuotes.find((item) => item.id === form.quoteId);
        if (form.quoteId && (quoteLink.quoteId !== form.quoteId || quoteLink.state !== "ready")) {
          throw new ValidationError(quoteLink.state === "error" && quoteLink.message ? quoteLink.message : "Wait for the quote's lines to load before saving.");
        }
        const input = parseOrThrow(salesOrderSaveSchema, {
          customer: form.customer,
          customerPo: form.customerPo,
          quoteRef: quote?.ref ?? "",
          orderDate: form.orderDate,
          deliveryDate: form.deliveryDate,
          totalValue: form.value.trim() === "" ? Number.NaN : Number(form.value),
        });
        if (quote) {
          const zeroQuote = quoteAcceptBlock(quote.total);
          if (zeroQuote) throw new ValidationError(zeroQuote);
          // From an accepted quote: the one path that makes a quote's order (accept_quote, migration 058). The database works out the
          // same value and VAT shown here, keeps one order per quote (an order it already has is returned), and makes its job when the
          // company's setting is automatic.
          const { data, error } = await supabase.rpc("accept_quote", { p_quote: quote.id, p_customer_po: customerPoInput(input.customerPo), p_delivery_date: input.deliveryDate || null });
          if (error) throw error;
          listsChanged();
          const result = data as AcceptQuoteResult;
          if (!result.so_id) throw new ValidationError(result.reason ?? "No sales order could be made from that quote. Choose \"No linked quote\" and enter the order by hand.");
          if (result.so_created) {
            // What the order form adds to what the quote gives: the order date when it isn't today, and the notes.
            const extra: Record<string, unknown> = {};
            if (input.orderDate !== toDateInput(new Date())) extra.order_date = input.orderDate;
            if (form.notes.trim()) extra.notes = form.notes.trim();
            if (Object.keys(extra).length) {
              const { error: extraError } = await supabase.from("sales_orders").update(extra).eq("id", result.so_id);
              listsChanged();
              if (extraError) toast.error(`Sales order ${result.so_number} was created, but its ${Object.keys(extra).map((key) => key.replace("_", " ")).join(" and ")} weren't saved. Edit the order to add them.`);
            }
            toast.success(result.job_no ? `Sales order ${result.so_number} created and job ${result.job_no} made, not started` : `Sales order ${result.so_number} created`);
            if (result.job_reason) toast.warning(result.job_reason);
          } else {
            toast.info(`${quote.ref} already has sales order ${result.so_number}${result.job_no ? ` (job ${result.job_no})` : ""}. Nothing new was made.`);
          }
          setForm({ ...emptyForm, orderDate: toDateInput(new Date()) });
          setQuoteLink({ state: "none" });
          setNewOpen(false);
          void loadOrders();
          return;
        }
        const organizationId = await getCurrentOrganizationId();
        const orderHeader = {
          customer: input.customer,
          // No linked quote (an order from a quote is made by accept_quote above).
          quote_id: null,
          quote_ref: null,
          order_date: input.orderDate,
          delivery_date: input.deliveryDate || null,
          total_value: input.totalValue,
          vat_enabled: formVatOn,
          vat_pct: fromVatChoice(formVatChoice).vatPct,
          vat_exempt: fromVatChoice(formVatChoice).vatExempt,
          status: "open",
          notes: form.notes.trim() || null,
        };
        const attempt = requestIdForAttempt(createAttemptRef.current, JSON.stringify({ customerPo: input.customerPo, orderHeader }));
        createAttemptRef.current = attempt;
        // The order is referenced by the customer's own PO number; with none yet, a provisional SO-#### number (the PO is added later).
        const identity = await createSalesOrderWithIdempotency(supabase, {
          requestId: attempt.requestId,
          organizationId,
          customerPo: input.customerPo,
          header: orderHeader,
          allocateOrderRef: () => allocateNumber("SO"),
        });
        createAttemptRef.current = null;
        listsChanged();
        void auditEvent({ action: "CREATE", entityTable: "sales_orders", entityId: identity.soNumber });
        toast.success(`Sales order ${identity.soNumber} created${identity.customerPo ? "" : ". Add the customer PO when it arrives."}`);
        // Reset and close only after a successful save.
        setForm({ ...emptyForm, orderDate: toDateInput(new Date()) });
        setQuoteLink({ state: "none" });
        setNewOpen(false);
        void loadOrders();
      } catch (err) {
        toast.error(salesCreateErrorMessage(err, "sales order"));
      }
    });
  }

  /**
   * The customer's PO, once it arrives (set_sales_order_customer_po, migration 058): the order's reference follows it when it was
   * provisional, and its unfinished job's worksheet gets the same PO.
   */
  async function saveCustomerPo() {
    const order = poOrder;
    if (!order?.id) return;
    await run(async () => {
      try {
        const po = customerPoInput(poDraft);
        if (!po) throw new ValidationError("Enter the customer's order number");
        if (!supabase) throw new Error("Supabase is not configured.");
        const { data, error } = await supabase.rpc("set_sales_order_customer_po", { p_order: order.id, p_customer_po: po });
        if (error) throw error;
        listsChanged();
        const result = data as { so_number: string; customer_po: string; job_no: string | null; job_updated: boolean };
        // As the list reads the saved row (toSalesOrder), so the order isn't taken for one that changed since.
        const now = { ref: result.customer_po, soNumber: result.so_number, customerPo: result.customer_po };
        setOrders((current) => current.map((item) => keyOf(item) === keyOf(order) ? { ...item, ...now } : item));
        setSelected((current) => current && keyOf(current) === keyOf(order) ? { ...current, ...now } : current);
        setPoOrder(null);
        setPoDraft("");
        // With its PO, a converted order is finished: it moves to Done, so show it there (as Despatch does).
        const moved = phaseFor({ ...order, ref: result.so_number, customerPo: result.customer_po });
        if (phase !== "all" && moved !== phase) jumpToPhase(moved);
        toast.success(`Customer PO ${result.customer_po} added${result.job_updated && result.job_no ? `; job ${result.job_no} has it too` : result.job_no ? `; job ${result.job_no} is finished and keeps the PO it was made with` : ""}`);
      } catch (err) {
        toast.error(userMessage(err, "Could not save the customer PO"));
      }
    });
  }

  /** Corrects a saved customer PO, with its quote, unfinished job and draft invoices (lib/sales-orders/change-customer-po). */
  async function saveChangedPo(order: SalesOrder, po: string) {
    await run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const { changed, now, said, warnings } = await changeCustomerPo(supabase, order, po, !hiddenSections.includes("invoices"));
        setOrders((current) => current.map((item) => keyOf(item) === keyOf(order) ? { ...item, ...now } : item));
        setSelected((current) => current && keyOf(current) === keyOf(order) ? { ...current, ...now } : current);
        setChangePo(null);
        if (changed) toast.success(said);
        else toast.info(said);
        for (const warning of warnings) toast.warning(warning, { duration: 15_000 });
      } catch (err) {
        toast.error(userMessage(err, "Could not save the customer PO"));
      } finally {
        listsChanged();
      }
    });
  }

  function startEdit(order: SalesOrder) {
    // A converted order's value and VAT are its job's (088): Edit is disabled for it; this stops any other way in.
    const blocked = editBlockedReason(order);
    if (blocked) {
      toast.error(blocked);
      return;
    }
    setEditDraft({ customer: order.customer, date: order.date, notes: order.notes ?? "", delivery: toDateInput(order.delivery), value: String(order.value), vatOn: order.vatEnabled && vat.registered, vat: order.vat });
    setEditing(order);
  }

  async function saveEdit() {
    const order = editing;
    if (!order) return;
    // Refused before anything is written: the order may have been converted since the dialog opened (the database refuses too, 088).
    const blocked = editBlockedReason(orders.find((item) => keyOf(item) === keyOf(order)) ?? order);
    if (blocked) {
      toast.error(blocked);
      setEditing(null);
      return;
    }
    await run(async () => {
      try {
        const input = parseOrThrow(salesOrderSaveSchema, {
          customer: editDraft.customer,
          customerPo: order.ref,
          quoteRef: "",
          orderDate: editDraft.date,
          deliveryDate: editDraft.delivery,
          totalValue: editDraft.value.trim() === "" ? Number.NaN : Number(editDraft.value),
        });
        const link = await linkAfterEdit(input.customer, order.customerId, order.customer);
        const extra = dateAndNotesChange(order, input.orderDate, editDraft.notes);
        if (order.id && supabase) {
          await saveOrderEdit(supabase, { ...order, id: order.id }, { customer: input.customer, ...link.columns, ...extra.columns, delivery_date: input.deliveryDate || null, total_value: input.totalValue,
            vat_enabled: editDraft.vatOn && vat.registered, vat_pct: fromVatChoice(editDraft.vat).vatPct, vat_exempt: fromVatChoice(editDraft.vat).vatExempt });
          listsChanged();
        } else if (!DEMO_MODE) throw new Error("Supabase is not configured.");
        const patch: Partial<SalesOrder> = { customer: input.customer, ...link.patch, ...extra.patch, delivery: input.deliveryDate, value: input.totalValue, vatEnabled: editDraft.vatOn && vat.registered, vat: editDraft.vat };
        setOrders((current) => current.map((item) => keyOf(item) === keyOf(order) ? { ...item, ...patch } : item));
        void auditEvent({ action: "UPDATE", entityTable: "sales_orders", entityId: order.id ?? order.ref, newData: { customer: input.customer, ...link.columns, ...extra.columns, delivery_date: input.deliveryDate, total_value: input.totalValue } });
        setEditing(null);
        toast.success(`${order.ref} updated`);
      } catch (err) {
        toast.error(userMessage(err, "Could not update the sales order"));
      }
    });
  }

  /**
   * Converts one order to its job in a single database transaction (convert_sales_order): exactly one job per order;
   * an order that already has a job gets that job back. One cancelled or closed since this list was read is refused. Throws on failure.
   */
  async function convertOne(order: SalesOrder): Promise<{ jobId: string; jobNo: string; created: boolean; carried: string }> {
    if (!supabase || !order.id) throw new ValidationError("This sales order must be saved in the database before it can be converted.");
    await assertOrderNotClosed(supabase, order.id);
    const { data, error } = await supabase.rpc("convert_sales_order", { p_order: order.id });
    if (error) throw error;
    listsChanged();
    const result = data as { job_id: string; job_no: string; created: boolean };
    // The machines planned on the order's lines, now on the job (043): "carried 2 machines (7.5 h)", read from the job's plan.
    let carried = "";
    if (result.created) {
      const { data: links } = await supabase.from("job_machines").select("estimated_hours, booking_id").eq("job_id", result.job_id);
      if (links?.length) carried = `; carried ${links.length} machine${links.length === 1 ? "" : "s"} (${totalHours(links.map((l) => ({ hours: Number(l.estimated_hours) })))} h)`;
      // 061: each carried machine is booked at its next free slot. A database before 061 books none (nothing is added then).
      const bookingIds = (links ?? []).map((l) => l.booking_id as string | null).filter((id): id is string => Boolean(id));
      if (bookingIds.length) {
        const { data: booked } = await supabase.from("machine_bookings").select("start_at").in("id", bookingIds).order("start_at").limit(1);
        if (booked?.[0]?.start_at) carried += `; booked on the schedule from ${ukDateTime(String(booked[0].start_at))}`;
      }
    }
    setOrders((current) => current.map((item) => keyOf(item) === keyOf(order)
      ? { ...item, status: result.created ? "converted" : item.status, convertedJob: result.job_no || "Linked" }
      : item));
    if (result.created) void auditEvent({ action: "CONVERT_TO_JOB", entityTable: "sales_orders", entityId: order.id, newData: { order: order.ref, job: result.job_no } });
    return { jobId: result.job_id, jobNo: result.job_no, created: result.created, carried };
  }

  /** Something on screen turned out to be out of date: the list is read again, and nothing old stays open or ticked. */
  async function readAgain() {
    listsChanged();
    setSelectedKeys([]);
    setSelected(null);
    await loadOrders({ silent: true });
  }

  async function convertOrders(targets: SalesOrder[]) {
    if (!targets.length) {
      toast.error("Select at least one sales order first.");
      return;
    }
    await run(async () => {
      let lastJob = "";
      let lastJobId = "";
      let stale = false;
      // One at a time so each job gets its own number.
      for (const order of targets) {
        try {
          const result = await convertOne(order);
          lastJob = result.jobNo;
          lastJobId = result.jobId;
          if (result.created) toast.success(`Job ${lastJob} created from sales order ${order.ref}${result.carried}`);
          else toast.info(`${order.ref} was already converted to job ${lastJob}`);
        } catch (err) {
          if (err instanceof OrderClosedError) stale = true;
          toast.error(`${order.ref}: ${userMessage(err, "Could not convert this sales order.")}`);
        }
      }
      if (lastJob) {
        setSelectedKeys([]);
        setSelected(null);
        router.push(jobHref({ id: lastJobId, job_no: lastJob }));
      } else if (stale) await readAgain();
    });
  }

  /** Opens the question; markDespatched saves. `ticked`: how many were ticked, to say how many are left out. */
  function despatchOrders(targets: SalesOrder[], ticked = targets.length) {
    if (!targets.length) {
      toast.error("Select at least one sales order first.");
      return;
    }
    setStatusAsk({ to: "despatched", orders: targets, leftOut: ticked - targets.length });
  }

  /** Only what the database confirmed is counted, shown and unticked; the rest are named. */
  async function markDespatched(targets: SalesOrder[]) {
    await run(async () => {
      try {
        if (!supabase && !DEMO_MODE) throw new Error("Supabase is not configured.");
        const ids = targets.flatMap((order) => (order.id ? [order.id] : []));
        const { saved, failure } = supabase ? await despatchSalesOrders(supabase, ids) : { saved: [], failure: null };
        // A sample order has no id and is only moved on screen.
        const done = targets.filter((order) => (order.id ? saved.includes(order.id) : DEMO_MODE));
        const keys = done.map(keyOf);
        const missed = targets.filter((order) => !keys.includes(keyOf(order))).map((order) => order.ref);
        setStatusAsk(null);
        if (done.length) {
          setOrders((current) => current.map((order) => keys.includes(keyOf(order)) ? { ...order, status: "despatched" } : order));
          void auditEvent({ action: "DESPATCH", entityTable: "sales_orders", metadata: { refs: done.map((order) => order.ref) } });
          setSelectedKeys((current) => current.filter((key) => !keys.includes(key)));
          setSelected(null);
          jumpToFilters(new Set(["despatched"]));
          jumpToPhase("done"); // it moved to Done: show it there
        }
        if (!missed.length) return void toast.success(`${done.length} sales order(s) moved to Despatched`);
        if (failure) console.error(failure);
        setSelected(null); // the copy in the detail box is out of date
        toast.error(despatchShortfall(done.length, missed, Boolean(failure)));
        void loadOrders({ silent: true });
      } catch (err) {
        toast.error(userMessage(err, "Could not despatch sales order"));
      } finally {
        listsChanged();
      }
    });
  }

  async function putBackToOpen(order: SalesOrder) {
    await run(async () => {
      try {
        if (!supabase || !order.id) throw new Error("Supabase is not configured.");
        const reopened = await reopenSalesOrder(supabase, order.id);
        setStatusAsk(null);
        if (!reopened) {
          toast.error(`${order.ref} wasn't put back to open, because it had changed. Refresh and check.`);
          void loadOrders({ silent: true });
          return;
        }
        const now = { ...order, status: "open" };
        setOrders((current) => current.map((item) => keyOf(item) === keyOf(order) ? { ...item, status: "open" } : item));
        void auditEvent({ action: "UPDATE", entityTable: "sales_orders", entityId: order.id, newData: { status: "open" } });
        setSelected(null);
        const archived = phaseFor(now) === "archived";
        if (!archived) {
          setFilters(new Set(["all"]));
          setPhase("open"); // it moved to Open: show it there
        }
        toast.success(`${order.ref} is open again.${archived ? " It is still archived." : ""}`);
      } catch (err) {
        toast.error(userMessage(err, "Could not put the sales order back to open"));
      } finally {
        listsChanged();
      }
    });
  }

  const ticked = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const selectedOrders = useMemo(() => orders.filter((order) => ticked.has(keyOf(order))), [orders, ticked]);
  // CSV / Excel: the selected orders if any, otherwise every order in the current filter; the import column spec.
  const exportScope = selectedOrders.length ? selectedOrders : visible;
  const scopeTitle = exportScopeTitle("sales order", selectedOrders.length, visible.length);

  function printSelected() {
    if (!selectedOrders.length) {
      toast.error("Select at least one sales order to print.");
      return;
    }
    if (!company) {
      toast.error("Company details aren't set up. An admin can add them in Settings.");
      return;
    }
    const opened = openPrintPack(`${company.name} Sales Order Pack`, selectedOrders.map((order) => `<section><h2>${esc(order.ref)}</h2><table><tr><th>Customer</th><td>${esc(order.customer)}</td></tr><tr><th>Order Date</th><td>${esc(fmtDate(order.date))}</td></tr><tr><th>Delivery</th><td>${esc(fmtDate(order.delivery))}</td></tr><tr><th>Value</th><td>${esc(currency(order.value))}</td></tr><tr><th>Status</th><td>${esc(order.status)}</td></tr></table></section>`), "sales_orders");
    if (!opened) {
      toast.error("Allow pop-ups to print.");
      return;
    }
    toast.success(`Preparing ${selectedOrders.length} sales order print pack`);
  }

  /** The order's PDF element: the same document for Download PDF and the acknowledgement e-mail. */
  async function salesOrderPdfElement(order: SalesOrder) {
    const [profile, billTo, storedLines] = await Promise.all([
      requireCompanyProfile(),
      resolveCustomerAddress(order.customer),
      supabase && order.id
        ? loadSalesOrderLines(supabase as unknown as SalesOrderReadClient, { id: order.id, quoteId: order.quoteId, value: order.value })
        : Promise.resolve([]),
    ]);
    // The PDF code is loaded when a PDF is made, not with the page.
    const { SalesOrderPDF } = await import("@/components/pdf/SalesOrderPDF");
    return (
      <SalesOrderPDF
        data={{
          // Ours as the document number, theirs as "Your Order No." (only when there is one): `ref` is their PO once it arrives.
          ...salesOrderPdfNumbers(order),
          date: fmtDate(order.date),
          deliveryDate: fmtDate(order.delivery),
          quoteRef: order.quoteRef,
          billTo,
          lineItems: salesOrderPdfLines({ ref: order.ref, value: order.value, ...fromVatChoice(order.vat) }, storedLines),
          vatEnabled: order.vatEnabled,
          company: profile,
        }}
      />
    );
  }

  async function downloadSalesOrderPdf(order: SalesOrder) {
    await downloadPdf(() => salesOrderPdfElement(order), `sales-order-${order.ref}.pdf`, { entityTable: "sales_orders", entityId: order.ref });
  }

  /** Opens the send box only (the customer on file when exactly one customer has this name); its own Send click sends. */
  async function sendAcknowledgement(order: SalesOrder) {
    if (!supabase || !order.id) return;
    // Our SO number or nothing: the customer's PO (what `ref` shows once it arrives) is never sent as "our sales order".
    if (!order.soNumber) return void toast.error(SALES_ORDER_NEEDS_NUMBER);
    try {
      const unchanged = (await ordersUnchanged([order])).get(order.id);
      const wrongCustomer = await linkedToAnother({ ref: order.soNumber, customer: order.customer, customerId: order.customerId });
      if (wrongCustomer) return void toast.error(wrongCustomer);
      // The linked customer when the order has one; else the customer on file when exactly one has this name.
      const { data: matches } = order.customerId
        ? await supabase.from("customers").select("email").eq("id", order.customerId).limit(1)
        : await supabase.from("customers").select("email").eq("name", order.customer).limit(2);
      // `ref` shows the customer's PO once it arrives; the e-mail and the PDF's file name use our SO number (theirs is named as theirs).
      setEmailRequest(salesOrderAckRequest({
        orderId: order.id, ref: order.soNumber, customer: order.customer, customerPo: order.customerPo, delivery: fmtDate(order.delivery), companyName: (await requireCompanyProfile()).name,
        to: matches?.length === 1 ? (matches[0].email as string | null) : null, buildPdf: async () => pdfBlob(await salesOrderPdfElement(order)),
        unchanged,
      }));
    } catch (err) {
      toast.error(userMessage(err, "Couldn't open the e-mail. Try again."));
    }
  }

  const newOrder = (
    <>
      <Dialog open={newOpen} onOpenChange={setNewOpen}>
            <DialogTrigger asChild><Button className="min-h-11 bg-brand text-brand-ink hover:bg-brand-hover"><Plus className="size-4" /> New sales order</Button></DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>New Sales Order</DialogTitle><DialogDescription>Create from an accepted quote, or enter the customer&apos;s order by hand.</DialogDescription></DialogHeader>
              <form onSubmit={createOrder} className="grid gap-3">
                <label className="grid gap-1 text-xs text-slate-500">Accepted quote (optional)
                  <select value={form.quoteId} onChange={(event) => void pickQuote(event.target.value)} className="h-11 rounded-lg border px-3 text-sm text-slate-950">
                    <option value="">{acceptedQuotes.length ? "No linked quote" : "No accepted quotes"}</option>
                    {acceptedQuotes.map((quote) => <option key={quote.id} value={quote.id}>{quote.ref} - {quote.customer}</option>)}
                  </select>
                </label>
                {quotesError ? <p className="text-sm text-amber-700">{quotesError}</p> : null}
                {form.quoteId && quoteLink.state === "loading" ? <p className="text-sm text-slate-500" role="status">Loading the quote&apos;s lines...</p> : null}
                {form.quoteId && quoteLink.state === "error" ? <p className="text-sm text-red-700" role="alert">{quoteLink.message}</p> : null}
                <CustomerSelect name="customer" required value={form.customer} onValueChange={(customer) => setForm((current) => ({ ...current, customer }))} />
                <label className="grid gap-1 text-xs text-slate-500">Customer PO (optional)
                  <Input placeholder="Customer order number (their PO)" maxLength={100} value={form.customerPo} onChange={(event) => setForm((current) => ({ ...current, customerPo: event.target.value }))} />
                  <span>Not received yet? Leave it empty: the order gets a provisional number and you add the PO later.</span>
                </label>
                <div className="grid gap-3 md:grid-cols-2">
                  <label className="grid gap-1 text-xs text-slate-500">Order date<Input type="date" required value={form.orderDate} onChange={(event) => setForm((current) => ({ ...current, orderDate: event.target.value }))} /></label>
                  <label className="grid gap-1 text-xs text-slate-500">Delivery date<Input type="date" value={form.deliveryDate} onChange={(event) => setForm((current) => ({ ...current, deliveryDate: event.target.value }))} /></label>
                </div>
                <label className="grid gap-1 text-xs text-slate-500">Order value (ex VAT)<Input type="number" step="0.01" min="0" inputMode="decimal" placeholder="0.00" required value={form.value} onChange={(event) => setForm((current) => ({ ...current, value: event.target.value }))} /></label>
                <div className="flex flex-wrap items-center gap-4">
                  <VatToggle registered={vat.registered} checked={formVatOn} onChange={(checked) => setForm((current) => ({ ...current, vatOn: checked }))} />
                  {vat.registered ? <VatRateSelect value={formVatChoice} disabled={!formVatOn} onChange={(choice) => setForm((current) => ({ ...current, vat: choice }))} /> : null}
                </div>
                <VatTotals totals={documentTotals([{ quantity: 1, unitPrice: Number(form.value) || 0, ...fromVatChoice(formVatChoice) }], 0, { vatEnabled: formVatOn, standardRate: vat.standardRate })} vatEnabled={formVatOn} totalLabel="Order total" />
                <Textarea placeholder="Notes" maxLength={2000} value={form.notes} onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} />
                <Button type="submit" disabled={saving || (Boolean(form.quoteId) && quoteLink.state !== "ready")} className="bg-brand text-brand-ink">{saving ? "Saving…" : "Save Sales Order"}</Button>
              </form>
            </DialogContent>
          </Dialog>
    </>
  );
  const listControls = (
    <>
      <><PhaseFilter value={phase} onChange={setPhase} counts={phaseCounts} />
        <FilterBar activeValues={[...filters]} options={[{ label: "All", value: "all" }, { label: "Open", value: "open" }, { label: "Confirmed", value: "confirmed" }, { label: "In Production", value: "in_production" }, { label: "Despatched", value: "despatched" }, { label: "Converted", value: "converted" }, { label: "Closed", value: "closed" }]} onChange={setFilters} /></>
        <ListLookupBar who="Customer" dateLabel="Order date" all={orders} matching={matching} of={lookupOf} value={lookup} onChange={(picked) => { setLookup(picked); ticks.clear(); }} />
        <ListToolbar
          {...ticks.toolbar}
          onPrint={printSelected}
          printDisabled={!selectedKeys.length}
          printTitle={selectedKeys.length ? SUMMARY_PRINT_TITLE : "Select at least one sales order"}
          exports={[
            { label: "CSV", title: scopeTitle, onSelect: () => void exportSpreadsheet("csv", "Sales Orders", SALES_ORDER_COLUMNS, exportScope, "sales_orders") },
            { label: "Excel", title: scopeTitle, onSelect: () => void exportSpreadsheet("xlsx", "Sales Orders", SALES_ORDER_COLUMNS, exportScope, "sales_orders") },
          ]}
          actions={<>
            <Button className="bg-brand text-brand-ink" disabled={saving || !ordersToConvert(ticks.rows).length} title={ordersToConvert(ticks.rows).length ? undefined : ticks.rows.length ? "The selected orders already have jobs or are closed" : "Select at least one sales order"} onClick={() => void convertOrders(ordersToConvert(ticks.rows))}>{saving ? "Working…" : "Convert Selected to Jobs"}</Button>
            <Button variant="outline" disabled={saving || !ordersToDespatch(ticks.rows).length} title={ordersToDespatch(ticks.rows).length ? undefined : ticks.rows.length ? "None of the selected orders can be despatched (already converted, despatched or closed)" : "Select at least one sales order"} onClick={() => void despatchOrders(ordersToDespatch(ticks.rows), ticks.rows.length)}>Despatch Selected</Button>
            <SelectedOrderActions ticked={ticks.rows} disabled={saving || loading || updating} connected={connected} run={run} buildPdf={salesOrderPdfElement} sendOne={sendAcknowledgement} />
            <ArchiveTicked rows={ticks.rows} keyOf={keyOf} noun={ORDER_NOUN} archive={archive} phaseFor={phaseFor} setTicked={setSelectedKeys} disabled={saving || loading || updating} />
          </>}
        />
    </>
  );
  // VAT is watched for the rows' Edit button: a box whose code couldn't be fetched covers nothing, so the rows can still be pressed.
  const boxOpen = Boolean(newOpen || selected || editing || poOrder || changePo || machinesOrder || statusAsk || cancelRequest || emailRequest);
  const records = (
    <StillBehind covered={boxOpen} watch={[drawn, visible, selectedKeys, view, isVisible, dateFormat, phaseFor, archive.manual, archive.canManage, saving, updating, vat.registered]}>
      <Card><CardContent className="p-0"><Table data-view={view}>
            <TableHeader className="hidden md:table-header-group"><TableRow>
              <TableHead><SelectBox aria-label={ticks.partly ? `Select the ${drawn.length} orders on this page` : `Select all ${visible.length} filtered orders`} {...ticks.headerBox} /></TableHead>
              {isVisible("ref") ? <TableHead>SO Ref</TableHead> : null}{isVisible("customer") ? <TableHead>Customer</TableHead> : null}{isVisible("date") ? <TableHead>Order Date</TableHead> : null}{isVisible("delivery") ? <TableHead>Expected Delivery</TableHead> : null}{isVisible("value") ? <TableHead>Value</TableHead> : null}{isVisible("status") ? <TableHead>Status</TableHead> : null}<TableHead>Actions</TableHead>
            </TableRow></TableHeader>
            <TableBody><RowsInParts rows={drawn}>{(part) => part.map((order) => (
              <TableRow key={keyOf(order)} className={order.status === "despatched" ? "block bg-green-50 md:table-row" : "block md:table-row"}>
                <TableCell className="block md:table-cell"><SelectBox aria-label={`Select ${order.ref}`} checked={ticked.has(keyOf(order))} onChange={(event) => ticks.onTick(keyOf(order), event)} /></TableCell>
                {isVisible("ref") ? <TableCell data-label="SO Ref" className="block font-mono font-semibold md:table-cell">{order.ref}</TableCell> : null}
                {isVisible("customer") ? <TableCell data-label="Customer" className="block md:table-cell">{order.customer || "Customer not linked"}</TableCell> : null}
                {isVisible("date") ? <TableCell data-label="Order Date" className="block md:table-cell"><DateWithMonth date={order.date} /></TableCell> : null}
                {isVisible("delivery") ? <TableCell data-label="Expected Delivery" className="block md:table-cell">{fmtDate(order.delivery)}</TableCell> : null}
                {isVisible("value") ? <TableCell data-label="Value" className="block md:table-cell">{currency(order.value)}</TableCell> : null}
                {isVisible("status") ? <TableCell data-label="Status" className="block md:table-cell"><StatusBadge status={salesOrderStatusKey(order.status)} label={order.status.replaceAll("_", " ")} className="capitalize" /></TableCell> : null}
                <TableCell data-actions className="block md:table-cell"><div className="flex flex-wrap items-center gap-2">
                  <div className="flex shrink-0 items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => setSelected(order)}>View</Button>
                    {archive.canManage ? <ArchiveButton id={order.id ? String(order.id) : undefined} phase={phaseFor(order)} manual={order.id ? archive.manual.get(String(order.id)) : undefined} onSet={archive.setState} /> : null}
                  </div>
                  {editBlockedReason(order) ? <span title={editBlockedReason(order) ?? undefined} data-testid="so-edit-blocked-row" className="inline-flex"><Button variant="outline" size="sm" disabled>Edit</Button></span> : <Button variant="outline" size="sm" onClick={() => startEdit(order)}>Edit</Button>}
                  {order.id && !order.customerPo && !isClosedOrder(order) ? <Button variant="outline" size="sm" aria-label={`Add customer PO to ${order.ref}`} onClick={() => { setPoDraft(""); setPoOrder(order); }}>Add customer PO</Button> : null}
                  {order.id ? <Button variant="outline" size="sm" aria-label={`Machines for ${order.ref}`} onClick={() => setMachinesOrder(order)}>Machines</Button> : null}
                  {isConverted(order) || isClosedOrder(order) ? null : <Button size="sm" disabled={saving} onClick={() => void convertOrders([order])} className="bg-brand text-brand-ink">Convert to Job</Button>}
                  {canDespatch(order) ? <Button variant="outline" size="sm" disabled={saving} onClick={() => void despatchOrders([order])}>Despatch</Button> : null}
                  {canPutBackToOpen(order) ? <Button variant="outline" size="sm" disabled={saving} onClick={() => setStatusAsk({ to: "open", orders: [order], leftOut: 0 })}>Put back to open</Button> : null}
                  {archive.canManage ? <CancelSalesOrderButton order={order} disabled={saving || updating} onPress={setCancelRequest} /> : null}
                </div></TableCell>
              </TableRow>
            ))}</RowsInParts></TableBody>
          </Table></CardContent></Card>
      <ShowMoreRows many="sales orders" testId="sales-orders-pagination" shown={drawn.length} total={visible.length} onShowMore={() => setLimit((n) => n + SALES_PAGE_SIZE)} onShowAll={() => setLimit(visible.length)} />
    </StillBehind>
  );
  const dialogs = (
    <>
      <Dialog open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}>
          <DialogContent className="max-h-[85vh] overflow-y-auto">
            <DialogHeader><DialogTitle>{selected?.ref}</DialogTitle><DialogDescription>Sales order detail</DialogDescription></DialogHeader>
            {selected ? <div className="space-y-3 text-sm"><p><strong>Customer:</strong> {selected.customer}</p><p><strong>Order date:</strong> {fmtDate(selected.date)}</p><p><strong>Expected delivery:</strong> {fmtDate(selected.delivery) || "Not set"}</p><p><strong>Value:</strong> {currency(selected.value)}</p><p><strong>Status:</strong> {selected.status}</p>{selected.quoteRef ? <p><strong>Quote:</strong> {selected.quoteRef}</p> : null}<p className="flex flex-wrap items-center gap-2"><span><strong>Customer PO:</strong> {selected.customerPo || "Not received yet"}</span>{selected.id && !selected.customerPo && !isClosedOrder(selected) ? <Button variant="outline" size="sm" onClick={() => { setPoDraft(""); setPoOrder(selected); }}>Add customer PO</Button> : null}{selected.id && selected.customerPo && !isClosedOrder(selected) ? <Button variant="outline" size="sm" onClick={() => setChangePo(selected)}>Change customer PO</Button> : null}</p>{selected.notes ? <p className="whitespace-pre-wrap" data-testid="so-notes"><strong>Notes (staff only):</strong> {selected.notes}</p> : null}{selected.convertedJob ? <p><strong>Linked job:</strong> {selected.jobState === "cancelled" ? `Job ${selected.convertedJob}: cancelled` : selected.convertedJob}</p> : null}{editBlockedReason(selected) ? <p data-testid="so-edit-blocked" className="text-slate-600">{editBlockedReason(selected)}</p> : null}<p data-testid="so-machines-chips"><strong>Machines:</strong> {!selected.id ? "None planned" : plan === undefined ? "\u2026" : plan === null ? "Couldn't be read. Open the order again to retry." : plan || "None planned"}{selected.convertedJob && plan ? " (as ordered; the job holds the plan now)" : ""}</p><SalesOrderLinesSection orderId={selected.id} quoteId={selected.quoteId} orderValue={selected.value} /><div className="flex flex-wrap gap-2">{isConverted(selected) || isClosedOrder(selected) ? null : <Button disabled={saving} onClick={() => void convertOrders([selected])} className="bg-brand text-brand-ink">Convert to Job</Button>}{canDespatch(selected) ? <Button variant="outline" disabled={saving} onClick={() => void despatchOrders([selected])}>Despatch</Button> : null}{canPutBackToOpen(selected) ? <Button variant="outline" disabled={saving} onClick={() => setStatusAsk({ to: "open", orders: [selected], leftOut: 0 })}>Put back to open</Button> : null}{selected.id ? <Button variant="outline" onClick={() => setMachinesOrder(selected)}>Machines</Button> : null}<Button variant="outline" onClick={() => window.open(`/sales-orders/${encodeURIComponent(selected.id ?? selected.ref)}/print`, "_blank")}>Print</Button><Button variant="outline" onClick={() => void downloadSalesOrderPdf(selected)}>Download PDF</Button>{selected.id && connected && !DEMO_MODE && !isClosedOrder(selected) ? <Button variant="outline" onClick={() => void sendAcknowledgement(selected)}>Send acknowledgement</Button> : null}{archive.canManage ? <CancelSalesOrderButton order={selected} size="default" disabled={saving || updating} onPress={setCancelRequest} /> : null}</div></div> : null}
          <ActivityPanel table="sales_orders" recordId={selected?.id} className="mt-4" /></DialogContent>
        </Dialog>
        <OrderStatusQuestion ask={statusAsk} saving={saving} onCancel={() => setStatusAsk(null)} onConfirm={(ask) => void (ask.to === "open" ? putBackToOpen(ask.orders[0]) : markDespatched(ask.orders))} />
        <CancelOrderDialog request={cancelRequest} orgId={orgId} onClose={() => setCancelRequest(null)} onChanged={() => { setSelected(null); void loadOrders(); }} />
        <SendEmailDialog request={emailRequest} onClose={() => setEmailRequest(null)} />
        <SoMachinesDialog order={machinesOrder?.id ? { id: machinesOrder.id, ref: machinesOrder.ref, converted: machinesOrder.status === "converted" || Boolean(machinesOrder.convertedJob) } : null} onClose={() => setMachinesOrder(null)} onSaved={() => setPlansChanged((n) => n + 1)} />
        <ChangeCustomerPoDialog order={changePo} saving={saving} onSave={(order, po) => void saveChangedPo(order, po)} onClose={() => setChangePo(null)} />
        <Dialog open={Boolean(poOrder)} onOpenChange={(open) => { if (!open) { setPoOrder(null); setPoDraft(""); } }}>
          <DialogContent>
            <DialogHeader><DialogTitle>Add customer PO to {poOrder?.ref}</DialogTitle><DialogDescription>The customer&apos;s order number. A provisional SO number is replaced by it, and a job made from this order that isn&apos;t finished gets it on its worksheet.</DialogDescription></DialogHeader>
            <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void saveCustomerPo(); }}>
              <Input aria-label="Customer PO" placeholder="Customer order number (their PO)" maxLength={100} required value={poDraft} onChange={(event) => setPoDraft(event.target.value)} />
              <Button type="submit" disabled={saving || !poDraft.trim()} className="bg-brand text-brand-ink">{saving ? "Saving…" : "Save customer PO"}</Button>
            </form>
          </DialogContent>
        </Dialog>
        <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Edit {editing?.ref}</DialogTitle><DialogDescription>Update customer order information.</DialogDescription></DialogHeader>
            {editing ? (
              <div className="grid gap-3">
                <CustomerSelect name="edit_customer" value={editDraft.customer} onValueChange={(customer) => setEditDraft((draft) => ({ ...draft, customer }))} />
                <label className="grid gap-1 text-xs text-slate-500">Order date<Input type="date" required value={editDraft.date} onChange={(event) => setEditDraft((draft) => ({ ...draft, date: event.target.value }))} /></label>
                <label className="grid gap-1 text-xs text-slate-500">Delivery date<Input type="date" value={editDraft.delivery} onChange={(event) => setEditDraft((draft) => ({ ...draft, delivery: event.target.value }))} /></label>
                <label className="grid gap-1 text-xs text-slate-500">Order value (ex VAT)<Input type="number" step="0.01" min="0" inputMode="decimal" value={editDraft.value} onChange={(event) => setEditDraft((draft) => ({ ...draft, value: event.target.value }))} /></label>
                <div className="flex flex-wrap items-center gap-4">
                  <VatToggle registered={vat.registered} checked={editDraft.vatOn && vat.registered} onChange={(checked) => setEditDraft((draft) => ({ ...draft, vatOn: checked }))} />
                  {vat.registered ? <VatRateSelect value={editDraft.vat} disabled={!editDraft.vatOn} onChange={(choice) => setEditDraft((draft) => ({ ...draft, vat: choice }))} /> : null}
                </div>
                <label className="grid gap-1 text-xs text-slate-500">Notes (staff only)<Textarea maxLength={2000} value={editDraft.notes} onChange={(event) => setEditDraft((draft) => ({ ...draft, notes: event.target.value }))} /></label>
                <Button disabled={saving} onClick={() => void saveEdit()} className="bg-brand text-brand-ink">{saving ? "Saving…" : "Save Changes"}</Button>
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
    </>
  );

  const chooseCount = (filter: string) => {
    if (filter === "open") setPhase("open");
    setFilters(filter === "open" ? new Set<string>(SALES_ORDER_OPEN_CARD_STATUSES) : new Set([filter]));
  };
  return (
    <RoleGate allowed={["admin", "office"]}>
      <SalesOrdersRedesign
        actions={<><ColumnToggle tableKey="sales-orders" /><ViewSwitcher value={view} onChange={setView} />{newOrder}</>}
        demo={DEMO_MODE}
        counts={counts}
        filters={filters}
        chooseCount={chooseCount}
        openNote={SALES_ORDER_OPEN_CARD_NOTE}
        listControls={<ListUntilFresh updating={updating} className="grid min-w-0 gap-4">{listControls}</ListUntilFresh>}
        records={<div inert={updating}>{records}</div>}
        dialogs={dialogs}
        loading={loading}
        error={loadError}
        retry={() => void loadOrders()}
        hasOrders={orders.length > 0}
        hasVisible={visible.length > 0}
        showAll={() => { setFilters(new Set(["all"])); if (lookupWords(lookup, "customer")) setPhase("all"); }}
        nothingMatches={lookupWords(lookup, "customer") ? `Nothing${lookupWords(lookup, "customer")} in what Show and Filters are set to. Press Show all to look everywhere.` : undefined}
        add={() => setNewOpen(true)}
      />
    </RoleGate>
  );

}
