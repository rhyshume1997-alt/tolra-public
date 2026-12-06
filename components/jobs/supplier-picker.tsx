"use client";

/**
 * Supplier picker for "Send out" (Jobs, module 2; proposal p177): the company's existing suppliers in a list you can type into, and, for
 * admin and office, "Add 'X' as a new supplier" when what is typed is not there yet. The name check (never a duplicate, trimmed, length-limited)
 * is lib/jobs/outsourced-state.ts; saving a new supplier is lib/jobs/outsourced-suppliers.ts through the existing Suppliers functions.
 *
 * Inputs: the supplier list (or its load state), the chosen supplier, the role, onChange and onCreate. Outputs: the chosen supplier.
 * Boundary: no database access here; SupplierPickerView has no state of its own (it renders the same on the server in tests).
 * Must not change: the "Add 'X' as a new supplier" wording, the 48px option height, the keyboard keys (arrows, Enter, Escape).
 */
import { useId, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addSupplierOffer, matchSuppliers, type PickerSupplier } from "@/lib/jobs/outsourced-state";
import type { CreateSupplierResult } from "@/lib/jobs/outsourced-suppliers";
import { cn } from "@/lib/utils";

export const MAX_OPTIONS = 8;

export type SupplierPickerViewProps = {
  inputId: string;
  listId: string;
  query: string;
  open: boolean;
  suppliers: readonly PickerSupplier[];
  chosen: PickerSupplier | null;
  role: string | null | undefined;
  active: number;
  busy: boolean;
  message: string | null;
  onQuery: (value: string) => void;
  onOpen: (open: boolean) => void;
  onActive: (index: number) => void;
  onChoose: (supplier: PickerSupplier) => void;
  onAdd: (name: string) => void;
  onClear: () => void;
};

/** The rows the list shows, in order: matching suppliers (at most MAX_OPTIONS), then the add row when it applies. */
export function pickerRows(suppliers: readonly PickerSupplier[], query: string, role: string | null | undefined) {
  const matches = matchSuppliers(suppliers, query).slice(0, MAX_OPTIONS);
  const offer = addSupplierOffer(query, suppliers, role);
  return { matches, offer };
}

export function SupplierPickerView(props: SupplierPickerViewProps) {
  const { inputId, listId, query, open, suppliers, chosen, role, active, busy, message } = props;
  const { matches, offer } = pickerRows(suppliers, query, role);
  const addRow = offer.kind === "offer";
  const count = matches.length + (addRow ? 1 : 0);
  const optionId = (i: number) => `${listId}-${i}`;
  const rowClass = (on: boolean) => cn("flex min-h-12 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-sm", on ? "bg-brand text-brand-ink" : "hover:bg-slate-100 dark:hover:bg-slate-800");

  return (
    <div className="grid gap-2" data-testid="supplier-picker">
      {chosen ? null : <div className="relative">
        <Input
          id={inputId} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={open && count ? optionId(active) : undefined}
          aria-label="Supplier (the company doing the work)" className="min-h-12" autoComplete="off" maxLength={260} disabled={busy} placeholder="Type to find or add a supplier" value={query}
          onFocus={() => props.onOpen(true)}
          onChange={(event) => { props.onQuery(event.target.value); props.onOpen(true); props.onActive(0); }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") { event.preventDefault(); props.onOpen(true); props.onActive(count ? Math.min(active + 1, count - 1) : 0); }
            else if (event.key === "ArrowUp") { event.preventDefault(); props.onActive(Math.max(active - 1, 0)); }
            else if (event.key === "Escape" && open) { event.stopPropagation(); props.onOpen(false); }
            else if (event.key === "Enter" && open && count) {
              event.preventDefault();
              if (active < matches.length) props.onChoose(matches[active]);
              else if (offer.kind === "offer") props.onAdd(offer.name);
            }
          }}
        />
        {open ? (
          <ul id={listId} role="listbox" aria-label="Suppliers" data-testid="supplier-options" className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-line bg-surface p-1 shadow-lg">
            {matches.map((supplier, i) => (
              <li key={supplier.id} role="presentation">
                <button type="button" id={optionId(i)} role="option" aria-selected={false} aria-disabled={supplier.blocked || undefined} disabled={supplier.blocked}
                  className={cn(rowClass(active === i), supplier.blocked ? "cursor-not-allowed opacity-60" : "")} onMouseEnter={() => props.onActive(i)} onClick={() => props.onChoose(supplier)}>
                  <span className="min-w-0 break-words">{supplier.name}</span>
                  {supplier.blocked ? <span className="shrink-0 text-xs">Blocked</span> : null}
                </button>
              </li>
            ))}
            {addRow ? (
              <li role="presentation">
                <button type="button" id={optionId(matches.length)} role="option" aria-selected={false} data-testid="add-supplier-option"
                  className={rowClass(active === matches.length)} onMouseEnter={() => props.onActive(matches.length)} onClick={() => props.onAdd(offer.name)}>
                  <span className="min-w-0 break-words">{`Add '${offer.name}' as a new supplier`}</span>
                </button>
              </li>
            ) : null}
            {!count ? <li role="presentation" className="px-3 py-3 text-sm text-slate-600 dark:text-slate-300">{offer.kind === "too_long" ? `A supplier's name can be at most ${offer.max} characters.` : query.trim() ? "No supplier with that name." : "No suppliers yet."}</li> : null}
          </ul>
        ) : null}
      </div>}
      {chosen ? (
        <p className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="supplier-chosen">
          <span>Sending to <strong className="font-semibold">{chosen.name}</strong></span>
          <Button type="button" variant="outline" size="sm" className="min-h-12" disabled={busy} onClick={props.onClear}>Change supplier</Button>
        </p>
      ) : null}
      {message ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{message}</p> : null}
    </div>
  );
}

/** The stateful picker. `onCreate` saves a new supplier (admin and office) and resolves with it, or says why not. */
export function SupplierPicker({ suppliers, chosen, role, disabled, onChange, onCreate, onAdded }: {
  suppliers: readonly PickerSupplier[];
  chosen: PickerSupplier | null;
  role: string | null | undefined;
  disabled?: boolean;
  onChange: (supplier: PickerSupplier | null) => void;
  onCreate: (name: string) => Promise<CreateSupplierResult>;
  /** A new supplier was saved: the caller adds it to its list so it shows next time. */
  onAdded?: (supplier: PickerSupplier) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const view = useMemo(() => ({ inputId: `${id}-input`, listId: `${id}-list` }), [id]);

  const choose = (supplier: PickerSupplier) => {
    if (supplier.blocked) return;
    setMessage(null); setQuery(""); setOpen(false); onChange(supplier);
  };
  const add = async (name: string) => {
    if (busy) return;
    setBusy(true); setMessage(null);
    const result = await onCreate(name);
    setBusy(false);
    if (!result.ok) return setMessage(result.message);
    if (result.created) onAdded?.(result.supplier);
    choose(result.supplier);
  };

  return (
    <SupplierPickerView
      {...view} query={query} open={open} suppliers={suppliers} chosen={chosen} role={role} active={active} busy={busy || Boolean(disabled)} message={message}
      onQuery={(value) => { setQuery(value); setMessage(null); }} onOpen={setOpen} onActive={setActive} onChoose={choose} onAdd={(name) => void add(name)}
      onClear={() => { onChange(null); setOpen(false); }}
    />
  );
}
