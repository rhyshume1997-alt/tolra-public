"use client";

/**
 * BOUNDARY (module 5, Customers): customer directory route.
 * Inputs: signed-in company context, saved customers, document-only names, customer credits, archive and chase pause state.
 * Outputs: Customers list (with tenant-scoped SWR cache and progressive parallel load), customer edit/add dialog, statement draft trigger.
 * Must not change: no customer mail sent without explicit approval; failed credit reads still display CUSTOMER_CREDITS_UNAVAILABLE; the
 * list kept from the last visit can be looked at and narrowed with Show, not used, until this visit's own read is in; the names found on
 * documents are read once the saved customers are on screen, and those of the last five minutes are listed at once on a return visit; that they are
 * still being read is said until they are in; an
 * incomplete reading of them is said, takes no listed name away and is never kept; `watch` names everything `details` and `actions` show, so that a
 * row is never left out of date behind an open box.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openedByTap } from "@/lib/early-read";
import { customersEmptyHint } from "@/lib/empty-hints";
import { toast } from "sonner";

import { ChasePauseControl, ChasePausedBadge, useChasePauses } from "@/components/chase/chase-pause";
import { DeliveryNotesFor } from "@/components/delivery-notes-for";
import { CustomersRedesign } from "@/components/customers/customers-redesign";
import { CustomerStatementActions } from "@/components/customers/customer-statement-actions";
import { CustomerHistorySection } from "@/components/customers/customer-history-section";
import { DuplicateNameNote, JoinCustomersDialog } from "@/components/customers/join-customers-dialog";
import { ComplaintsLink } from "@/components/complaints/complaints-link";
import { ArchiveButton, PhaseFilter } from "@/components/phase-filter";
import { ListToolbar } from "@/components/list-toolbar";
import { useViewMode } from "@/lib/view-mode";
import { RoleGate } from "@/components/role-gate";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useColumnVisibility } from "@/lib/org-settings";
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
import { customersForVisit } from "@/lib/customers/early-read";
import { type SavedCustomer, customerNameProblem, duplicateGroups } from "@/lib/customers/join";
import { CUSTOMER_CREDITS_UNAVAILABLE, type CustomerCreditsState, loadCustomerCredits } from "@/lib/customer-credits";
import { DEMO_MODE } from "@/lib/demo";
import { invalidateDirectoryCache, readDirectoryCache, writeDirectoryCache } from "@/lib/directory-cache";
import { friendlyError } from "@/lib/friendly-error";
import { useKeptView, viewOwner } from "@/lib/kept-view";
import { nameKey } from "@/lib/list-lookup";
import { linkedRecordId } from "@/lib/record-link";
import { exportSpreadsheet } from "@/lib/export-records";
import { CUSTOMER_COLUMNS } from "@/lib/import-columns";
import { exportAllTitle } from "@/lib/spreadsheet";
import { gbp } from "@/lib/money";
import { supabase } from "@/lib/supabase";
import { useSaving } from "@/lib/use-saving";
import { useDatabaseHas073 } from "@/lib/use-database-has-073";
import { useDatabaseHasFunction } from "@/lib/use-database-has-function";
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
type DocumentNames = Awaited<ReturnType<typeof readDocumentCustomerNames>>;

/** Once the browser has a moment to spare, so what was just put on screen is drawn first. */
const spareMoment = () => new Promise<void>((resolve) => {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(() => resolve(), { timeout: 1_000 });
  else window.setTimeout(resolve, 0);
});

