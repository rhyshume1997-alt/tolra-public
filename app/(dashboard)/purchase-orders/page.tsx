// Purchase-order actions mirror and audit confirmed updates while preserving existing transition rules.
"use client";

/** Purchase Orders presentation toggle. Both views use the existing roles, reads, selections and mutation handlers. */
/**
 * BOUNDARY (module 4): the purchase orders list. Inputs: the signed-in person, their company's purchase orders and archive choices. Outputs: the page and the
 * saves a person asks for. Must not change: last visit's rows can be seen, not used, until they are read again; a bulk action touches only rows
 * that are ticked and still in the filtered list (lib/invoices/use-module4-ticks); an e-mail goes only from the Send button of the box a person opened.
 */

import { ActivityPanel } from "@/components/activity-panel";
import { AiFinanceCheckPanel } from "@/components/ai-finance-check-panel";
import { DocumentAttachments } from "@/components/document-attachments";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { financeCreateErrorMessage } from "@/lib/finance-create-error";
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
import { PurchaseOrdersRedesign } from "@/components/purchase-orders/purchase-orders-redesign";
import { Module4ArchiveSelected } from "@/components/invoices/module4-archive-selected";
import { UpdatingArea } from "@/components/invoices/updating-area";
import { useModule4Ticks } from "@/lib/invoices/use-module4-ticks";
import { useModule4List } from "@/lib/invoices/use-module4-list";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { PurchaseOrderLinesEditor, PurchaseOrderLinesView } from "@/components/purchase-orders/purchase-order-lines-editor";
import { SelectedPurchaseOrderActions } from "@/components/purchase-orders/selected-purchase-order-actions";
import { PurchaseOrderUndo, type UndoOutcome } from "@/components/purchase-orders/purchase-order-undo";
import { PoLinkedEmails } from "@/components/po-linked-emails";
import { useUser } from "@/lib/use-user";
import { GoodsInPanel } from "@/components/goods-in/goods-in-panel";
import { MaterialCertsPanel } from "@/components/material-certs/material-certs-panel";
import { PoBillsLink } from "@/components/supplier-bills/po-bills-link";
import { SupplierQuotesLink } from "@/components/supplier-quotes/supplier-quotes-link";
import { purchaseOrdersWithReceipts, receiveManyInFull } from "@/lib/goods-in/store";
import { latestPoRow } from "@/lib/goods-in/receipts";
import { GOODS_IN_ON_MARKER } from "@/lib/supplier-side/switches";
import { inboxLinkForPo, inboxLinkFromQuery } from "@/lib/supplier-side/email-link";
import type { Db } from "@/lib/supplier-side/db";
import { RoleGate } from "@/components/role-gate";
import { StatusBadge } from "@/components/status-badge";
import { purchaseOrderStatusKey, purchaseOrderStatusText } from "@/lib/status-colours";
import { Button } from "@/components/ui/button";
import { SelectBox } from "@/components/ui/select-box";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { auditEvent } from "@/lib/audit";
import { type CompanyProfile, requireCompanyProfile, useCompanyProfile } from "@/lib/company";
import { DEMO_MODE } from "@/lib/demo";
import { ListFilterNotice, useListFilter } from "@/components/list-filter-notice";
import { purchaseOrderMatchesFilter } from "@/lib/list-filter";
import { fmtDate, nowIso, toDateInput } from "@/lib/dates";
import { type LookupOf, NO_LOOKUP, inLookup, lookupWords, newestFirst } from "@/lib/list-lookup";
import { downloadPdf, pdfBlob } from "@/lib/download-pdf";
import { type SendEmailRequest, SendEmailDialog } from "@/components/email/send-email-button";
import { linkedRecordId } from "@/lib/record-link";
import { type SupplierStatus, supplierKey, supplierOrderNotice } from "@/lib/supplier-status";
import { esc } from "@/lib/html";
import { gbp } from "@/lib/money";
import { type FinanceCreateAttemptKey, createPurchaseOrderWithIdempotency, financeRequestIdForAttempt } from "@/lib/finance-create-idempotency";
import {
  NON_RECEIVABLE_PO_STATUSES,
  type UpdatePurchaseOrderOptions,
  canEmailPurchaseOrder,
  canReceivePurchaseOrder,
  canRecordPurchaseOrderSent,
  filterReceivablePurchaseOrders,
  isCancelledPurchaseOrder,
  isOpenPurchaseOrder,
  updatePurchaseOrders,
} from "@/lib/purchase-order-update";
import { PO_COLUMNS, type PurchaseOrderRow, purchaseOrderEmailVars, toPurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";
import { PO_TOTAL_LABEL, purchaseOrderTotalIncVat } from "@/lib/purchase-order-total";
import {
  type PoLineDraft,
  canEditPoLines,
  emptyPoLine,
  parsePoLinesForSave,
  poDraftLinesFromItems,
  poDraftTotals,
  poVatChoiceFromItems,
} from "@/lib/purchase-order-lines";
import { allocateNumber } from "@/lib/numbering";
import { openPrintPack } from "@/lib/print-pack";
import { exportSpreadsheet } from "@/lib/export-records";
import { PURCHASE_ORDER_COLUMNS } from "@/lib/import-columns";
import { exportScopeTitle } from "@/lib/spreadsheet";
import { useColumnVisibility } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";
import { fetchSuppliersFromSupabase, getCurrentOrganizationId } from "@/lib/supabase-business";
import { useSaving } from "@/lib/use-saving";
import { ValidationError, parseOrThrow, purchaseOrderSaveSchema, userMessage } from "@/lib/validation/schemas";
import { companyVat, type VatChoice } from "@/lib/vat";
import { VatRateSelect, VatToggle } from "@/components/vat-controls";
import { VatTotals } from "@/components/vat-totals";
import { supplierPickerHint } from "@/lib/empty-hints";
import { PurchaseOrderLinkPicker } from "@/components/purchase-order-link-picker";
import { databaseHas124 } from "@/lib/db-features";
import { type LinkTarget, linkColumns, linkLabel, parseLinkKey, suggestQuotesForItem } from "@/lib/purchase-order-link";

/** "Part of this order for it": blank is the whole order (null); otherwise 0 up to the order's ex-VAT value, in pounds. */
function parseLinkedNet(raw: string, orderValue: number): number | null {
  const text = raw.trim();
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || Math.round(value * 100) > Math.round(orderValue * 100)) {
    throw new ValidationError("The part of the order for the quote or job must be between £0 and the order's value (ex VAT). Leave it blank for the whole order.");
  }
  return Math.round(value * 100) / 100;
}

const PO_FILTER_LABELS: Record<string, string> = { late: "Purchase orders past their expected delivery" };
const OPEN_STATUSES = ["draft", "issued", "sent", "confirmed", "awaiting", "partial_received"];
const currency = (value: number) => gbp(value, 2);

/** Demo mode only: generic sample rows (not real company data). */
function demoPurchaseOrders(): PurchaseOrderRow[] {
  return [
    { id: "demo-1", demo: true, ref: "PO-0001", supplier: "MetalSupplies", date: "2026-05-09", delivery: "2026-05-14", value: 840, status: "sent" },
    { id: "demo-2", demo: true, ref: "PO-0002", supplier: "Steel Supplies", date: "2026-05-08", delivery: "2026-05-16", value: 1300, status: "awaiting" },
    { id: "demo-3", demo: true, ref: "PO-0003", supplier: "Aerospace Materials", date: "2026-05-02", delivery: "2026-05-08", value: 3720, status: "received", receivedAt: "2026-05-08T10:00:00.000Z" },
  ];
}

