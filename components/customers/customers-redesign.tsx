"use client";

/**
 * BOUNDARY (module 5, Customers): customer list presentation with incremental DOM pagination.
 * Inputs: filtered customer rows, visible column predicate, view mode, loading/error states, and existing route actions.
 * Outputs: responsive customer table or stacked cards bounded to pages of DIRECTORY_PAGE_SIZE rows at a time.
 * Must not change: no direct database writes, no prices, no mail; counts and exports remain on the full dataset in the route.
 */
import { useState, type ReactNode } from "react";

import { ColumnToggle } from "@/components/column-toggle";
import { ViewSwitcher } from "@/components/view-switcher";
import { Button, Callout, EmptyState, FailedState, LoadingState, PageHeader, ScrollTable, StackedRows, premiumTokens } from "@/components/ui/premium";
import type { KnownCustomer } from "@/lib/customers";
import { DIRECTORY_PAGE_SIZE } from "@/lib/directory-cache";
import { useIsPhone, type ViewMode } from "@/lib/view-mode";

interface Props {
  customers: KnownCustomer[];
  isVisible: (key: string) => boolean;
  view: ViewMode;
  setView: (view: ViewMode) => void;
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  emptyTitle: string;
  emptyDetail?: string;
  /** Said while the list is still being added to (names on documents). */
  pendingNote?: string;
  notice?: string;
  sourceWarning?: string;
  creditNotice?: string;
  add: () => void;
  toolbar: ReactNode;
  phaseFilter: ReactNode;
  dialog: ReactNode;
  details: (customer: KnownCustomer) => ReactNode;
  actions: (customer: KnownCustomer) => ReactNode;
}

const customerFields = [
  { key: "contact", label: "Contact", value: (customer: KnownCustomer) => customer.contactName },
  { key: "email", label: "Email", value: (customer: KnownCustomer) => customer.email },
  { key: "phone", label: "Phone", value: (customer: KnownCustomer) => <>{customer.phone || "—"}{customer.mobile && <span className="block text-xs">Mobile {customer.mobile}</span>}</> },
  { key: "address", label: "Address", value: (customer: KnownCustomer) => customer.address },
];

export function CustomersRedesign({ customers, isVisible, view, setView, loading, error, load, emptyTitle, emptyDetail, pendingNote, notice, sourceWarning, creditNotice, add, toolbar, phaseFilter, dialog, details, actions }: Props) {
  const isPhone = useIsPhone();
  // Kept for as long as the page is open: rows coming or going (archive, delete, a refresh) never fold the list back up.
  const [visibleLimit, setVisibleLimit] = useState(DIRECTORY_PAGE_SIZE);

  const displayed = customers.length > visibleLimit ? customers.slice(0, visibleLimit) : customers;
  const remaining = customers.length - displayed.length;
  const fields = customerFields.filter((field) => isVisible(field.key));
  const title = (customer: KnownCustomer) => <>{customer.name}{details(customer)}</>;

  const paginationFooter = remaining > 0 ? (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm text-[var(--ink-2)]" data-testid="customers-pagination">
      <span>Showing {displayed.length.toLocaleString("en-GB")} of {customers.length.toLocaleString("en-GB")} customers</span>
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
    <div className={`${premiumTokens} min-w-0 space-y-4`} data-testid="customers-v2">
      <PageHeader
        title="Customers"
        description="The companies we sell to. Used on quotes, sales orders and invoices."
        actions={<Button onClick={add}>New customer</Button>}
      />
      <div className="flex flex-wrap items-center gap-2">
        <ColumnToggle tableKey="customers" />
        <ViewSwitcher value={view} onChange={setView} />
      </div>
      {toolbar}
      {phaseFilter}
      {pendingNote && <p role="status" className="text-sm text-[var(--ink-2)]" data-testid="customer-names-loading">{pendingNote}</p>}
      {notice && <Callout tone="warn" data-testid="customer-names-truncated">{notice}</Callout>}
      {sourceWarning && <Callout tone="warn" data-testid="customer-sources-incomplete">{sourceWarning}</Callout>}
      {creditNotice && (
        <Callout tone="warn" data-testid="customer-credits-unavailable">
          {creditNotice}{" "}
          <button type="button" onClick={() => void load()} className="font-semibold underline">Retry</button>
        </Callout>
      )}
      {loading ? <LoadingState label="Loading customers" /> : error ? (
        <FailedState title="Couldn’t load customers" detail={error} onRetry={() => void load()} retryLabel="Retry" headingLevel={2} />
      ) : !customers.length ? (
        <EmptyState title={emptyTitle} detail={emptyDetail} headingLevel={2} />
      ) : isPhone || view === "cards" ? (
        <>
          <StackedRows label="Customers" rows={displayed.map((customer) => ({
            id: customer.id ?? customer.name,
            title: title(customer),
            fields: fields.map((field) => ({ label: field.label, value: field.value(customer) || "—" })),
            actions: actions(customer),
          }))} />
          {paginationFooter}
        </>
      ) : (
        <>
          <ScrollTable label="Customers" dense={view === "list"} pinLast>
            <thead>
              <tr>
                <th scope="col">Name</th>
                {fields.map((field) => <th key={field.key} scope="col">{field.label}</th>)}
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {displayed.map((customer) => (
                <tr key={customer.id ?? customer.name}>
                  <th scope="row" data-label="Name">{title(customer)}</th>
                  {fields.map((field) => <td key={field.key} data-label={field.label}>{field.value(customer) || "—"}</td>)}
                  <td data-actions="">{actions(customer)}</td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
          {paginationFooter}
        </>
      )}
      {dialog}
    </div>
  );
}
