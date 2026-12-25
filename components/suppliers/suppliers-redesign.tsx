"use client";

/**
 * BOUNDARY (suppliers). Inputs: the live supplier directory and the route's existing edit/remove callbacks.
 * Outputs: the suppliers list, including stacked cards when the screen is a phone or the Cards view is selected.
 * Must not change: no new writes, no prices, no mail. Stacked rows use the 48px actions; the desktop table stays compact. The first rows are
 * drawn at once and the rest of the page of rows straight after, in a render a tap can interrupt.
 */

/** Supplier presentation. Receives the live directory and existing mutation callbacks from the route. */
import { useDeferredValue, useState, type ReactNode } from "react";

import { ColumnToggle } from "@/components/column-toggle";
import { StatusBadge } from "@/components/status-badge";
import { ViewSwitcher } from "@/components/view-switcher";
import { Button, EmptyState, FailedState, LoadingState, Menu, PageHeader, ScrollTable, StackedRows, premiumTokens } from "@/components/ui/premium";
import { DIRECTORY_PAGE_SIZE } from "@/lib/directory-cache";
import { suppliersEmptyHint } from "@/lib/empty-hints";
import { SUPPLIER_STATUS_BADGE, SUPPLIER_STATUS_LABELS } from "@/lib/supplier-status";
import type { SupplierRecord } from "@/lib/supabase-business";
import { useIsPhone, type ViewMode } from "@/lib/view-mode";

/** Rows drawn before the browser can show the list; the rest follow straight after. */
const FIRST_ROWS = 20;

interface Props {
  suppliers: SupplierRecord[];
  loading: boolean;
  error: string | null;
  saving: boolean;
  /** The rows are from this visit's own read: until then Edit and Delete are off. */
  fresh: boolean;
  statusAvailable: boolean;
  isVisible: (key: string) => boolean;
  view: ViewMode;
  setView: (view: ViewMode) => void;
  load: () => Promise<void>;
  edit: (supplier: SupplierRecord) => void;
  remove: (supplier: SupplierRecord) => Promise<void>;
  toolbar: ReactNode;
  dialog: ReactNode;
}

const supplierFields = [
  { key: "contact", label: "Contact", value: (supplier: SupplierRecord) => supplier.contactName },
  { key: "email", label: "Email", value: (supplier: SupplierRecord) => supplier.email },
  { key: "phone", label: "Phone", value: (supplier: SupplierRecord) => supplier.phone },
  { key: "notes", label: "Notes", value: (supplier: SupplierRecord) => supplier.notes },
];

function SupplierStatus({ supplier }: { supplier: SupplierRecord }) {
  const { supplierStatus } = supplier;
  return supplierStatus ? <StatusBadge status={SUPPLIER_STATUS_BADGE[supplierStatus]} label={SUPPLIER_STATUS_LABELS[supplierStatus]} /> : null;
}

/** Its own component, so that the first rows are drawn at once whenever the list arrives. */
function SupplierRows({ suppliers, stacked, view, fields, showStatus, actions }: {
  suppliers: SupplierRecord[]; stacked: boolean; view: ViewMode; fields: typeof supplierFields; showStatus: boolean; actions: (supplier: SupplierRecord) => ReactNode;
}) {
  const drawn = suppliers.slice(0, useDeferredValue(suppliers.length, FIRST_ROWS));
  return stacked ? (
    <StackedRows label="Suppliers" rows={drawn.map((supplier) => ({
      id: supplier.id ?? supplier.name,
      title: supplier.name,
      status: showStatus ? <SupplierStatus supplier={supplier} /> : undefined,
      fields: fields.map((field) => ({ label: field.label, value: field.value(supplier) || "—" })),
      actions: actions(supplier),
    }))} />
  ) : (
    <ScrollTable label="Suppliers" dense={view === "list"} pinLast>
      <thead>
        <tr>
          <th scope="col">Name</th>
          {fields.map((field) => <th key={field.key} scope="col">{field.label}</th>)}
          {showStatus && <th scope="col">Status</th>}
          <th scope="col">Actions</th>
        </tr>
      </thead>
      <tbody>
        {drawn.map((supplier) => (
          <tr key={supplier.id ?? supplier.name}>
            <th scope="row">{supplier.name}</th>
            {fields.map((field) => <td key={field.key}>{field.value(supplier) || "—"}</td>)}
            {showStatus && <td>{supplier.supplierStatus ? <SupplierStatus supplier={supplier} /> : "—"}</td>}
            <td>{actions(supplier)}</td>
          </tr>
        ))}
      </tbody>
    </ScrollTable>
  );
}

