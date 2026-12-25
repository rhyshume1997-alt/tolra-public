"use client";

/**
 * BOUNDARY (module 5, Customers): customer list presentation with incremental DOM pagination.
 * Inputs: filtered customer rows, visible column predicate, view mode, loading/error states, and existing route actions.
 * Outputs: responsive customer table or stacked cards bounded to pages of DIRECTORY_PAGE_SIZE rows at a time. The first rows are
 * drawn at once and the rest of the page right after (lib/use-first-rows), in the background, so a tap isn't held up by them. While the route has a box
 * open over the list (`covered`), the rows are drawn again only when something they show has changed (components/quotes/still-behind.tsx).
 * Must not change: no direct database writes, no prices, no mail; counts and exports remain on the full dataset in the route; none of the
 * rows, their actions or the toolbar (export) can be used while `updating` (they are last visit's); choosing which customers to show changes no
 * record, so it can be used at once.
 */
import type { ReactNode } from "react";

import { ColumnToggle } from "@/components/column-toggle";
import { UpdatingArea } from "@/components/invoices/updating-area";
import { StillBehind } from "@/components/quotes/still-behind";
import { ViewSwitcher } from "@/components/view-switcher";
import { Button, Callout, EmptyState, FailedState, LoadingState, PageHeader, ScrollTable, StackedRows, premiumTokens } from "@/components/ui/premium";
import type { KnownCustomer } from "@/lib/customers";
import { DIRECTORY_PAGE_SIZE } from "@/lib/directory-cache";
import { useKeptView } from "@/lib/kept-view";
import { cn } from "@/lib/utils";
import { useFirstRows } from "@/lib/use-first-rows";
import { useIsPhone, type ViewMode } from "@/lib/view-mode";

interface Props {
  customers: KnownCustomer[];
  isVisible: (key: string) => boolean;
  view: ViewMode;
  setView: (view: ViewMode) => void;
  loading: boolean;
  /** The list kept from the last visit is on screen while it is read again. */
  updating?: boolean;
  /** A tap on a link opened the page (never Back): it starts at its top. */
  tapped?: boolean;
  /** The company and person the number of opened rows is kept for (lib/kept-view viewOwner). */
  owner?: string | null;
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
  /** The route has a box open over the list. */
  covered?: boolean;
  /** Everything `details` and `actions` show besides the customer itself: always the same number of values. */
  watch?: readonly unknown[];
  details: (customer: KnownCustomer) => ReactNode;
  actions: (customer: KnownCustomer) => ReactNode;
}

const customerFields = [
  { key: "contact", label: "Contact", value: (customer: KnownCustomer) => customer.contactName },
  { key: "email", label: "Email", value: (customer: KnownCustomer) => customer.email },
  { key: "phone", label: "Phone", value: (customer: KnownCustomer) => <>{customer.phone || "—"}{customer.mobile && <span className="block text-xs">Mobile {customer.mobile}</span>}</> },
  { key: "address", label: "Address", value: (customer: KnownCustomer) => customer.address },
];

/** The rows themselves. Mounted when there are some, so FIRST_ROWS applies to the first drawing of every list that arrives. */
function CustomerRows({ customers, limit, held, stacked, dense, fields, details, actions }: Pick<Props, "customers" | "details" | "actions"> & {
  limit: number; held: boolean; stacked: boolean; dense: boolean; fields: typeof customerFields;
}) {
  const drawn = useFirstRows(limit, held);
  const displayed = customers.slice(0, drawn);
  const title = (customer: KnownCustomer) => <>{customer.name}{details(customer)}</>;
  return stacked ? (
    <StackedRows label="Customers" rows={displayed.map((customer) => ({
      id: customer.id ?? customer.name,
      title: title(customer),
      fields: fields.map((field) => ({ label: field.label, value: field.value(customer) || "—" })),
      actions: actions(customer),
    }))} />
  ) : (
    <ScrollTable label="Customers" dense={dense} pinLast>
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
  );
}

export function CustomersRedesign({ customers, isVisible, view, setView, loading, updating = false, tapped = false, owner = null, error, load, emptyTitle, emptyDetail, pendingNote, notice, sourceWarning, creditNotice, add, toolbar, phaseFilter, dialog, covered = false, watch = [], details, actions }: Props) {
  const isPhone = useIsPhone();
  // Kept for as long as the page is open: rows coming or going (archive, delete, a refresh) never fold the list back up.
  const [visibleLimit, setVisibleLimit] = useKeptView(owner, "customers", "limit", DIRECTORY_PAGE_SIZE);

  const shownCount = Math.min(customers.length, visibleLimit);
  const remaining = customers.length - shownCount;
  const held = updating && tapped;
  const stacked = isPhone || view === "cards";
  const dense = view === "list";
  const fields = customerFields.filter((field) => isVisible(field.key));

  const paginationFooter = remaining > 0 ? (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm text-[var(--ink-2)]" data-testid="customers-pagination">
      <span>Showing {shownCount.toLocaleString("en-GB")} of {customers.length.toLocaleString("en-GB")} customers</span>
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
      <div inert={updating} className={cn("space-y-4", updating && "opacity-70")}>{toolbar}</div>
      {phaseFilter}
      <UpdatingArea updating={updating} className="space-y-4">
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
        ) : (
          <>
            <StillBehind covered={covered} watch={[customers, visibleLimit, held, stacked, dense, isVisible, ...watch]}>
              <CustomerRows customers={customers} limit={visibleLimit} held={held} stacked={stacked} dense={dense} fields={fields} details={details} actions={actions} />
            </StillBehind>
            {paginationFooter}
          </>
        )}
      </UpdatingArea>
      {dialog}
    </div>
  );
}
