"use client";

/**
 * BOUNDARY (shared by the list pages): the boxes that look records up by customer (or supplier) and by date, above the list's toolbar.
 * Inputs: every row, the rows the page's other filters show, how to read a row's name and date (a constant, not one made on each draw), and
 * what is picked now. Output: what is picked, for lib/list-lookup. Must not change: it only narrows what is shown; it reads and saves nothing.
 */
import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import { type ListLookup, type LookupOf, NO_LOOKUP, inLookup, lookupWords, nameOptions } from "@/lib/list-lookup";

const LABEL = "flex min-w-0 items-center gap-2 text-[0.8125rem] font-semibold text-slate-600";
const FIELD = "h-9 min-w-0 border border-line bg-surface px-3 text-sm font-normal text-ink pointer-coarse:h-11";

/** `who`: "Customer" or "Supplier". `dateLabel`: which date is looked at, e.g. "Invoice date". */
export function ListLookupBar<T>({ who, dateLabel, all, matching, of, value, onChange }: {
  who: "Customer" | "Supplier"; dateLabel: string; all: T[]; matching: T[]; of: LookupOf<T>; value: ListLookup; onChange: (lookup: ListLookup) => void;
}) {
  const { name, from, to } = value;
  const options = useMemo(() => nameOptions(all, inLookup(matching, { name: "", from, to }, of), of), [all, matching, from, to, of]);
  const people = `${who.toLowerCase()}s`;
  return (
    <div role="group" aria-label="Look up by date and name" className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <label className={LABEL}>
        {who}
        <select value={name} onChange={(event) => onChange({ ...value, name: event.target.value })} className={`${FIELD} max-w-[min(22rem,70vw)]`}>
          <option value="">{`All ${people}`}</option>
          {name && !options.some((option) => option.key === name) ? <option value={name}>{name}</option> : null}
          {options.map((option) => <option key={option.key} value={option.key}>{`${option.name} (${option.count})`}</option>)}
        </select>
      </label>
      <label className={LABEL}>{`${dateLabel} from`}<input type="date" value={from} onChange={(event) => onChange({ ...value, from: event.target.value })} className={FIELD} /></label>
      <label className={LABEL}>to<input type="date" aria-label={`${dateLabel} to`} value={to} onChange={(event) => onChange({ ...value, to: event.target.value })} className={FIELD} /></label>
      {lookupWords(value, who) ? <Button variant="outline" size="sm" aria-label={`Clear ${who.toLowerCase()} and dates`} onClick={() => onChange(NO_LOOKUP)}>Clear</Button> : null}
    </div>
  );
}
