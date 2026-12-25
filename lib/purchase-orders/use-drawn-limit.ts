"use client";

/**
 * BOUNDARY (module 4, Purchase orders / Delivery notes): how many rows of a long list are drawn.
 * Inputs: the company and person (`viewOwner`), the page's name, and one text that stands for the filters in use.
 * Outputs: the most rows to draw now, and what "Show more" and "Show all" do.
 * Must not change: it only limits what is drawn. Counts, ticks, "Select all", exports and print use every filtered row. Other filters start
 * again at one page; coming back to the same filters keeps the number a person had asked for (lib/kept-view, in memory only).
 */
import { useCallback } from "react";

import { INVOICE_PAGE_SIZE } from "@/lib/invoices/invoice-cache";
import { useKeptView } from "@/lib/kept-view";

export const LIST_PAGE_SIZE = INVOICE_PAGE_SIZE;

const FIRST_PAGE = { filters: "", limit: LIST_PAGE_SIZE };

export function useDrawnLimit(owner: string | null, page: string, filters: string) {
  const [kept, setKept] = useKeptView(owner, page, "drawn", FIRST_PAGE);
  const limit = kept.filters === filters ? kept.limit : LIST_PAGE_SIZE;
  const showMore = useCallback(() => setKept({ filters, limit: limit + LIST_PAGE_SIZE }), [setKept, filters, limit]);
  const showAll = useCallback(() => setKept({ filters, limit: Number.MAX_SAFE_INTEGER }), [setKept, filters]);
  return { limit, showMore, showAll };
}
