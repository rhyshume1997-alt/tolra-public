"use client";

/**
 * The Inbox's "Filters" panel (module 6, Business Inbox). Inputs: the filters (inbox-business.ts), the customer choices, the view chips with their
 * counts, whether p200 is applied. Outputs: onChange with the next filters; onView when a person picks "To sort", "Ignored" or one label.
 * Only the person's own choices are passed on; nothing is read or written here. Must not change: every value goes to the database through
 * filterOps (escaped); on a phone each control is at least 44 px tall and the panel never scrolls sideways.
 */
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { INBOX_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";
import { NO_FILTERS, type InboxFilters, type RecordFilter } from "@/lib/integrations/microsoft/inbox-business";
import { inboxLabel, type InboxFilter } from "@/lib/integrations/microsoft/inbox-list";

const select = "min-h-11 w-full min-w-0 rounded-lg border border-input bg-surface px-3 text-base text-ink sm:min-h-10 sm:text-sm";
const RECORDS: Array<{ value: RecordFilter; label: string }> = [
  { value: "any", label: "Linked to any record" }, { value: "none", label: "Not linked to a record" }, { value: "rfq", label: "Linked to an RFQ" },
  { value: "quote", label: "Linked to a quote" }, { value: "purchase_order", label: "Linked to a purchase order" }, { value: "invoice", label: "Linked to an invoice" },
];

function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="grid min-w-0 gap-1 text-sm font-medium text-slate-700">{label}{children}</label>;
}

export function InboxFiltersPanel({ filters, onChange, customers, views, view, onView, disabled }: {
  filters: InboxFilters; onChange: (next: InboxFilters) => void; customers: ReadonlyArray<{ id: string; name: string }>;
  views: ReadonlyArray<{ value: InboxFilter; label: string; count: number | null }>; view: InboxFilter; onView: (v: InboxFilter) => void; disabled: boolean;
}) {
  const set = (patch: Partial<InboxFilters>) => onChange({ ...filters, ...patch });
  return (
    <div className="space-y-4 rounded-xl border border-slate-200 p-4" data-testid="inbox-filters">
      <div>
        <p className="mb-2 text-sm font-medium text-slate-700">Show only</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show only">
          {views.filter((v) => v.value !== "business" && v.value !== "all").map((o) => (
            <Button key={o.value} type="button" size="sm" aria-pressed={view === o.value} variant={view === o.value ? "default" : "outline"} className="min-h-11 sm:min-h-9"
              disabled={disabled} onClick={() => onView(o.value)}>
              {o.count === null ? o.label : `${o.label} (${o.count})`}
            </Button>
          ))}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Labelled label="Sender contains">
          <Input className="max-sm:min-h-11!" value={filters.sender} maxLength={100} placeholder="Name or address" onChange={(e) => set({ sender: e.target.value })} />
        </Labelled>
        <Labelled label="Label">
          <select className={select} value={filters.kind ?? ""} onChange={(e) => set({ kind: (e.target.value || null) as InboxFilters["kind"] })}>
            <option value="">Any label</option>
            {INBOX_KINDS.map((k) => <option key={k} value={k}>{inboxLabel(k)}</option>)}
          </select>
        </Labelled>
        <Labelled label="Customer">
          <select className={select} value={filters.customerId ?? ""} onChange={(e) => set({ customerId: e.target.value || null })}>
            <option value="">Any customer</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Labelled>
        <Labelled label="Linked record">
          <select className={select} value={filters.record ?? ""} onChange={(e) => set({ record: (e.target.value || null) as RecordFilter | null })}>
            <option value="">Any</option>
            {RECORDS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </Labelled>
        <Labelled label="Received from">
          <Input type="date" className="max-sm:min-h-11!" value={filters.from ?? ""} onChange={(e) => set({ from: e.target.value || null })} />
        </Labelled>
        <Labelled label="Received to">
          <Input type="date" className="max-sm:min-h-11!" value={filters.to ?? ""} onChange={(e) => set({ to: e.target.value || null })} />
        </Labelled>
        <Labelled label="Attachments">
          <select className={select} value={filters.attachments ?? ""} onChange={(e) => set({ attachments: (e.target.value || null) as InboxFilters["attachments"] })}>
            <option value="">Either</option><option value="yes">With attachments</option><option value="no">Without attachments</option>
          </select>
        </Labelled>
        <Labelled label="Processing status">
          <select className={select} value={filters.status ?? ""} onChange={(e) => set({ status: (e.target.value || null) as InboxFilters["status"] })}>
            <option value="">Any</option><option value="to_sort">To sort</option><option value="sorted">Sorted</option><option value="ignored">Ignored</option>
          </select>
        </Labelled>
        <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-slate-700 sm:self-end">
          <input type="checkbox" className="size-5 accent-[var(--brand)]" checked={filters.supplier} onChange={(e) => set({ supplier: e.target.checked })} />
          Supplier mail only
        </label>
      </div>
      <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={() => onChange({ ...NO_FILTERS, search: filters.search })}>Clear filters</Button>
    </div>
  );
}
