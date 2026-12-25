"use client";

/**
 * BOUNDARY (module 4, Invoices): what the open invoice's details need beyond its list row: its lines, who it is billed to, the customer's
 * mobile and, for an issued invoice, the company and customer details recorded at issue (added to the open invoice).
 * Inputs: the open invoice and its setter, and whether the database keeps mobiles (073). Outputs: those four, whether the lines are
 * still being read (never said to be none meanwhile), an error, and `retry`.
 * The first reads are those begun at the press on the invoice, when there are any (lib/invoices/invoice-press.ts); Retry always asks again.
 * Must not change: an issued invoice's lines and address are shown only once its recorded details are read. When they can't be, that is an
 * error with Retry: today's details never stand in for them (only an invoice that really has none uses today's).
 */
import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from "react";

import { resolveCustomer, resolveCustomerAddress } from "@/lib/customers";
import { issuedBillTo } from "@/lib/document-snapshot";
import { friendlyError } from "@/lib/friendly-error";
import { invoiceAsIssued, SNAPSHOT_UNREAD_MESSAGE } from "@/lib/invoices/invoice-cache";
import { fetchInvoiceLines, type InvoiceLine, type InvoiceRow } from "@/lib/invoices/invoice-model";
import { pressedInvoiceRead } from "@/lib/invoices/invoice-press";
import { supabase } from "@/lib/supabase";

export function useInvoiceView(viewing: InvoiceRow | null, setViewing: Dispatch<SetStateAction<InvoiceRow | null>>, hasMobiles: boolean) {
  const [viewLines, setViewLines] = useState<InvoiceLine[]>([]);
  const [viewAddress, setViewAddress] = useState<string[]>([]);
  const [viewMobile, setViewMobile] = useState("");
  const [viewError, setViewError] = useState<string | null>(null);
  const [readFor, setReadFor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const newest = useRef(0);
  /** The open invoice once its recorded details were added here: the same invoice, so nothing is read again for it. */
  const completed = useRef<InvoiceRow | null>(null);

  useEffect(() => {
    if (viewing && viewing === completed.current) return;
    const mine = ++newest.current;
    setViewLines([]);
    setViewAddress([]);
    setViewError(null);
    setReadFor(null);
    if (!viewing) return;
    void (async () => {
      const [lines, issued] = await Promise.allSettled([
        pressedInvoiceRead(viewing.id, "lines", () => fetchInvoiceLines(viewing)),
        pressedInvoiceRead(viewing.id, "issued", () => invoiceAsIssued(supabase, viewing)),
      ]);
      if (mine !== newest.current) return;
      if (issued.status === "rejected") {
        setViewError(SNAPSHOT_UNREAD_MESSAGE);
        setReadFor(viewing.id ?? null);
        return;
      }
      const { issuerSnapshot, customerSnapshot } = issued.value;
      // What was recorded at issue is added to the invoice that is open now, whichever copy of it was read with.
      const invoice = issuerSnapshot === viewing.issuerSnapshot && customerSnapshot === viewing.customerSnapshot ? viewing : { ...viewing, issuerSnapshot, customerSnapshot };
      if (invoice !== viewing) {
        completed.current = invoice;
        setViewing((open) => (open === viewing ? invoice : open));
      }
      if (lines.status === "fulfilled") setViewLines(lines.value);
      else setViewError(friendlyError(lines.reason, "Couldn't load the line items."));
      setReadFor(viewing.id ?? null);
      const billTo = issuedBillTo(invoice.customerSnapshot, invoice.customer) ?? await resolveCustomerAddress(invoice.customer);
      if (mine === newest.current) setViewAddress(billTo);
    })();
  }, [viewing, setViewing, attempt]);
  useEffect(() => () => { newest.current += 1; }, []);

  const customer = viewing?.customer;
  const openId = viewing?.id;
  useEffect(() => {
    let cancelled = false;
    setViewMobile("");
    if (customer !== undefined && hasMobiles) void resolveCustomer(customer).then((found) => { if (!cancelled) setViewMobile(found?.mobile ?? ""); });
    return () => { cancelled = true; };
  }, [customer, openId, hasMobiles]);

  const retryView = useCallback(() => {
    completed.current = null;
    setAttempt((n) => n + 1);
  }, []);
  return { viewLines, viewLinesPending: Boolean(viewing?.id) && readFor !== viewing?.id, viewAddress, viewMobile, viewError, retryView };
}