export function SuppliersRedesign({ suppliers, loading, error, saving, fresh, statusAvailable, isVisible, view, setView, load, edit, remove, toolbar, dialog }: Props) {
  const isPhone = useIsPhone();
  // Kept for as long as the page is open: rows coming or going (archive, delete, a refresh) never fold the list back up.
  const [visibleLimit, setVisibleLimit] = useState(DIRECTORY_PAGE_SIZE);

  const displayed = suppliers.length > visibleLimit ? suppliers.slice(0, visibleLimit) : suppliers;
  const remaining = suppliers.length - displayed.length;
  const fields = supplierFields.filter((field) => isVisible(field.key));
  const showStatus = statusAvailable && isVisible("status");
  const add = () => edit({ name: "", email: "" });
  // Records stack (phone, tablet, or the Cards choice) -> touch-sized 48 px actions; the dense desktop table keeps compact ones.
  const stacked = isPhone || view === "cards";
  const actions = (supplier: SupplierRecord) => (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" size={stacked ? "lg" : "sm"} disabled={!supplier.id || !fresh} onClick={() => edit(supplier)} aria-label={`Edit ${supplier.name}`}>Edit</Button>
      <Menu
        label="More"
        aria-label={`More actions for ${supplier.name}`}
        size={stacked ? "lg" : "sm"}
        variant="quiet"
        items={[{ id: "delete", label: "Delete", disabled: !supplier.id || saving || !fresh, onSelect: () => void remove(supplier) }]}
      />
    </div>
  );

  const paginationFooter = remaining > 0 ? (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm text-[var(--ink-2)]" data-testid="suppliers-pagination">
      <span>Showing {displayed.length.toLocaleString("en-GB")} of {suppliers.length.toLocaleString("en-GB")} suppliers</span>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={() => setVisibleLimit((n) => n + DIRECTORY_PAGE_SIZE)}>
          Show {Math.min(DIRECTORY_PAGE_SIZE, remaining)} more
        </Button>
        <Button variant="quiet" size="sm" onClick={() => setVisibleLimit(Infinity)}>
          Show all
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <div className={`${premiumTokens} min-w-0 space-y-4`} data-testid="suppliers-v2">
      <PageHeader
        title="Suppliers"
        description="The companies we buy from. Used on purchase orders."
        actions={<Button onClick={add}>New supplier</Button>}
      />
      <div className="flex flex-wrap items-center gap-2">
        <ColumnToggle tableKey="suppliers" />
        <ViewSwitcher value={view} onChange={setView} />
      </div>
      {toolbar}
      {loading ? <LoadingState label="Loading suppliers" /> : error ? (
        <FailedState title="Couldn’t load suppliers" detail={error} onRetry={() => void load()} retryLabel="Retry" headingLevel={2} />
      ) : !suppliers.length ? (
        <EmptyState title="No suppliers yet" detail={suppliersEmptyHint()} headingLevel={2} />
      ) : (
        <>
          <SupplierRows suppliers={displayed} stacked={stacked} view={view} fields={fields} showStatus={showStatus} actions={actions} />
          {paginationFooter}
        </>
      )}
      {dialog}
    </div>
  );
}