const NO_ORDERS: PurchaseOrderRow[] = [];

/**
 * Reads every purchase order, with the numbers of the quotes and jobs they are linked to. Throws when they couldn't be read. Whether the
 * database keeps those links (migration 124) is passed on first: New purchase order needs it even while, or when, the orders can't be read.
 */
async function readPurchaseOrders(onHas124: (linked: boolean) => void): Promise<PurchaseOrderRow[]> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const linked = await databaseHas124();
  onHas124(linked);
  const { data, error } = await supabase
    .from("purchase_orders")
    .select(PO_COLUMNS + (linked ? ", quote_id, job_id, linked_net" : "") as typeof PO_COLUMNS)
    .order("created_at", { ascending: false });
  if (error) throw error;
  // The linked quotes' and jobs' numbers, for the details and Edit (two reads, only for the ids in use).
  const rowsRead = (data ?? []) as unknown as Record<string, unknown>[];
  const labels = new Map<string, LinkTarget>();
  if (linked) {
    const quoteIds = [...new Set(rowsRead.map((row) => row.quote_id).filter(Boolean).map(String))];
    const jobIds = [...new Set(rowsRead.map((row) => row.job_id).filter(Boolean).map(String))];
    const [quotes, jobs] = await Promise.all([
      quoteIds.length ? supabase.from("quotes").select("id, quote_ref, customer").in("id", quoteIds) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
      jobIds.length ? supabase.from("jobs").select("id, job_no, customer").in("id", jobIds) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    ]);
    for (const q of (quotes.data ?? []) as Record<string, unknown>[]) labels.set(`quote:${q.id}`, { kind: "quote", id: String(q.id), ref: String(q.quote_ref ?? ""), customer: String(q.customer ?? "") });
    for (const j of (jobs.data ?? []) as Record<string, unknown>[]) labels.set(`job:${j.id}`, { kind: "job", id: String(j.id), ref: String(j.job_no ?? ""), customer: String(j.customer ?? "") });
  }
  const linkedNetOf = (row: Record<string, unknown>) => (row.linked_net === null || row.linked_net === undefined ? null : Number(row.linked_net));
  const linkOf = (row: Record<string, unknown>): LinkTarget | null => {
    const key = row.quote_id ? `quote:${row.quote_id}` : row.job_id ? `job:${row.job_id}` : null;
    if (!key) return null;
    const [kind, id] = key.split(":") as ["quote" | "job", string];
    return labels.get(key) ?? { kind, id, ref: kind === "quote" ? "(quote)" : "(job)", customer: "" };
  };
  // Trust the database, including an empty result.
  return rowsRead.map((row): PurchaseOrderRow => ({ ...toPurchaseOrderRow(row), link: linked ? linkOf(row) : undefined, linkedNet: linked ? linkedNetOf(row) : undefined }));
}

/** What the Supplier and date boxes look at (components/list-lookup). */
const lookupOf: LookupOf<PurchaseOrderRow> = { name: (po) => po.supplier, date: (po) => po.date };
/** What the archive's age rule looks at: finished or not, and since when. */
const finality = (po: PurchaseOrderRow) => ({ final: ["received", "cancelled"].includes(po.status), finalDate: po.delivery || po.date });
const tickKeyOf = (po: PurchaseOrderRow) => po.id;
/** A sample row is in no database, so it can't be archived. */
const describeForArchive = (po: PurchaseOrderRow) => ({ id: po.demo ? undefined : po.id, tickKey: po.id, label: po.ref, ...finality(po) });