export default function CustomersPage() {
  const { profile, activeRole, session } = useUser();
  const orgId = profile?.organization_id ?? null;
  const cachedOnMount = !supabase && DEMO_MODE ? null : readDirectoryCache<CachedCustomersSnapshot>(orgId, "customers");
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
  const owner = viewOwner(profile);
  const [phase, setPhase] = useKeptView<PhaseFilterValue>(owner, "customers", "phase", "open");
  const phaseFor = useCallback((customer: KnownCustomer): Phase => (customer.id && archive.manual.get(customer.id) === "archived" ? "archived" : "open"), [archive.manual]);
  const phaseCounts = useMemo(() => {
    const archived = customers.filter((customer) => customer.id && archive.manual.get(customer.id) === "archived").length;
    return { open: customers.length - archived, done: 0, archived };
  }, [customers, archive.manual]);
  // Saved records with one name (archived ones count): shown, and joined by an admin, once the database can join them (proposal p202).
  const [joining, setJoining] = useState<SavedCustomer[] | null>(null);
  const duplicates = useMemo(() => duplicateGroups(customers), [customers]);
  const joinReady = useDatabaseHasFunction("join_duplicate_customer", duplicates.size > 0 && !DEMO_MODE);
  const canJoin = joinReady && activeRole === "admin" && !session?.support && !session?.read_only;
  const archivedIds = useMemo(() => new Set([...archive.manual].filter(([, state]) => state === "archived").map(([id]) => id)), [archive.manual]);
  const sameName = (customer: KnownCustomer) => (joinReady && !customer.notSaved && phaseFor(customer) !== "archived" ? duplicates.get(nameKey(customer.name)) : undefined);
  const shown = useMemo(() => customers.filter((customer) => phase === "all" || phaseFor(customer) === phase), [customers, phase, phaseFor]);
  const [tapped] = useState(() => openedByTap("/customers"));
  /** Last visit's list is on screen while this visit's is read. */
  const updating = !loading && !error && !savedRead && customers.length > 0;
  // Nothing to list yet is not "none" while names are still being read (a name on a document is never archived, so Archived is known).
  const listLoading = loading || (!shown.length && ((!savedRead && !error) || (namesLoading && phase !== "archived")));
  const countsKnown = (savedRead && !namesLoading) || phaseCounts.open > 0;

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

  /** `visit`: the page was just opened, rather than something on it having asked for the list again. */
  const load = useCallback(async (options?: { silent?: boolean; visit?: boolean }) => {
    const seq = ++loadSeqRef.current;
    const silent = options?.silent === true;
    if (!silent) setLoading(true);
    // Opening the page lists the names read from the documents in the last five minutes.
    const keptNames = options?.visit ? readDirectoryCache<DocumentNames>(orgId, "document_customers") : null;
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
      // Saved customers paint with their credits (or the credits warning), so a credit is never missing from the list without a word. On opening
      // the page the large historical document tables are read once the list is on screen: on a phone's connection they hold it up.
      const ask = () => {
        const savedPromise = fetchCustomers();
        const creditsPromise = supabase
          ? loadCustomerCredits(supabase)
          : Promise.resolve<CustomerCreditsState>({ status: "loaded", credits: new Map() });
        return Promise.all([savedPromise, creditsPromise]);
      };
      const readNames = () => (supabase
        ? readDocumentCustomerNames(supabase as unknown as DocumentNameReader)
        : Promise.resolve<DocumentNames>({ names: [], truncated: false, failedSources: [] }));
      const docNamesPromise = options?.visit ? null : readNames();
      const [saved, nextCredits] = await (options?.visit ? customersForVisit(owner, ask) : ask());
      if (seq !== loadSeqRef.current) return;
      // Until the document names are read again, the ones already listed stay.
      setCustomers((listed) => mergeKnownCustomers(saved, [...(keptNames?.names ?? []), ...listed.filter((customer) => customer.notSaved).map((customer) => customer.name)]));
      setCreditsState(nextCredits);
      setSavedRead(true);
      setLoading(false);

      if (!docNamesPromise) {
        await spareMoment();
        if (seq !== loadSeqRef.current) return;
      }
      const read = await (docNamesPromise ?? readNames());
      if (seq !== loadSeqRef.current) return;
      const complete = !read.failedSources.length;
      // A document table that couldn't be read takes away none of the names listed from it a moment ago; which one is said.
      const docNames = complete || !keptNames ? read : { ...read, names: [...keptNames.names, ...read.names], truncated: read.truncated || keptNames.truncated };
      const merged = mergeKnownCustomers(saved, docNames.names);
      setCustomers(merged);
      setNamesTruncated(docNames.truncated);
      setFailedSources(docNames.failedSources);
      setNamesLoading(false);
      if (complete) writeDirectoryCache<DocumentNames>(orgId, "document_customers", { ...docNames, names: [...new Set(docNames.names)] });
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
  }, [orgId, owner]);

  useEffect(() => {
    const cached = !supabase && DEMO_MODE ? null : readDirectoryCache<CachedCustomersSnapshot>(orgId, "customers");
    setSavedRead(false);
    if (cached) {
      setCustomers(cached.customers);
      setNamesTruncated(cached.namesTruncated);
      setFailedSources(cached.failedSources);
      setCreditsState(cached.creditsState);
      setLoading(false);
      void load({ silent: true, visit: true });
    } else {
      setCustomers([]); // load() keeps the document names already listed: never another company's
      void load({ visit: true });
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
        const taken = await customerNameProblem(next.name, editing);
        if (taken) { toast.error(taken); return; }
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

  function joined() {
    setJoining(null);
    invalidateDirectoryCache(orgId, "customers");
    void load();
    void archive.retry();
    void chasePauses.reload();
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

  return (
    <RoleGate allowed={["admin", "office"]}>
      <CustomersRedesign
        customers={shown}
        isVisible={isVisible}
        view={view}
        setView={setView}
        loading={listLoading}
        updating={updating}
        tapped={tapped}
        owner={owner}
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
        dialog={<>{dialog}{joining ? <JoinCustomersDialog group={joining} archived={archivedIds} onClose={() => setJoining(null)} onJoined={joined} /> : null}</>}
        covered={Boolean(editing || joining)}
        watch={[credits, chasePauses.customers, duplicates, joinReady, canJoin, archive.manual, archive.canManage, saving]}
        details={(customer) => (
          <>
            {customer.notSaved && <span className="block text-xs font-normal" data-testid="customer-not-saved">{NOT_SAVED_LABEL}</span>}
            {sameName(customer) ? <DuplicateNameNote count={sameName(customer)!.length} canJoin={canJoin} /> : null}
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
            <CustomerStatementActions customerId={customer.id} customerName={customer.name} disabled={saving} />
            {canJoin && sameName(customer) ? <Button variant="outline" disabled={saving} onClick={() => setJoining(sameName(customer)!)}>Join duplicates</Button> : null}
            {archive.canManage && <ArchiveButton id={customer.id} phase={phaseFor(customer)} manual={customer.id ? archive.manual.get(customer.id) : undefined} onSet={archive.setState} />}
          </div>
        )}
      />
    </RoleGate>
  );
}
