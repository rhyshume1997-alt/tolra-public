"use client";

/**
 * BOUNDARY (module 4, Invoices): what a person has chosen on the Invoices list: the status chips, Show, the customer and dates, and how many rows
 * they asked to see. Inputs: the company and person (`viewOwner`). Outputs: each choice with its setter, the ?filter= of the address, and `choices`,
 * which names the choices together: another list to show has another name.
 * Must not change: a choice only narrows what is shown, and is there again on a return visit (lib/kept-view, in memory only). Ticked rows and
 * open forms are never kept. A ?filter= link shows all of its invoices: no customer or date chosen earlier narrows it. Other choices start
 * again at one page of rows. The page's own jump to the paid invoices after a payment is not a choice: a return visit starts from Open.
 */
import { useCallback, useEffect } from "react";

import { useListFilter } from "@/components/list-filter-notice";
import type { PhaseFilterValue } from "@/lib/archive";
import { INVOICE_PAGE_SIZE } from "@/lib/invoices/invoice-cache";
import { useKeptView } from "@/lib/kept-view";
import { NO_LOOKUP } from "@/lib/list-lookup";

const ALL: Set<string> = new Set(["all"]);
const FIRST_PAGE = { choices: "", limit: INVOICE_PAGE_SIZE };

export function useInvoiceChoices(owner: string | null) {
  const [filters, setFilters, jumpToFilters] = useKeptView(owner, "invoices", "filters", ALL);
  const [phase, setPhase, jumpToPhase] = useKeptView<PhaseFilterValue>(owner, "invoices", "phase", "open");
  const [lookup, setLookup] = useKeptView(owner, "invoices", "lookup", NO_LOOKUP);
  // /invoices?filter=overdue|draft-old (the dashboard's "View all"): only those invoices, whatever Show says.
  const [listFilter, clearListFilter] = useListFilter("invoices");
  // "Show everything" then shows every open invoice, not a tab or chip chosen on an earlier visit.
  useEffect(() => {
    if (!listFilter) return;
    setFilters(ALL);
    setPhase("open");
    setLookup(NO_LOOKUP);
  }, [listFilter, setFilters, setLookup, setPhase]);

  const showPaid = useCallback(() => {
    jumpToFilters(new Set(["paid"]));
    jumpToPhase("done");
  }, [jumpToFilters, jumpToPhase]);

  const choices = JSON.stringify([phase, [...filters].sort(), listFilter, lookup]);
  const [drawn, setDrawn] = useKeptView(owner, "invoices", "drawn", FIRST_PAGE);
  const visibleLimit = drawn.choices === choices ? drawn.limit : INVOICE_PAGE_SIZE;
  const setVisibleLimit = useCallback((limit: number) => setDrawn({ choices, limit }), [setDrawn, choices]);

  return { choices, filters, setFilters, phase, setPhase, lookup, setLookup, listFilter, clearListFilter, showPaid, visibleLimit, setVisibleLimit };
}