export default function PurchaseOrdersPage() {
  const { profile: userProfile } = useUser();
  const orgId = userProfile?.organization_id ?? null;
  // Goods in (Track F, p191), off by default: Mark received then books everything outstanding in as one goods receipt per order.
  const goodsIn = useCompanyUiSwitch(GOODS_IN_ON_MARKER);
  // The inbox's ids (?email=&attachment=, Track F) are read once, before ?po= below cleans the address, and handed to the PO's panels.
  const [inboxLink] = useState(() => (typeof window === "undefined" ? null : inboxLinkFromQuery(window.location.search)));
  const { isVisible } = useColumnVisibility("purchase-orders");
  // Cards / List / Table, remembered per person (lib/view-mode; styles in app/globals.css [data-view]).
  const [view, setView] = useViewMode("purchase-orders", "table");
  const { profile: company } = useCompanyProfile();
  const vat = companyVat(company);
  // New PO: VAT follows the company settings until changed on the form.
  const [newVatOn, setNewVatOn] = useState<boolean | null>(null);
  const [newVatChoice, setNewVatChoice] = useState<VatChoice | null>(null);
  const [newLines, setNewLines] = useState<PoLineDraft[]>(() => [emptyPoLine(1)]);
  const newPoVat = vat.registered && (newVatOn ?? true);
  const newPoChoice = newVatChoice ?? vat.defaultChoice;
  const newFirstDescription = newLines[0]?.description ?? "";
  const { saving, run } = useSaving();
  // Migration 124: "For quote / job" (optional). Off until the database has it.
  const [has124, setHas124] = useState(false);
  // `updating`: last visit's orders are on screen while they are read again. They can be looked at, not used (UpdatingArea).
  // `setPurchaseOrders` shows a saved change; `listsChanged` is for one whose result isn't known.
  const { value: purchaseOrders, loading, updating, loadError, reload, patch: setPurchaseOrders, changed: listsChanged } = useModule4List<PurchaseOrderRow[]>({
    orgId, scope: "purchase_orders", empty: NO_ORDERS, read: () => readPurchaseOrders(setHas124), failedText: "Couldn't load purchase orders.",
    whenFailed: () => (DEMO_MODE ? demoPurchaseOrders() : NO_ORDERS),
  });
  const loadPurchaseOrders = useCallback(async () => { await reload(); }, [reload]);
  const [suppliers, setSuppliers] = useState<string[]>([]);
  /** Each supplier's status (migration 082), by supplierKey(name); empty before 082. The Issue dialog warns on a conditional or blocked one. */
  const [supplierStatuses, setSupplierStatuses] = useState<Map<string, SupplierStatus>>(new Map());
  const [suppliersError, setSuppliersError] = useState<string | null>(null);
  const [filters, setFilters] = useState(new Set(["all"]));
  const [viewingRow, setViewing] = useState<PurchaseOrderRow | null>(null);
  // The open PO as last loaded: after Book in or Void reloads the list, the dialog shows the new status (and Void appears) at once.
  const viewing = latestPoRow(viewingRow, purchaseOrders);
  const [editing, setEditing] = useState<PurchaseOrderRow | null>(null);
  // Issue a draft, or confirm an issued order was sent to the supplier: both asked for explicitly.
  const [poAction, setPoAction] = useState<{ po: PurchaseOrderRow; kind: "issue" | "sent" } | null>(null);
  const [emailRequest, setEmailRequest] = useState<SendEmailRequest | null>(null);
  /** A purchase order is raised when its draft is issued (082): the Issue dialog warns on a conditional supplier and stops a blocked one. */
  const issueNotice = poAction?.kind === "issue" ? supplierOrderNotice(supplierStatuses.get(supplierKey(poAction.po.supplier))) : null;
  const [editDraft, setEditDraft] = useState<{ supplier: string; delivery: string; value: string; notes: string; vatOn: boolean; vatChoice: VatChoice; lines: PoLineDraft[]; link: LinkTarget | null; linkedNet: string }>({ supplier: "", delivery: "", value: "", notes: "", vatOn: false, vatChoice: "20", lines: [], link: null, linkedNet: "" });
  const [newOpen, setNewOpen] = useState(false);
  const createAttemptRef = useRef<FinanceCreateAttemptKey | null>(null);
  const [newLink, setNewLink] = useState<LinkTarget | null>(null);
  const [newLinkedNet, setNewLinkedNet] = useState("");
  const [suggested, setSuggested] = useState<LinkTarget[]>([]);
  // Open / Done / Archived (lib/archive, migration 028): finished records move out of the way; nothing is deleted.
  const archive = useArchive("purchase_orders");
  const [phase, setPhase] = useState<PhaseFilterValue>("open");
  // /purchase-orders?filter=late (the dashboard's "View all"): only those orders, whatever Show says.
  const [listFilter, clearListFilter] = useListFilter("purchase-orders");
  const phaseFor = useCallback((po: (typeof purchaseOrders)[number]) => phaseOf(finality(po), po.id ? archive.manual.get(String(po.id)) : undefined, archive.months), [archive.manual, archive.months]);
  /** The supplier and order dates picked: narrow the list, the Show counts and "Select all". A change unticks everything, so nothing hidden is acted on. */
  const [lookup, setLookup] = useState(NO_LOOKUP);
  const lookedUp = useMemo(() => inLookup(purchaseOrders, lookup, lookupOf), [purchaseOrders, lookup]);
  const phaseCounts = useMemo(() => ({ open: lookedUp.filter((x) => phaseFor(x) === "open").length, done: lookedUp.filter((x) => phaseFor(x) === "done").length, archived: lookedUp.filter((x) => phaseFor(x) === "archived").length }), [lookedUp, phaseFor]);
  const matching = useMemo(() => purchaseOrders.filter((po) => (listFilter ? purchaseOrderMatchesFilter(listFilter, po, toDateInput(new Date())) : (phase === "all" || phaseFor(po) === phase) && (filters.has("all") || filters.has(po.status)))), [filters, listFilter, purchaseOrders, phase, phaseFor]);
  const visible = useMemo(() => newestFirst(inLookup(matching, lookup, lookupOf), lookupOf), [matching, lookup]);
  // Only ticked rows still in the filtered list are emailed, downloaded, received or archived; exports and "Print Selected" keep every tick. Every filtered row is drawn.
  const ticks = useModule4Ticks(visible, visible, tickKeyOf, "exports and Print Selected");
  const { selected: selectedIds, setSelected: setSelectedIds } = ticks;

  const tickedOrders = visible.filter((po) => ticks.isTicked(po.id));

  // CSV / Excel: the selected orders if any, otherwise every order in the current filter; the import column spec.
  const exportScope = ticks.ticked.length ? purchaseOrders.filter((po) => ticks.ticked.includes(po.id)) : visible;
  const scopeTitle = exportScopeTitle("purchase order", ticks.ticked.length, visible.length);

  // Stat cards come from the loaded orders.
  const stats = useMemo(() => {
    const today = toDateInput(new Date());
    const month = today.slice(0, 7);
    const open = purchaseOrders.filter((po) => isOpenPurchaseOrder(po.status));
    return {
      open: open.length,
      overdue: open.filter((po) => po.delivery && po.delivery < today).length,
      receivedMonth: purchaseOrders.filter((po) => po.status === "received" && po.receivedAt && toDateInput(po.receivedAt).slice(0, 7) === month).length,
    };
  }, [purchaseOrders]);

  /** Also run when New PO opens: a first load that failed (or came back empty before the session was ready) otherwise left the list empty until a reload. */
  const loadSuppliers = useCallback(async () => {
    try {
      const data = await fetchSuppliersFromSupabase();
      setSuppliers(data.map((supplier) => supplier.name));
      setSupplierStatuses(new Map(data.flatMap((supplier) => (supplier.supplierStatus ? [[supplierKey(supplier.name), supplier.supplierStatus] as const] : []))));
      setSuppliersError(null);
    } catch (err) {
      console.error(err);
      setSuppliersError("Couldn't load your suppliers.");
      if (DEMO_MODE) setSuppliers(["MetalSupplies", "Steel Supplies", "Aerospace Materials"]);
    }
  }, []);

  useEffect(() => { void loadSuppliers(); }, [loadSuppliers]);

  // A link from the global search names an order as /purchase-orders?po=<id>: once the list has been read on this visit (last visit's rows may not
  // have it yet, and a failed read has none), open that order's detail (once).
  const linkedPoDone = useRef(false);
  useEffect(() => {
    if (linkedPoDone.current || loading || updating || (loadError && !DEMO_MODE)) return;
    linkedPoDone.current = true;
    const id = linkedRecordId(window.location.search, "po");
    if (!id) return;
    window.history.replaceState(null, "", window.location.pathname);
    const found = purchaseOrders.find((po) => po.id === id);
    if (found) setViewing(found);
    else toast.info("That purchase order isn't in your list any more.");
  }, [loading, updating, loadError, purchaseOrders]);

  function setNewPoOpen(open: boolean) {
    setNewOpen(open);
    if (open) void loadSuppliers();
    if (!open) { setNewLink(null); setNewLinkedNet(""); setNewLines([emptyPoLine(1)]); setSuggested([]); }
  }

  // "Raise supplier PO" on a quote or job (/purchase-orders?new=quote:<id> or job:<id>): New purchase order opens already linked to it.
  useEffect(() => {
    const wanted = parseLinkKey(new URLSearchParams(window.location.search).get("new"));
    if (!wanted || !supabase) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("new");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    let active = true;
    void (async () => {
      if (!(await databaseHas124()) || !supabase) return;
      const found = wanted.kind === "quote"
        ? await supabase.from("quotes").select("id, quote_ref, customer").eq("id", wanted.id).maybeSingle()
        : await supabase.from("jobs").select("id, job_no, customer").eq("id", wanted.id).maybeSingle();
      if (!active || found.error || !found.data) return;
      const row = found.data as Record<string, unknown>;
      setNewLink({ kind: wanted.kind, id: String(row.id), ref: String(row.quote_ref ?? row.job_no ?? ""), customer: String(row.customer ?? "") });
      setNewOpen(true);
      void loadSuppliers();
    })();
    return () => { active = false; };
  }, [loadSuppliers]);

  // A quote with a line like the item being ordered is offered as a link (a suggestion only: nothing is linked until it is picked).
  useEffect(() => {
    if (!has124 || !newOpen || newLink || !supabase) { setSuggested([]); return; }
    let current = true;
    const timer = window.setTimeout(() => {
      void suggestQuotesForItem(supabase as never, newFirstDescription).then((found) => { if (current) setSuggested(found); });
    }, 400);
    return () => { current = false; window.clearTimeout(timer); };
  }, [has124, newOpen, newLink, newFirstDescription]);

  /** Mirrors only confirmed database writes and local demo updates. */
  async function persistPos(targets: PurchaseOrderRow[], columns: Record<string, unknown>, patch: Partial<PurchaseOrderRow>, options?: UpdatePurchaseOrderOptions) {
    const real = targets.filter((po) => !po.demo);
    let updatedIds: string[] = [];
    if (real.length) {
      if (!supabase) throw new Error("Supabase is not configured.");
      try {
        updatedIds = await updatePurchaseOrders(supabase, real.map((po) => po.id), columns, options);
      } finally {
        listsChanged(); // also when it failed: part of it, or a lost answer, may have been saved
      }
    } else if (targets.length && !DEMO_MODE) {
      throw new Error("Supabase is not configured.");
    }
    const ids = new Set([...updatedIds, ...targets.filter((po) => po.demo).map((po) => po.id)]);
    setPurchaseOrders((current) => current.map((po) => ids.has(po.id) ? { ...po, ...patch } : po));
    return { ids, updatedIds };
  }

  async function savePo(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    await run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const parsedLines = parsePoLinesForSave(newLines, newPoChoice);
        const input = parseOrThrow(purchaseOrderSaveSchema, {
          supplier: String(form.get("supplier") || ""),
          expectedDelivery: String(form.get("expected_delivery") || ""),
          notes: String(form.get("notes") || ""),
          lines: parsedLines.schemaLines,
        });
        // total_value stays the ex-VAT order value; VAT (when on) is added on the printed PO.
        const total = parsedLines.subtotal;
        const linkedNet = has124 && newLink ? parseLinkedNet(newLinkedNet, total) : null;
        const organizationId = await getCurrentOrganizationId();
        const poHeader = {
          supplier: input.supplier,
          order_date: toDateInput(new Date()),
          expected_delivery: input.expectedDelivery || null,
          items: parsedLines.storedItems,
          total_value: total,
          vat_enabled: newPoVat,
          // A draft: check it, then issue it (fixes supplier, items and value), then record when it was sent.
          status: "draft",
          notes: input.notes || null,
          ...(has124 ? { ...linkColumns(newLink), linked_net: newLink ? linkedNet : null } : {}),
        };
        const attempt = financeRequestIdForAttempt(createAttemptRef.current, JSON.stringify(poHeader));
        createAttemptRef.current = attempt;
        const { poRef } = await createPurchaseOrderWithIdempotency(supabase, {
          requestId: attempt.requestId,
          organizationId,
          header: poHeader,
          allocatePoRef: () => allocateNumber("PO"),
        });
        createAttemptRef.current = null;
        void auditEvent({ action: "CREATE", entityTable: "purchase_orders", entityId: poRef || attempt.requestId });
        toast.success(poRef ? `Purchase order ${poRef} saved` : "Purchase order saved");
        // Reset and close only after a successful save.
        formEl.reset();
        setNewVatOn(null);
        setNewVatChoice(null);
        setNewLines([emptyPoLine(1)]);
        setNewPoOpen(false);
        await loadPurchaseOrders();
      } catch (err) {
        listsChanged(); // a lost answer may have been saved
        toast.error(financeCreateErrorMessage(err, "purchase order"));
      }
    });
  }

  function startEdit(po: PurchaseOrderRow) {
    setEditDraft({
      supplier: po.supplier,
      delivery: po.delivery,
      value: String(po.value),
      notes: po.notes || "",
      vatOn: Boolean(po.vatEnabled) && vat.registered,
      vatChoice: poVatChoiceFromItems(po.items, vat.defaultChoice),
      lines: poDraftLinesFromItems(po.items),
      link: po.link ?? null,
      linkedNet: po.linkedNet === null || po.linkedNet === undefined ? "" : String(po.linkedNet),
    });
    setEditing(po);
  }

  async function saveEdit() {
    const po = editing;
    if (!po) return;
    await run(async () => {
      try {
        const draftEditable = canEditPoLines(po.status);
        const editingLines = draftEditable && editDraft.lines.length > 0;
        const parsedLines = editingLines ? parsePoLinesForSave(editDraft.lines, editDraft.vatChoice) : null;
        const value = parsedLines ? parsedLines.subtotal : Number(editDraft.value);
        const input = parseOrThrow(purchaseOrderSaveSchema, {
          supplier: editDraft.supplier,
          expectedDelivery: editDraft.delivery,
          notes: editDraft.notes,
          // When editing a non-draft or legacy lump-sum PO, the value is validated separately below; one placeholder line satisfies the shared schema.
          lines: parsedLines ? parsedLines.schemaLines : [{ description: "-", quantity: 1, unitPrice: 0 }],
        });
        if (!parsedLines && (!Number.isFinite(value) || value < 0 || editDraft.value.trim() === "")) {
          throw new ValidationError("Enter a valid order value.");
        }
        // 124: the link and its part of the value may change at any status (internal; the supplier never sees them).
        const linkedNet = has124 && editDraft.link ? parseLinkedNet(editDraft.linkedNet, value) : null;
        const linkCols = has124 ? { ...linkColumns(editDraft.link), linked_net: linkedNet } : {};
        const linkPatch = has124 ? { link: editDraft.link, linkedNet } : {};
        if (!draftEditable) {
          // Issued: supplier, items and value are fixed (migration 027); the delivery date and notes can still change.
          await persistPos([po], { expected_delivery: input.expectedDelivery || null, notes: input.notes || null, ...linkCols }, { delivery: input.expectedDelivery, notes: input.notes, ...linkPatch });
        } else {
          await persistPos(
            [po],
            {
              supplier: input.supplier,
              expected_delivery: input.expectedDelivery || null,
              total_value: value,
              notes: input.notes || null,
              vat_enabled: editDraft.vatOn && vat.registered,
              ...(parsedLines ? { items: parsedLines.storedItems } : {}),
              ...linkCols,
            },
            {
              supplier: input.supplier,
              delivery: input.expectedDelivery,
              value,
              notes: input.notes,
              vatEnabled: editDraft.vatOn && vat.registered,
              ...(parsedLines ? { items: parsedLines.storedItems } : {}),
              ...linkPatch,
            },
          );
        }
        void auditEvent({ action: "UPDATE", entityTable: "purchase_orders", entityId: po.id, newData: { supplier: input.supplier, expected_delivery: input.expectedDelivery, total_value: value } });
        setEditing(null);
        toast.success(`${po.ref} updated`);
      } catch (err) {
        toast.error(userMessage(err, "Could not update the purchase order"));
      }
    });
  }

  async function applyPoAction(action: { po: PurchaseOrderRow; kind: "issue" | "sent" }) {
    await run(async () => {
      try {
        if (action.kind === "issue") {
          if (action.po.status !== "draft") {
            toast.error("Only draft purchase orders can be issued.");
            setPoAction(null);
            return;
          }
          await persistPos([action.po], { status: "issued" }, { status: "issued" }, { excludeStatuses: ["issued", "sent", "confirmed", "partial_received", "received", "cancelled"] });
          toast.success(`${action.po.ref} issued: supplier, items and value are now fixed`);
        } else {
          if (!canRecordPurchaseOrderSent(action.po.status)) {
            toast.error("Cancelled, draft, or already received purchase orders cannot be recorded as sent.");
            setPoAction(null);
            return;
          }
          const sentAt = nowIso();
          await persistPos([action.po], { sent_at: sentAt }, { sentAt }, { excludeStatuses: NON_RECEIVABLE_PO_STATUSES });
          void auditEvent({ action: "SEND", entityTable: "purchase_orders", entityId: action.po.id, newData: { sent_at: sentAt } });
          toast.success(`${action.po.ref} recorded as sent`);
        }
        setPoAction(null);
      } catch (err) {
        toast.error(userMessage(err, "Could not update the purchase order"));
      }
    });
  }

  function printSelected() {
    if (!ticks.ticked.length) {
      toast.error("Select at least one purchase order to print.");
      return;
    }
    if (!company) {
      toast.error("Company details aren't set up. An admin can add them in Settings.");
      return;
    }
    const selected = purchaseOrders.filter((po) => ticks.ticked.includes(po.id));
    const opened = openPrintPack(`${company.name} Purchase Order Pack`, selected.map((po) => `<section><h2>${esc(po.ref)}</h2><table><tr><th>Supplier</th><td>${esc(po.supplier)}</td></tr><tr><th>Expected Delivery</th><td>${esc(fmtDate(po.delivery))}</td></tr><tr><th>Value</th><td>${esc(currency(po.value))}</td></tr><tr><th>Status</th><td>${esc(po.status)}</td></tr></table><p><span class="box"></span>Goods received</p><p><span class="box"></span>Quality checked</p></section>`), "purchase_orders");
    if (!opened) {
      toast.error("Allow pop-ups to print.");
      return;
    }
    toast.success(`Preparing ${selected.length} purchase order print pack`);
  }

  async function markReceived(ids: string[]) {
    // Drafts must be issued first; already received and cancelled purchase orders cannot be received.
    const targets = filterReceivablePurchaseOrders(purchaseOrders, ids);
    if (!ids.length) {
      toast.error("Select at least one purchase order first.");
      return;
    }
    if (!targets.length) {
      toast.info("Selected purchase orders are already received, cancelled, or still drafts (issue drafts first).");
      return;
    }
    // One click must not book a whole delivery by accident: the person confirms that EVERYTHING on these orders arrived.
    const names = targets.map((po) => po.ref).join(", ");
    if (typeof window !== "undefined" && !window.confirm(`Mark ${targets.length === 1 ? names : `${targets.length} orders (${names})`} as received IN FULL? This records every line as delivered. If only part of it arrived, press Cancel and leave the order open${goodsIn ? " (or book the lines in with Goods in)" : ""}.`)) return;
    await run(async () => {
      try {
        if (goodsIn && supabase && targets.every((po) => !po.demo)) {
          const booked = await receiveManyInFull(supabase as unknown as Db, targets.map((po) => po.id));
          if (booked.status === "done") {
            await loadPurchaseOrders();
            if (booked.failed.length) {
              setSelectedIds(booked.failed.map((f) => f.id));
              toast.warning(`${booked.booked.length} of ${targets.length} purchase orders booked in. ${booked.failed[0].message}`);
              return;
            }
            setSelectedIds([]);
            setViewing(null);
            toast.success(`${booked.booked.length} purchase order(s) booked in and moved to Received`);
            return;
          }
          // "unavailable": the database update isn't applied yet, nothing was changed; carry on with today's Mark received.
        }
        if (!goodsIn && supabase && targets.every((po) => !po.demo)) {
          const partial = targets.filter((po) => po.status === "partial_received");
          if (partial.length) {
            toast.error(`${partial.map((po) => po.ref).join(", ")} already has goods receipts recorded. Switch Goods in back on in Settings to book in the remaining lines.`);
            return;
          }
          const withReceipts = await purchaseOrdersWithReceipts(supabase as unknown as Db, targets.map((po) => po.id));
          if (withReceipts.status === "ready" && withReceipts.value.length) {
            const refs = targets.filter((po) => withReceipts.value.includes(po.id)).map((po) => po.ref);
            toast.error(`${refs.join(", ")} already has goods receipts recorded. Switch Goods in back on in Settings to mark it received.`);
            return;
          }
          if (withReceipts.status === "error") {
            toast.error("Couldn't check existing goods receipts before marking received. Refresh and try again.");
            return;
          }
        }
        const receivedAt = nowIso();
        const { ids: confirmed, updatedIds } = await persistPos(
          targets,
          { status: "received", received_at: receivedAt },
          { status: "received", receivedAt },
          { excludeStatuses: NON_RECEIVABLE_PO_STATUSES },
        );
        if (updatedIds.length) {
          void auditEvent({ action: "MARK_RECEIVED", entityTable: "purchase_orders", metadata: { ids: updatedIds } });
        }
        if (confirmed.size < targets.length) {
          setSelectedIds(targets.filter((po) => !confirmed.has(po.id)).map((po) => po.id));
          toast.warning(`${confirmed.size} of ${targets.length} purchase orders moved to Received. Refresh and check the remaining orders.`);
          return;
        }
        setSelectedIds([]);
        setViewing(null);
        setFilters(new Set(["received"]));
        setPhase("done"); // it moved to Done: show it there
        toast.success(`${confirmed.size} purchase order(s) moved to Received`);
      } catch (err) {
        listsChanged(); // part of it may have been booked in
        toast.error(userMessage(err, "Could not mark the purchase order as received"));
      }
    });
  }

  /** After Delete draft, Cancel, Reopen or Put back (components/purchase-orders/purchase-order-undo): shows where the order now is, and reads the list again. */
  async function showUndone(id: string, outcome: UndoOutcome) {
    if (outcome === "delete") setViewing((open) => (open?.id === id ? null : open)); // the box would go on showing an order that has left the list
    if (outcome === "delete" || outcome === "cancel") ticks.untick([id]);
    if (outcome === "cancel") {
      setFilters(new Set(["cancelled"]));
      setPhase("all"); // an old order can go straight to Archived by its age
    }
    if (outcome === "reopen" || outcome === "put_back") {
      setFilters(new Set(["all"]));
      setPhase("open");
    }
    await loadPurchaseOrders();
  }

  async function downloadPurchaseOrderPdf(po: PurchaseOrderRow) {
    await downloadPdf(() => buildPurchaseOrderPdf(po), `purchase-order-${po.ref}.pdf`, { entityTable: "purchase_orders", entityId: po.ref });
  }

  /** One-click send (E8) to the supplier's address on file, the PDF attached; once it has gone, the sent time is recorded. */
  async function emailPurchaseOrder(po: PurchaseOrderRow) {
    if (po.status === "draft") return void toast.error("Issue the purchase order before sending it.");
    if (isCancelledPurchaseOrder(po.status)) return void toast.error("Cancelled purchase orders cannot be sent to suppliers.");
    if (po.id.startsWith("demo-") || DEMO_MODE || !supabase) return void toast.error("Sending isn't available in the demo. Download the PDF instead.");
    const { data: found } = await supabase.from("suppliers").select("email").eq("name", po.supplier).limit(1).maybeSingle();
    const to = typeof found?.email === "string" ? found.email : "";
    if (!to) toast.info(`No email address on file for ${po.supplier}. Add one on the Suppliers page, or type it into the email.`);
    const profile = await requireCompanyProfile();
    setEmailRequest({
      kind: "purchase_order", recordId: po.id, templateKey: "purchase_order", to,
      vars: purchaseOrderEmailVars(po, profile.name),
      pdf: { filename: `purchase-order-${po.ref}.pdf`, build: async () => pdfBlob(await buildPurchaseOrderPdf(po)) },
      onSent: () => { if (!po.sentAt) void applyPoAction({ po, kind: "sent" }); },
    });
  }

  /** Orders emailed together. Unticked, so they don't go twice by accident; `marked`: the database confirmed their sent date just now. */
  function showSent(ids: string[], marked: string[], sentAt: string) {
    setPurchaseOrders((current) => current.map((po) => marked.includes(po.id) ? { ...po, sentAt } : po));
    ticks.untick(ids);
  }

  /** The purchase order's PDF element (Download and the one-click send attach the same). */
  async function buildPurchaseOrderPdf(po: PurchaseOrderRow, known?: CompanyProfile) {
    const profile = known ?? await requireCompanyProfile();
    const saved = (po.items || []).filter((item) => item.description);
    // Real line items when the PO has them, otherwise one line carrying the whole stored value.
    const lineItems = saved.length
      ? saved.map((item) => ({ description: String(item.description), quantity: Number(item.qty || 1), unitPrice: Number(item.unit_price || 0), vatPct: item.vat_pct === undefined ? undefined : Number(item.vat_pct), vatExempt: Boolean(item.vat_exempt) }))
      : [{ description: `Materials ordered from ${po.supplier}`, quantity: 1, unitPrice: po.value }];
    // The PDF code is loaded when a PDF is made, not with the page.
    const { PurchaseOrderPDF } = await import("@/components/pdf/PurchaseOrderPDF");
    return (
      <PurchaseOrderPDF
        data={{
          number: po.ref,
          // Design in force when it was issued (module J); a draft prints in the current design.
          issuedAt: po.status.toLowerCase() === "draft" ? undefined : po.date,
          date: fmtDate(po.date),
          requiredBy: fmtDate(po.delivery),
          supplier: [po.supplier],
          deliverTo: [profile.documentName, ...profile.addressLines],
          lineItems,
          vatEnabled: Boolean(po.vatEnabled),
          notes: po.notes ? [po.notes] : undefined,
          company: profile,
        }}
      />
    );
  }

  const editHasItems = Boolean(editing?.items?.some((item) => item.description));

  const headerActions = (
      <div className="flex flex-wrap items-center gap-2"><ColumnToggle tableKey="purchase-orders" /><ViewSwitcher value={view} onChange={setView} /><SupplierQuotesLink />
          <Dialog open={newOpen} onOpenChange={setNewPoOpen}>
            <DialogTrigger asChild><Button className="min-h-11 bg-brand text-brand-ink hover:bg-brand-hover"><Plus className="size-4" /> New purchase order</Button></DialogTrigger>
            <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
              <DialogHeader><DialogTitle>New Purchase Order</DialogTitle><DialogDescription>Add supplier, items, expected delivery and notes. Prices are ex VAT; VAT is added when switched on.</DialogDescription></DialogHeader>
              <form className="grid gap-3" onSubmit={savePo}>
                <select name="supplier" aria-label="Supplier" required className="h-11 rounded-lg border px-3"><option value="">Select supplier...</option>{suppliers.map((supplier) => <option key={supplier} value={supplier}>{supplier}</option>)}</select>
                {supplierPickerHint(suppliers.length, suppliersError) ? (
                  <p role="status" className="-mt-1 flex flex-wrap items-center gap-2 text-sm text-amber-800 dark:text-amber-300">
                    {supplierPickerHint(suppliers.length, suppliersError)}
                    {suppliersError ? <Button type="button" variant="outline" size="sm" onClick={() => void loadSuppliers()}>Retry</Button> : <Link href="/suppliers" className="underline">Open Suppliers</Link>}
                  </p>
                ) : null}
                <PurchaseOrderLinesEditor lines={newLines} onChange={setNewLines} testIdPrefix="po-new-lines" />
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-4">
                    <VatToggle registered={vat.registered} checked={newPoVat} onChange={setNewVatOn} />
                    {vat.registered ? <VatRateSelect value={newPoChoice} disabled={!newPoVat} onChange={setNewVatChoice} /> : null}
                  </div>
                  <VatTotals totals={poDraftTotals(newLines, newPoChoice, { vatEnabled: newPoVat, standardRate: vat.standardRate })} vatEnabled={newPoVat} totalLabel="PO total" className="w-full max-w-xs space-y-1 rounded-lg bg-slate-50 p-4 text-sm" />
                </div>
                <label className="grid gap-1 text-xs text-slate-500">Expected delivery<Input name="expected_delivery" type="date" /></label>
                <Textarea name="notes" maxLength={2000} placeholder="Notes" />
                {has124 ? (
                  <div className="grid gap-2 rounded-lg border border-slate-200 p-3" data-testid="po-link">
                    <span className="text-xs text-slate-500">For quote / job (optional, internal: not on the supplier&apos;s PDF)</span>
                    {suggested.length ? (
                      <p role="status" data-testid="po-link-suggestion" className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                        Looks like a line on {suggested.map((target) => <Button key={target.id} type="button" variant="outline" size="sm" onClick={() => setNewLink(target)}>{linkLabel(target)}</Button>)}
                      </p>
                    ) : null}
                    <PurchaseOrderLinkPicker selected={newLink} active={newOpen} onPick={setNewLink} />
                    {newLink ? <label className="grid gap-1 text-xs text-slate-500">Part of this order for it, ex VAT (leave blank for the whole order)<Input type="number" step="0.01" min="0" inputMode="decimal" data-testid="po-linked-net" value={newLinkedNet} onChange={(event) => setNewLinkedNet(event.target.value)} /></label> : null}
                  </div>
                ) : null}
                <Button type="submit" disabled={saving} className="bg-brand text-brand-ink">{saving ? "Saving…" : "Save PO"}</Button>
              </form>
            </DialogContent>
          </Dialog>
          </div>
  );
  const filtersAndToolbar = (
      <>
        {listFilter ? <ListFilterNotice label={PO_FILTER_LABELS[listFilter] ?? listFilter} onClear={clearListFilter} /> : null}
      <><PhaseFilter value={phase} onChange={setPhase} counts={phaseCounts} />
        <FilterBar activeValues={[...filters]} options={[{ label: "All", value: "all" }, { label: "Draft", value: "draft" }, { label: "Issued", value: "issued" }, { label: "Sent", value: "sent" }, { label: "Confirmed", value: "confirmed" }, { label: "Awaiting Delivery", value: "awaiting" }, { label: "Received", value: "received" }, { label: "Cancelled", value: "cancelled" }]} onChange={setFilters} /></>
        <ListLookupBar who="Supplier" dateLabel="Order date" all={purchaseOrders} matching={matching} of={lookupOf} value={lookup} onChange={(picked) => { setLookup(picked); ticks.toolbar.onClear(); }} />
        <ListToolbar
          {...ticks.toolbar}
          onPrint={printSelected}
          printDisabled={!ticks.ticked.length}
          printTitle={ticks.ticked.length ? SUMMARY_PRINT_TITLE : "Select at least one purchase order"}
          exports={[
            { label: "CSV", title: scopeTitle, onSelect: () => void exportSpreadsheet("csv", "Purchase Orders", PURCHASE_ORDER_COLUMNS, exportScope, "purchase_orders") },
            { label: "Excel", title: scopeTitle, onSelect: () => void exportSpreadsheet("xlsx", "Purchase Orders", PURCHASE_ORDER_COLUMNS, exportScope, "purchase_orders") },
          ]}
          actions={<><Button variant="outline" disabled={saving || !selectedIds.length} title={selectedIds.length ? undefined : "Select at least one purchase order"} onClick={() => void markReceived(selectedIds)}>{saving ? "Saving…" : "Mark Selected Received"}</Button>
            <SelectedPurchaseOrderActions ticked={tickedOrders} disabled={saving || loading || updating} run={run} sendOne={emailPurchaseOrder} buildPdf={buildPurchaseOrderPdf} onSent={showSent} onTrouble={() => void loadPurchaseOrders()} />
            <Module4ArchiveSelected rows={tickedOrders} describe={describeForArchive} archive={archive} noun={{ one: "purchase order", many: "purchase orders" }} disabled={saving || loading || updating} onConfirmed={ticks.untick} /></>}
        />
      </>
  );
  const recordTable = (
      <Card><CardContent className="p-0"><Table data-view={view}>
            <TableHeader className="hidden md:table-header-group"><TableRow>
              <TableHead><SelectBox aria-label={`Select all ${visible.length} filtered purchase orders`} checked={ticks.drawnTicked} onChange={ticks.onHeader} /></TableHead>
              {isVisible("ref") ? <TableHead>PO Ref</TableHead> : null}{isVisible("supplier") ? <TableHead>Supplier</TableHead> : null}{isVisible("date") ? <TableHead>Order Date</TableHead> : null}{isVisible("delivery") ? <TableHead>Expected Delivery</TableHead> : null}{isVisible("value") ? <TableHead>{PO_TOTAL_LABEL}</TableHead> : null}{isVisible("status") ? <TableHead>Status</TableHead> : null}<TableHead>Actions</TableHead>
            </TableRow></TableHeader>
            <TableBody>{visible.map((po) => (
              <TableRow key={po.id} className={po.status === "received" ? "block bg-green-50 md:table-row" : "block md:table-row"}>
                <TableCell className="block md:table-cell"><SelectBox aria-label={`Select ${po.ref}`} checked={ticks.isTicked(po.id)} onChange={(event) => ticks.onTick(po.id, event)} /></TableCell>
                {isVisible("ref") ? <TableCell data-label="PO Ref" className="block font-mono font-semibold md:table-cell">{po.ref}</TableCell> : null}
                {isVisible("supplier") ? <TableCell data-label="Supplier" className="block md:table-cell">{po.supplier}</TableCell> : null}
                {isVisible("date") ? <TableCell data-label="Order Date" className="block md:table-cell"><DateWithMonth date={po.date} /></TableCell> : null}
                {isVisible("delivery") ? <TableCell data-label="Expected Delivery" className="block md:table-cell">{fmtDate(po.delivery)}</TableCell> : null}
                {isVisible("value") ? <TableCell data-label={PO_TOTAL_LABEL} className="block md:table-cell">{currency(purchaseOrderTotalIncVat(po, vat))}</TableCell> : null}
                {isVisible("status") ? <TableCell data-label="Status" className="block md:table-cell"><StatusBadge status={purchaseOrderStatusKey(po.status)} label={purchaseOrderStatusText(po.status)} className={po.status === "partial_received" ? undefined : "capitalize"} />{po.status === "received" && po.receivedAt ? <p className="mt-1 text-xs text-slate-500">Received {fmtDate(po.receivedAt)}</p> : null}</TableCell> : null}
                <TableCell data-actions className="block md:table-cell"><div className="flex flex-wrap items-center gap-2">
                  <div className="flex shrink-0 items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => setViewing(po)}>View</Button>
                    {archive.canManage ? <ArchiveButton id={po.id ? String(po.id) : undefined} phase={phaseFor(po)} manual={po.id ? archive.manual.get(String(po.id)) : undefined} onSet={archive.setState} /> : null}
                  </div>
                  <Button variant="outline" size="sm" onClick={() => startEdit(po)}>Edit</Button>
                  {po.status === "draft" ? <Button size="sm" disabled={saving} className="bg-brand text-brand-ink" onClick={() => setPoAction({ po, kind: "issue" })}>Issue</Button> : null}
                  {canRecordPurchaseOrderSent(po.status) && !po.sentAt ? <Button variant="outline" size="sm" disabled={saving} onClick={() => setPoAction({ po, kind: "sent" })}>Record Sent</Button> : null}
                  <Button variant="outline" size="sm" disabled={saving || !canReceivePurchaseOrder(po.status)} onClick={() => void markReceived([po.id])}>Mark Received</Button>
                  <Button asChild size="sm" className="bg-brand text-brand-ink"><Link href={`/purchase-orders/${encodeURIComponent(po.id)}/print`}>Print PO</Link></Button>
                </div></TableCell>
              </TableRow>
            ))}</TableBody>
          </Table></CardContent></Card>
  );
  const dialogs = (
      <>
        <Dialog open={Boolean(viewing)} onOpenChange={(open) => !open && setViewing(null)}><DialogContent className="max-h-[85vh] overflow-y-auto"><DialogHeader><DialogTitle>{viewing?.ref}</DialogTitle><DialogDescription>Purchase order detail</DialogDescription></DialogHeader>{viewing ? <div className="space-y-3 text-sm"><p><strong>Supplier:</strong> {viewing.supplier}</p><p><strong>Order date:</strong> {fmtDate(viewing.date)}</p><p><strong>Expected delivery:</strong> {fmtDate(viewing.delivery) || "Not set"}</p><p><strong>Value:</strong> {currency(viewing.value)}</p><p><strong>Status:</strong> {purchaseOrderStatusText(viewing.status)}</p>{viewing.link ? <p data-testid="po-view-link"><strong>For:</strong> {linkLabel(viewing.link)}{viewing.linkedNet !== null && viewing.linkedNet !== undefined ? ` (${currency(viewing.linkedNet)} of this order, ex VAT)` : ""}</p> : null}{viewing.receivedAt ? <p><strong>Received:</strong> {fmtDate(viewing.receivedAt)}</p> : null}{viewing.notes ? <p><strong>Notes:</strong> {viewing.notes}</p> : null}<PurchaseOrderLinesView items={viewing.items} /><GoodsInPanel purchaseOrderId={viewing.id} poRef={viewing.ref} status={viewing.status} items={viewing.items} onChanged={loadPurchaseOrders} inboxLink={inboxLink} /><MaterialCertsPanel purchaseOrderId={viewing.id} poRef={viewing.ref} status={viewing.status} items={viewing.items} jobNo={viewing.link?.kind === "job" ? viewing.link.ref : null} jobId={viewing.link?.kind === "job" ? viewing.link.id : null} inboxLink={inboxLink} /><PoLinkedEmails purchaseOrderId={viewing.id} poRef={viewing.ref} inboxEmailId={inboxLinkForPo(inboxLink, viewing.id)?.inboundEmailId ?? null} /><PoBillsLink purchaseOrderId={viewing.id} status={viewing.status} /><div className="flex flex-wrap gap-2"><Button onClick={() => window.open(`/purchase-orders/${encodeURIComponent(viewing.id)}/print`, "_blank")} className="bg-brand text-brand-ink">Print</Button><Button variant="outline" onClick={() => void downloadPurchaseOrderPdf(viewing)}>Download PDF</Button>{canEmailPurchaseOrder(viewing.status) && !viewing.id.startsWith("demo-") ? <Button variant="outline" onClick={() => void emailPurchaseOrder(viewing)}>Email to supplier</Button> : null}<PurchaseOrderUndo po={viewing} disabled={saving || loading || updating} goodsIn={goodsIn} archive={archive} onDone={showUndone} /></div>{viewing.id.startsWith("demo-") ? null : <DocumentAttachments parent={{ kind: "purchase_order", id: viewing.id }} canRemove />}</div> : null}<ActivityPanel key={viewing?.status} table="purchase_orders" recordId={viewing?.id} className="mt-4" /></DialogContent></Dialog>
        <Dialog open={Boolean(poAction)} onOpenChange={(open) => !open && setPoAction(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{poAction?.kind === "issue" ? `Issue ${poAction?.po.ref}?` : `Has ${poAction?.po.ref} gone to the supplier?`}</DialogTitle>
              <DialogDescription>{poAction?.kind === "issue" ? "Issuing fixes the supplier, items and value. The delivery date and notes can still change." : "Only confirm once it has actually been sent. This records the time."}</DialogDescription>
            </DialogHeader>
            {issueNotice ? (
              <p role="status" data-testid="supplier-order-notice" className={issueNotice.tone === "blocked" ? "text-sm font-medium text-red-700 dark:text-red-300" : "text-sm font-medium text-amber-800 dark:text-amber-300"}>
                {issueNotice.text}
              </p>
            ) : null}
            {poAction?.kind === "issue" ? <AiFinanceCheckPanel kind="purchase_order" id={poAction.po.id} /> : null}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setPoAction(null)}>{poAction?.kind === "issue" ? "Cancel" : "Not yet"}</Button>
              <Button className="bg-brand text-brand-ink" disabled={saving || issueNotice?.tone === "blocked"} onClick={() => poAction && void applyPoAction(poAction)}>{poAction?.kind === "issue" ? "Issue Purchase Order" : "I\u2019ve sent it"}</Button>
            </div>
          </DialogContent>
        </Dialog>
        <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)}>
          <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
            <DialogHeader><DialogTitle>Edit {editing?.ref}</DialogTitle><DialogDescription>Update supplier order details.</DialogDescription></DialogHeader>
            {editing ? (
              <div className="grid gap-3">
                {!canEditPoLines(editing.status) ? <p className="text-sm text-slate-600">Issued: the supplier, items and value are fixed. You can still change the delivery date and notes.</p> : null}
                <select value={editDraft.supplier} aria-label="Supplier" disabled={!canEditPoLines(editing.status)} className="h-11 rounded-lg border px-3" onChange={(event) => setEditDraft((draft) => ({ ...draft, supplier: event.target.value }))}>{(suppliers.includes(editing.supplier) ? suppliers : [editing.supplier, ...suppliers]).map((supplier) => <option key={supplier} value={supplier}>{supplier}</option>)}</select>
                <label className="grid gap-1 text-xs text-slate-500">Expected delivery<Input type="date" value={editDraft.delivery} onChange={(event) => setEditDraft((draft) => ({ ...draft, delivery: event.target.value }))} /></label>
                {canEditPoLines(editing.status) && editDraft.lines.length > 0 ? (
                  <div className="space-y-3">
                    <PurchaseOrderLinesEditor
                      lines={editDraft.lines}
                      onChange={(lines) => setEditDraft((draft) => ({ ...draft, lines }))}
                      testIdPrefix="po-edit-lines"
                    />
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex flex-wrap items-center gap-4">
                        <VatToggle registered={vat.registered} checked={editDraft.vatOn && vat.registered} onChange={(checked) => setEditDraft((draft) => ({ ...draft, vatOn: checked }))} />
                        {vat.registered ? <VatRateSelect value={editDraft.vatChoice} disabled={!(editDraft.vatOn && vat.registered)} onChange={(vatChoice) => setEditDraft((draft) => ({ ...draft, vatChoice }))} /> : null}
                      </div>
                      <VatTotals totals={poDraftTotals(editDraft.lines, editDraft.vatChoice, { vatEnabled: editDraft.vatOn && vat.registered, standardRate: vat.standardRate })} vatEnabled={editDraft.vatOn && vat.registered} totalLabel="PO total" className="w-full max-w-xs space-y-1 rounded-lg bg-slate-50 p-4 text-sm" />
                    </div>
                  </div>
                ) : (
                  <>
                    <label className="grid gap-1 text-xs text-slate-500">Order value (ex VAT){editHasItems ? " - set by the line items" : ""}<Input type="number" step="0.01" min="0" inputMode="decimal" disabled={editHasItems || !canEditPoLines(editing.status)} value={editDraft.value} onChange={(event) => setEditDraft((draft) => ({ ...draft, value: event.target.value }))} /></label>
                    {canEditPoLines(editing.status) ? <VatToggle registered={vat.registered} checked={editDraft.vatOn && vat.registered} onChange={(checked) => setEditDraft((draft) => ({ ...draft, vatOn: checked }))} /> : <PurchaseOrderLinesView items={editing.items} />}
                  </>
                )}
                <Textarea placeholder="Notes" maxLength={2000} value={editDraft.notes} onChange={(event) => setEditDraft((draft) => ({ ...draft, notes: event.target.value }))} />
                {has124 ? (
                  <div className="grid gap-2 rounded-lg border border-slate-200 p-3" data-testid="po-edit-link">
                    <span className="text-xs text-slate-500">For quote / job (optional, internal: not on the supplier&apos;s PDF)</span>
                    <PurchaseOrderLinkPicker selected={editDraft.link} active={Boolean(editing)} onPick={(link) => setEditDraft((draft) => ({ ...draft, link }))} />
                    {editDraft.link ? <label className="grid gap-1 text-xs text-slate-500">Part of this order for it, ex VAT (leave blank for the whole order)<Input type="number" step="0.01" min="0" inputMode="decimal" value={editDraft.linkedNet} onChange={(event) => setEditDraft((draft) => ({ ...draft, linkedNet: event.target.value }))} /></label> : null}
                  </div>
                ) : null}
                <Button disabled={saving} onClick={() => void saveEdit()} className="bg-brand text-brand-ink">{saving ? "Saving…" : "Save Changes"}</Button>
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
        <SendEmailDialog request={emailRequest} onClose={() => setEmailRequest(null)} />
      </>
  );

  return (
    <RoleGate allowed={["admin", "office"]}>
      <PurchaseOrdersRedesign
        actions={headerActions}
        demo={DEMO_MODE}
        tiles={[["Open POs", stats.open, OPEN_STATUSES], ["Overdue Delivery", stats.overdue, OPEN_STATUSES], ["Received This Month", stats.receivedMonth, ["received"]]]}
        filters={filters}
        chooseFilter={(values) => { if (!updating) setFilters(new Set(values)); }}
        controls={<UpdatingArea updating={updating} className="space-y-4">{filtersAndToolbar}</UpdatingArea>}
        records={<div inert={updating}>{recordTable}</div>}
        dialogs={dialogs}
        loading={loading}
        error={loadError}
        retry={() => void loadPurchaseOrders()}
        hasRecords={purchaseOrders.length > 0}
        hasVisible={visible.length > 0}
        showAll={() => { setFilters(new Set(["all"])); if (lookupWords(lookup, "supplier")) setPhase("all"); }}
        add={() => setNewPoOpen(true)}
      />
    </RoleGate>
  );

}
