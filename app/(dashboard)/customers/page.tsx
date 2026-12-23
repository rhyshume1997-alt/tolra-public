"use client";

/**
 * BOUNDARY (module 5, Customers): customer directory route.
 * Inputs: signed-in company context, saved customers, document-only names, customer credits, archive and chase pause state.
 * Outputs: Customers list (with tenant-scoped SWR cache and progressive parallel load), customer edit/add dialog, statement draft trigger.
 * Must not change: no customer mail sent without explicit approval; failed credit reads still display CUSTOMER_CREDITS_UNAVAILABLE.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { customersEmptyHint } from "@/lib/empty-hints";
import { toast } from "sonner";
import { Pencil, Plus } from "lucide-react";

import { ChasePauseControl, ChasePausedBadge, useChasePauses } from "@/components/chase/chase-pause";
import { DeliveryNotesFor } from "@/components/delivery-notes-for";
import { CustomersRedesign } from "@/components/customers/customers-redesign";
import { CustomerHistorySection } from "@/components/customers/customer-history-section";
import { ComplaintsLink } from "@/components/complaints/complaints-link";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { ColumnToggle } from "@/components/column-toggle";
import { ArchiveButton, PhaseFilter } from "@/components/phase-filter";
import { ListToolbar } from "@/components/list-toolbar";
import { ViewSwitcher } from "@/components/view-switcher";
import { useViewMode } from "@/lib/view-mode";
import { RoleGate } from "@/components/role-gate";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useColumnVisibility } from "@/lib/org-settings";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { type Phase, type PhaseFilterValue, useArchive } from "@/lib/archive";
import { auditEvent } from "@/lib/audit";
import {
  CUSTOMER_CHANGED,
  fetchCustomers,
  formatFailedCustomerSources,
  loadDemoCustomers,
  mergeKnownCustomers,
  newCustomerDraft,
  readDocumentCustomerNames,
  saveCustomer,
  type CustomerRecord,
  type DocumentNameReader,
  type KnownCustomer,
} from "@/lib/customers";
import { CUSTOMER_CREDITS_UNAVAILABLE, type CustomerCreditsState, loadCustomerCredits } from "@/lib/customer-credits";
import { DEMO_MODE } from "@/lib/demo";
import { invalidateDirectoryCache, readDirectoryCache, writeDirectoryCache } from "@/lib/directory-cache";
import { friendlyError } from "@/lib/friendly-error";
import { linkedRecordId } from "@/lib/record-link";
import { exportSpreadsheet } from "@/lib/export-records";
import { CUSTOMER_COLUMNS } from "@/lib/import-columns";
import { exportAllTitle } from "@/lib/spreadsheet";
import { gbp } from "@/lib/money";
import { supabase } from "@/lib/supabase";
import { useSaving } from "@/lib/use-saving";
import { useDatabaseHas073 } from "@/lib/use-database-has-073";
import { useUser } from "@/lib/use-user";
import { ValidationError } from "@/lib/validation/schemas";

const NOT_SAVED_LABEL = "Not saved as a customer yet";
const DOCUMENT_NAMES_LOADING = "Names found on documents are still loading.";
const DOCUMENT_NAMES_TRUNCATED = "Only part of the names found on documents (RFQs, quotes, sales orders, invoices, jobs, delivery notes and credit notes) could be listed: some may be missing here.";

type CachedCustomersSnapshot = {
  customers: KnownCustomer[];
  namesTruncated: boolean;
  failedSources: string[];
  creditsState: CustomerCreditsState;
};

export default function CustomersPage() {
  const { profile } = useUser();
  const orgId = profile?.organization_id ?? null;
  const cachedOnMount = !supabase && DEMO_MODE ? null : readDirectoryCache<CachedCustomersSnapshot>(orgId, "customers");
  const redesign = useCompanyUiSwitch("ui-customers-v2:on");
  const { isVisible } = useColumnVisibility("customers");
  // Cards / List / Table, remembered per person (lib/view-mode; styles in app/globals.css [data-view]).
  const [view, setView] = useViewMode("customers", "table");
  const [customers, setCustomers] = useState<KnownCustomer[]>(cachedOnMount?.customers ?? []);
  const [loading, setLoading] = useState(!cachedOnMount);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CustomerRecord | null>(null);
  const chasePauses = useChasePauses();
  /** Customer credit by customer name (migration 034): what they have paid or been credited beyond their invoices. */
  const [creditsState, setCreditsState] = useState<CustomerCreditsState>(() => cachedOnMount?.creditsState ?? { status: "loaded", credits: new Map() });
  const credits = creditsState.status === "loaded" ? creditsState.credits : null;
  /** Names on documents with no customer record are listed but are not exported: an export holds saved customers only. */
  const savedCustomers = customers.filter((customer) => !customer.notSaved);
  /** A document table had more rows than the list reads: some names found only on documents may be missing. */
  const [namesTruncated, setNamesTruncated] = useState(() => cachedOnMount?.namesTruncated ?? false);
  /** Document tables that could not be read during discovery: warned explicitly rather than omitted silently. */
  const [failedSources, setFailedSources] = useState<string[]>(() => cachedOnMount?.failedSources ?? []);
  const sourceWarning = formatFailedCustomerSources(failedSources);
  /** The names on documents are still being read: the list shows, but it is not finished and says so. */
  const [namesLoading, setNamesLoading] = useState(true);
  /** The saved customers were read from the database since this page opened: until then the list may be the cached copy. */
  const [savedRead, setSavedRead] = useState(false);
  const { saving, run } = useSaving();
  /** The customer's mobile needs migration 073: a new customer offers it only once the database has it. */
  const has073 = useDatabaseHas073() === true;
  // Archive / Unarchive (migration 100, as 028's records): an archived customer leaves the pickers and this default list; nothing is
  // deleted, and documents that name it keep showing it. Names found only on documents can't be archived (there is no record).
  const archive = useArchive("customers");
  const [phase, setPhase] = useState<PhaseFilterValue>("open");
  const phaseFor = (customer: KnownCustomer): Phase => (customer.id && archive.manual.get(customer.id) === "archived" ? "archived" : "open");
  const phaseCounts = useMemo(() => {
    const archived = customers.filter((customer) => customer.id && archive.manual.get(customer.id) === "archived").length;
    return { open: customers.length - archived, done: 0, archived };
  }, [customers, archive.manual]);
  const shown = customers.filter((customer) => phase === "all" || phaseFor(customer) === phase);
  // Nothing to list yet is not "none" while names are still being read (a name on a document is never archived, so Archived is known).
  const listLoading = loading || (namesLoading && !shown.length && phase !== "archived");
  const countsKnown = !namesLoading || phaseCounts.open > 0;

  const loadSeqRef = useRef(0);
  const statementKeys = useRef(new Map<string, string>());
  async function draftStatement(id: string) {
    await run(async () => {
      try {
        const key = statementKeys.current.get(id) ?? crypto.randomUUID();
        statementKeys.current.set(id, key);
        const response = await fetch("/api/email/statement", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ customer_id: id, idempotency_key: key }) });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? "Could not prepare the statement.");
        toast.success("Statement saved in Approvals. Check it there before sending; nothing was sent.");
      } catch (err) { toast.error(err instanceof Error ? err.message : "Could not prepare the statement."); }
    });
  }

  const load = useCallback(async (options?: { silent?: boolean }) => {
    const seq = ++loadSeqRef.current;
    const silent = options?.silent === true;
    if (!silent) setLoading(true);
    setNamesLoading(true);
    setError(null);
    try {
      // Trust the database, including an empty result. Sample rows only exist in DEMO_MODE.
      if (!supabase && DEMO_MODE) {
        const demo = await loadDemoCustomers();
        if (seq !== loadSeqRef.current) return;
        setCustomers(demo);
        setNamesTruncated(false);
        setFailedSources([]);
        setCreditsState({ status: "loaded", credits: new Map() });
        setSavedRead(true);
        setNamesLoading(false);
        setLoading(false);
        return;
      }
      // Start all three independent reads together. Saved customers paint with their credits (or the credits warning), so large
      // historical document tables never block the list and a credit is never missing from it without a word.
      const savedPromise = fetchCustomers();
      const docNamesPromise = supabase
        ? readDocumentCustomerNames(supabase as unknown as DocumentNameReader)
        : Promise.resolve({ names: [] as string[], truncated: false, failedSources: [] as string[] });
      const creditsPromise = supabase
        ? loadCustomerCredits(supabase)
        : Promise.resolve<CustomerCreditsState>({ status: "loaded", credits: new Map() });

      const [saved, nextCredits] = await Promise.all([savedPromise, creditsPromise]);
      if (seq !== loadSeqRef.current) return;
      // Until the document names are read again, the ones already listed stay.
      setCustomers((listed) => mergeKnownCustomers(saved, listed.filter((customer) => customer.notSaved).map((customer) => customer.name)));
      setCreditsState(nextCredits);
      setSavedRead(true);
      setLoading(false);

      const docNames = await docNamesPromise;
      if (seq !== loadSeqRef.current) return;
      const merged = mergeKnownCustomers(saved, docNames.names);
      setCustomers(merged);
      setNamesTruncated(docNames.truncated);
      setFailedSources(docNames.failedSources);
      setNamesLoading(false);
      writeDirectoryCache<CachedCustomersSnapshot>(orgId, "customers", {
        customers: merged,
        namesTruncated: docNames.truncated,
        failedSources: docNames.failedSources,
        creditsState: nextCredits,
      });
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(friendlyError(err, "Couldn't load customers."));
      setNamesLoading(false);
      setLoading(false);
    }
  }, [orgId]);

  useEffect(() => {
    const cached = !supabase && DEMO_MODE ? null : readDirectoryCache<CachedCustomersSnapshot>(orgId, "customers");
    if (cached) {
      setCustomers(cached.customers);
      setNamesTruncated(cached.namesTruncated);
      setFailedSources(cached.failedSources);
      setCreditsState(cached.creditsState);
      setLoading(false);
      void load({ silent: true });
    } else {
      setCustomers([]); // load() keeps the document names already listed: never another company's
      void load();
    }
    return () => { loadSeqRef.current += 1; };
  }, [load, orgId]);

  // A link from the global search names a customer as /customers?customer=<id>: once the list has been read (not the cached copy), open that customer (once).
  const linkedCustomerDone = useRef(false);
  useEffect(() => {
    if (linkedCustomerDone.current || loading || !savedRead) return;
    linkedCustomerDone.current = true;
    const id = linkedRecordId(window.location.search, "customer");
    if (!id) return;
    window.history.replaceState(null, "", window.location.pathname);
    const found = customers.find((customer) => customer.id === id);
    if (found) setEditing(found);
    else toast.info("That customer isn't in your list any more.");
  }, [loading, savedRead, customers]);

  /** A new customer's form; the traceable default (082) is offered once the database has it (a saved customer was read with it). */
  const newDraft = (name: string): CustomerRecord => ({
    ...newCustomerDraft(name, has073),
    ...(customers.some((customer) => customer.traceableDefault !== undefined) ? { traceableDefault: false } : {}),
  });

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    const next: CustomerRecord = {
      id: editing.id,
      // The version it was read at: the save is refused if someone else changed it since (lib/customers saveCustomer).
      ...(editing.updatedAt ? { updatedAt: editing.updatedAt } : {}),
      name: String(form.get("name") || "").trim(),
      contactName: String(form.get("contact_name") || ""),
      email: String(form.get("email") || ""),
      phone: String(form.get("phone") || ""),
      address: String(form.get("address") || ""),
      notes: String(form.get("notes") || ""),
      // Sent only when the form offered it (it was read, or this is a new customer and the database has it).
      ...(editing.mobile === undefined ? {} : { mobile: String(form.get("mobile") || "") }),
      // 082: sent only when it was read (or offered to a new customer once the database has it).
      ...(editing.traceableDefault === undefined ? {} : { traceableDefault: form.get("traceable_default") === "on" }),
    };
    if (!next.name) { toast.error("Enter a customer name."); return; }
    await run(async () => {
      try {
        const saved = await saveCustomer(next);
        void auditEvent({ action: editing.id ? "UPDATE" : "CREATE", entityTable: "customers", entityId: saved.id, oldData: editing.id ? editing : undefined, newData: saved });
        toast.success(editing.id ? "Customer updated" : "Customer added");
        setEditing(null);
        invalidateDirectoryCache(orgId, "customers");
        await load();
      } catch (err) {
        toast.error(err instanceof ValidationError ? err.message : friendlyError(err, "Could not save customer"));
        // Someone else changed it since it was read (E6): show what they saved; the edit is made again on the fresh record.
        if (err instanceof ValidationError && err.message === CUSTOMER_CHANGED) {
          setEditing(null);
          invalidateDirectoryCache(orgId, "customers");
          await load();
        }
      }
    });
  }

  const toolbar = (
    <ListToolbar
          visibleCount={shown.length}
          selectedCount={0}
          buttonClassName="min-h-11"
          exports={[
            { label: "CSV", title: exportAllTitle("customer", savedCustomers.length), onSelect: () => void exportSpreadsheet("csv", "Customers", CUSTOMER_COLUMNS, savedCustomers, "customers") },
            { label: "Excel", title: exportAllTitle("customer", savedCustomers.length), onSelect: () => void exportSpreadsheet("xlsx", "Customers", CUSTOMER_COLUMNS, savedCustomers, "customers") },
          ]}
        />
  );
  const phaseFilter = countsKnown ? (
    <PhaseFilter value={phase} onChange={setPhase} counts={phaseCounts} phases={["open", "archived", "all"]} labels={{ open: "Active" }} />
  ) : null;
  const dialog = (
    <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)}>
          <DialogContent className="max-h-[85vh] overflow-y-auto">
            <DialogHeader><DialogTitle>{editing?.id ? "Edit customer" : "Add customer"}</DialogTitle><DialogDescription>Customer contact details.</DialogDescription></DialogHeader>
            {editing?.id ? <CustomerHistorySection customerId={editing.id} customerName={editing.name} /> : null}
            {editing ? (
              <form key={editing.id || "new"} onSubmit={submit} className="grid gap-3">
                <Input name="name" placeholder="Customer name" defaultValue={editing.name} required />
                <Input name="contact_name" placeholder="Contact name" defaultValue={editing.contactName} />
                <div className="grid gap-3 md:grid-cols-2"><Input name="email" type="email" placeholder="Email" defaultValue={editing.email} /><Input name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="Phone" defaultValue={editing.phone} /></div>
                {editing.mobile !== undefined ? <Input name="mobile" type="tel" inputMode="tel" autoComplete="tel" placeholder="Mobile" maxLength={40} defaultValue={editing.mobile} /> : null}
                <Textarea name="address" placeholder="Address" defaultValue={editing.address} />
                <Textarea name="notes" placeholder="Notes" defaultValue={editing.notes} />
                {editing.traceableDefault !== undefined ? (
                  <label className="flex items-start gap-2 text-sm text-slate-700">
                    <input type="checkbox" name="traceable_default" defaultChecked={editing.traceableDefault} className="mt-1 size-4" />
                    <span><span className="font-medium">Traceable material</span> <span className="block text-xs text-slate-500">New jobs for this customer need the material cert no. and heat/cast no. before the inspection can pass.</span></span>
                  </label>
                ) : null}
                <Button type="submit" disabled={saving} className="bg-brand text-brand-ink hover:bg-brand-hover">{saving ? "Saving..." : "Save Customer"}</Button>
              </form>
            ) : null}
            {editing?.id ? <DeliveryNotesFor query={{ customerId: editing.id, customerName: editing.name }} /> : null}
            {editing?.id ? <ChasePauseControl target={{ kind: "customer", id: editing.id, name: editing.name }} onChange={() => void chasePauses.reload()} /> : null}
          </DialogContent>
        </Dialog>
  );

  if (redesign) {
    return (
      <RoleGate allowed={["admin", "office"]}>
        <CustomersRedesign
          customers={shown}
          isVisible={isVisible}
          view={view}
          setView={setView}
          loading={listLoading}
          error={error}
          load={load}
          emptyTitle={customers.length ? (phase === "archived" ? "No archived customers." : "Every customer is archived: see Show > Archived.") : "No customers yet."}
          emptyDetail={customers.length ? undefined : customersEmptyHint()}
          pendingNote={namesLoading && !loading ? DOCUMENT_NAMES_LOADING : undefined}
          notice={namesTruncated ? DOCUMENT_NAMES_TRUNCATED : undefined}
          sourceWarning={sourceWarning}
          creditNotice={creditsState.status === "unavailable" ? CUSTOMER_CREDITS_UNAVAILABLE : undefined}
          add={() => setEditing(newDraft(""))}
          toolbar={<>{toolbar}<ComplaintsLink /></>}
          phaseFilter={phaseFilter}
          dialog={dialog}
          details={(customer) => (
            <>
              {customer.notSaved && <span className="block text-xs font-normal" data-testid="customer-not-saved">{NOT_SAVED_LABEL}</span>}
              {credits?.get(customer.name) ? <span className="block text-xs font-normal text-amber-700" data-testid="customer-credit">Customer credit {gbp(credits.get(customer.name) ?? 0, 2)}</span> : null}
              {chasePauses.customers.has(customer.name.trim().toLowerCase()) && <ChasePausedBadge />}
            </>
          )}
          actions={(customer) => customer.notSaved ? (
            <Button variant="outline" onClick={() => setEditing(newDraft(customer.name))}>Add customer</Button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => setEditing(customer)} disabled={!customer.id}>Edit</Button>
              {customer.id && !DEMO_MODE && <Button variant="outline" disabled={saving} onClick={() => void draftStatement(customer.id!)}>Draft statement</Button>}
              {archive.canManage && <ArchiveButton id={customer.id} phase={phaseFor(customer)} manual={customer.id ? archive.manual.get(customer.id) : undefined} onSet={archive.setState} />}
            </div>
          )}
        />
      </RoleGate>
    );
  }

  return (
    <RoleGate allowed={["admin", "office"]}>
      <div className="space-y-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div><h1 className="page-title">Customers</h1><p className="mt-2 text-sm text-slate-500">The companies we sell to. Used on quotes, sales orders and invoices.</p></div>
          <div className="flex flex-wrap items-center gap-2"><ComplaintsLink /><ColumnToggle tableKey="customers" /><ViewSwitcher value={view} onChange={setView} /><Button className="min-h-11 bg-brand text-brand-ink hover:bg-brand-hover" onClick={() => setEditing(newDraft(""))}><Plus className="size-4" /> New customer</Button></div>
        </div>
        {toolbar}
        {phaseFilter}
        {error ? <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button onClick={() => void load()} className="font-semibold underline">Retry</button></div> : null}
        {namesLoading && !loading ? <p role="status" className="text-sm text-slate-500" data-testid="customer-names-loading">{DOCUMENT_NAMES_LOADING}</p> : null}
        {namesTruncated ? <p className="text-sm text-amber-800" data-testid="customer-names-truncated">{DOCUMENT_NAMES_TRUNCATED}</p> : null}
        {sourceWarning ? <p className="text-sm text-amber-800" data-testid="customer-sources-incomplete">{sourceWarning}</p> : null}
        {creditsState.status === "unavailable" ? <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="customer-credits-unavailable">{CUSTOMER_CREDITS_UNAVAILABLE} <button type="button" onClick={() => void load()} className="font-semibold underline">Retry</button></div> : null}
        {listLoading ? <Skeleton className="h-72" /> : (
          <Card><CardContent className="p-0">
            <Table data-view={view}>
              <TableHeader className="hidden md:table-header-group"><TableRow>{isVisible("name") ? <TableHead>Name</TableHead> : null}{isVisible("contact") ? <TableHead>Contact</TableHead> : null}{isVisible("email") ? <TableHead>Email</TableHead> : null}{isVisible("phone") ? <TableHead>Phone</TableHead> : null}{isVisible("address") ? <TableHead>Address</TableHead> : null}<TableHead>Actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {shown.map((customer) => (
                  <TableRow key={customer.id || customer.name} className="block md:table-row">
                    {isVisible("name") ? <TableCell data-label="Name" className="block font-semibold md:table-cell">{customer.name}{customer.notSaved ? <span className="block text-xs font-normal text-slate-500" data-testid="customer-not-saved">{NOT_SAVED_LABEL}</span> : null}{credits?.get(customer.name) ? <span className="block text-xs font-normal text-amber-700" data-testid="customer-credit">Customer credit {gbp(credits.get(customer.name) ?? 0, 2)}</span> : null}{chasePauses.customers.has(customer.name.trim().toLowerCase()) ? <span className="block font-normal"><ChasePausedBadge /></span> : null}</TableCell> : null}
                    {isVisible("contact") ? <TableCell data-label="Contact" className="block md:table-cell">{customer.contactName || "-"}</TableCell> : null}
                    {isVisible("email") ? <TableCell data-label="Email" className="block md:table-cell">{customer.email || "-"}</TableCell> : null}
                    {isVisible("phone") ? <TableCell data-label="Phone" className="block md:table-cell">{customer.phone || "-"}{customer.mobile ? <span className="block text-xs text-slate-600">Mobile {customer.mobile}</span> : null}</TableCell> : null}
                    {isVisible("address") ? <TableCell data-label="Address" className="block md:table-cell">{customer.address || "-"}</TableCell> : null}
                    <TableCell data-actions className="block md:table-cell">{customer.notSaved
                      ? <Button variant="outline" size="sm" onClick={() => setEditing(newDraft(customer.name))}><Plus className="size-3.5" /> Add customer</Button>
                      : <div className="flex flex-wrap gap-2">{customer.id && !DEMO_MODE ? <Button variant="outline" size="sm" disabled={saving} onClick={() => void draftStatement(customer.id!)}>Draft statement</Button> : null}<Button variant="outline" size="sm" onClick={() => setEditing(customer)} disabled={!customer.id} title={customer.id ? undefined : "Demo data cannot be edited"}><Pencil className="size-3.5" /> Edit</Button>{archive.canManage ? <ArchiveButton id={customer.id} phase={phaseFor(customer)} manual={customer.id ? archive.manual.get(customer.id) : undefined} onSet={archive.setState} /> : null}</div>}</TableCell>
                  </TableRow>
                ))}
                {!customers.length ? <TableRow><TableCell colSpan={6} className="py-8 text-center text-slate-500">No customers yet. {customersEmptyHint()}</TableCell></TableRow> : null}
                {customers.length && !shown.length ? <TableRow><TableCell colSpan={6} className="py-8 text-center text-slate-500">{phase === "archived" ? "No archived customers." : "Every customer is archived: see Show > Archived."}</TableCell></TableRow> : null}
              </TableBody>
            </Table>
          </CardContent></Card>
        )}
        {dialog}
      </div>
    </RoleGate>
  );
}
