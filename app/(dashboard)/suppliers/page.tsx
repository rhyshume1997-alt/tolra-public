"use client";

/**
 * BOUNDARY (module 5, Suppliers): live suppliers directory route (new view only).
 * Inputs: signed-in company context, live supplier rows, edit/delete actions, and role permissions.
 * Outputs: Suppliers list with tenant-scoped SWR cache for instant tab switches and background revalidation.
 * Must not change: admin/office RoleGate, status-change admin restriction, audit logging, and confirmation on delete.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { SuppliersRedesign } from "@/components/suppliers/suppliers-redesign";
import { SupplierScorecardSection } from "@/components/suppliers/supplier-scorecard-section";
import { StatusBadge } from "@/components/status-badge";
import { ListToolbar } from "@/components/list-toolbar";
import { RoleGate } from "@/components/role-gate";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useColumnVisibility } from "@/lib/org-settings";
import { Textarea } from "@/components/ui/textarea";
import { auditEvent } from "@/lib/audit";
import { DEMO_MODE } from "@/lib/demo";
import { invalidateDirectoryCache, readDirectoryCache, writeDirectoryCache } from "@/lib/directory-cache";
import { friendlyError } from "@/lib/friendly-error";
import { viewOwner } from "@/lib/kept-view";
import { exportSpreadsheet } from "@/lib/export-records";
import { SUPPLIER_COLUMNS } from "@/lib/import-columns";
import { exportAllTitle } from "@/lib/spreadsheet";
import { supabase } from "@/lib/supabase";
import { useSaving } from "@/lib/use-saving";
import { deleteSupplierFromSupabase, fetchSuppliersFromSupabase, saveSupplierToSupabase, type SupplierRecord } from "@/lib/supabase-business";
import { canChangeSupplierStatus, isSupplierStatus, SUPPLIER_STATUS_BADGE, SUPPLIER_STATUS_LABELS, SUPPLIER_STATUSES } from "@/lib/supplier-status";
import { suppliersForVisit } from "@/lib/suppliers/early-read";
import { useUser } from "@/lib/use-user";
import { useViewMode } from "@/lib/view-mode";
import { ValidationError } from "@/lib/validation/validation-error";

// Placeholder rows, shown only when DEMO_MODE is on and Supabase is not configured.
const demoSuppliers: SupplierRecord[] = [
  { name: "Steel Supplies", email: "sales@steelsupplies.example" },
  { name: "Industrial Metals", email: "sales@industrialmetals.example" },
  { name: "Copper & Brass", email: "sales@copperbrass.example" },
  { name: "Aerospace Materials", email: "orders@aerospacematerials.example" },
  { name: "MetalSupplies", email: "orders@metalsupplies.example" },
];

export default function SuppliersPage() {
  const { activeRole, profile } = useUser();
  const orgId = profile?.organization_id ?? null;
  const owner = viewOwner(profile);
  const cachedOnMount = !supabase && DEMO_MODE ? null : readDirectoryCache<SupplierRecord[]>(orgId, "suppliers");
  const { isVisible } = useColumnVisibility("suppliers");
  // Cards / List / Table, remembered per person (lib/view-mode; styles in app/globals.css [data-view]).
  const [view, setView] = useViewMode("suppliers", "table");
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>(() => cachedOnMount ?? []);
  const [loading, setLoading] = useState(() => !cachedOnMount);
  // The rows kept from the last visit can be read at once; Edit and Delete wait for this visit's own read, so what a colleague saved since is never written over.
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<SupplierRecord | null>(null);
  const { saving, run } = useSaving();
  /** The status (migration 082) is offered once the database has it: some supplier was read with one, or this one was. */
  const statusAvailable = suppliers.some((supplier) => supplier.supplierStatus !== undefined);
  /** Only an admin changes a status (the database refuses anyone else); the office sees it, read only, and never sends it. */
  const canSetStatus = canChangeSupplierStatus(activeRole);
  const loadSeqRef = useRef(0);

  /** `visit`: the page was just opened, rather than something on it having asked for the list again. */
  const load = useCallback(async (options?: { silent?: boolean; visit?: boolean }) => {
    const seq = ++loadSeqRef.current;
    const silent = options?.silent === true;
    if (!silent) setLoading(true);
    setError(null);
    try {
      const next = !supabase && DEMO_MODE ? demoSuppliers : await (options?.visit ? suppliersForVisit(owner, fetchSuppliersFromSupabase) : fetchSuppliersFromSupabase());
      if (seq !== loadSeqRef.current) return;
      setSuppliers(next);
      setFresh(true);
      if (supabase) writeDirectoryCache(orgId, "suppliers", next);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(friendlyError(err, "Couldn't load suppliers."));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [orgId, owner]);

  useEffect(() => {
    const cached = !supabase && DEMO_MODE ? null : readDirectoryCache<SupplierRecord[]>(orgId, "suppliers");
    if (cached) {
      setSuppliers(cached);
      setLoading(false);
      void load({ silent: true, visit: true });
    } else {
      void load({ visit: true });
    }
    return () => { loadSeqRef.current += 1; };
  }, [load, orgId]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") || "").trim();
    const email = String(form.get("email") || "").trim();
    if (!name) { toast.error("Enter a supplier name."); return; }
    if (email && !email.includes("@")) { toast.error("Enter a valid email address."); return; }
    await run(async () => {
      try {
        const saved = await saveSupplierToSupabase({
          id: editing.id,
          name,
          email,
          contactName: String(form.get("contact_name") || "").trim(),
          phone: String(form.get("phone") || "").trim(),
          notes: String(form.get("notes") || "").trim(),
          ...(isSupplierStatus(form.get("supplier_status")) ? { supplierStatus: form.get("supplier_status") as SupplierRecord["supplierStatus"] } : {}),
        });
        void auditEvent({ action: editing.id ? "UPDATE" : "CREATE", entityTable: "suppliers", entityId: saved.id, oldData: editing.id ? editing : undefined, newData: saved });
        toast.success(editing.id ? "Supplier updated" : "Supplier added");
        setEditing(null);
        invalidateDirectoryCache(orgId, "suppliers");
        await load();
      } catch (err) {
        toast.error(err instanceof ValidationError ? err.message : friendlyError(err, "Could not save supplier"));
      }
    });
  }

  async function remove(supplier: SupplierRecord) {
    if (!window.confirm(`Delete supplier "${supplier.name}"? This can't be undone.`)) return;
    await run(async () => {
      try {
        await deleteSupplierFromSupabase(supplier);
        void auditEvent({ action: "DELETE", entityTable: "suppliers", entityId: supplier.id, oldData: supplier });
        toast.success(`${supplier.name} deleted`);
        invalidateDirectoryCache(orgId, "suppliers");
        await load();
      } catch (err) {
        toast.error(friendlyError(err, "Could not delete supplier"));
      }
    });
  }

  const toolbar = (
    <ListToolbar
          visibleCount={suppliers.length}
          selectedCount={0}
          buttonClassName="min-h-11"
          exports={[
            { label: "CSV", title: exportAllTitle("supplier", suppliers.length), onSelect: () => void exportSpreadsheet("csv", "Suppliers", SUPPLIER_COLUMNS, suppliers, "suppliers") },
            { label: "Excel", title: exportAllTitle("supplier", suppliers.length), onSelect: () => void exportSpreadsheet("xlsx", "Suppliers", SUPPLIER_COLUMNS, suppliers, "suppliers") },
          ]}
        />
  );
  const dialog = (
    <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)}>
          <DialogContent className="max-h-[85vh] overflow-y-auto">
            <DialogHeader><DialogTitle>{editing?.id ? "Edit supplier" : "Add supplier"}</DialogTitle><DialogDescription>Supplier contact details.</DialogDescription></DialogHeader>
            {editing ? (
              <div className="space-y-4">
                <SupplierScorecardSection supplierId={editing.id} supplierName={editing.name} />
                <form key={editing.id || "new"} onSubmit={submit} className="grid gap-3">
                  <Input name="name" placeholder="Supplier name" defaultValue={editing.name} required />
                  <Input name="contact_name" placeholder="Contact name" defaultValue={editing.contactName} />
                  <div className="grid gap-3 md:grid-cols-2"><Input name="email" type="email" placeholder="Email" defaultValue={editing.email} /><Input name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="Phone" defaultValue={editing.phone} /></div>
                  <Textarea name="notes" placeholder="Notes" defaultValue={editing.notes} />
                  {canSetStatus && (editing.supplierStatus !== undefined || (!editing.id && statusAvailable)) ? (
                    <label className="grid gap-1.5 text-sm font-medium text-slate-700">Status
                      <select name="supplier_status" aria-label="Status" defaultValue={editing.supplierStatus ?? "approved"} className="h-11 rounded-lg border px-3">
                        {SUPPLIER_STATUSES.map((status) => <option key={status} value={status}>{SUPPLIER_STATUS_LABELS[status]}</option>)}
                      </select>
                      <span className="text-xs font-normal text-slate-500">Conditional: a warning when a purchase order to it is issued. Blocked: purchase orders to it can&apos;t be issued.</span>
                    </label>
                  ) : null}
                  {!canSetStatus && editing.supplierStatus !== undefined ? (
                    <p data-testid="supplier-status-read-only" className="flex flex-wrap items-center gap-2 text-sm text-slate-600">Status
                      <StatusBadge status={SUPPLIER_STATUS_BADGE[editing.supplierStatus]} label={SUPPLIER_STATUS_LABELS[editing.supplierStatus]} />
                      <span className="text-xs text-slate-500">Only an admin changes it.</span>
                    </p>
                  ) : null}
                  <Button type="submit" disabled={saving} className="bg-brand text-brand-ink hover:bg-brand-hover">{saving ? "Saving..." : "Save Supplier"}</Button>
                </form>
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
  );

  return (
    <RoleGate allowed={["admin", "office"]}>
      <SuppliersRedesign
        suppliers={suppliers}
        loading={loading}
        error={error}
        saving={saving}
        fresh={fresh}
        statusAvailable={statusAvailable}
        isVisible={isVisible}
        view={view}
        setView={setView}
        load={load}
        edit={setEditing}
        remove={remove}
        toolbar={toolbar}
        dialog={dialog}
      />
    </RoleGate>
  );
}
