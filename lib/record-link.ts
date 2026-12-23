/**
 * Direct links to one record, by id, for the pages that open it from the address (the same way /invoices?invoice=<id> and
 * /jobs?job=<id> do; see lib/invoice-link.ts and lib/job-link.ts). Used by the global search. Each id is only looked up among the
 * rows the signed-in person can already read (row level security), so a link never reveals anything new.
 */

/** /quotes?quote=<id>: the Quotes page opens that quote once its list has loaded. */
export function quoteHref(id: string): string {
  return `/quotes?quote=${encodeURIComponent(id)}`;
}

/** /purchase-orders?po=<id>: the Purchase Orders page opens that order's detail once its list has loaded. */
export function purchaseOrderHref(id: string): string {
  return `/purchase-orders?po=${encodeURIComponent(id)}`;
}

/** /sales-orders?order=<id>: the Sales Orders page opens that order's detail once its list has loaded. */
export function salesOrderHref(id: string): string {
  return `/sales-orders?order=${encodeURIComponent(id)}`;
}

/** /delivery-notes?note=<id>: the Delivery Notes page opens that note's detail once its list has loaded. */
export function deliveryNoteHref(id: string): string {
  return `/delivery-notes?note=${encodeURIComponent(id)}`;
}

/** /customers?customer=<id>: the Customers page opens that customer once its list has loaded. */
export function customerHref(id: string): string {
  return `/customers?customer=${encodeURIComponent(id)}`;
}

/** The id a page's query string (window.location.search) names under `param`, or null. */
export function linkedRecordId(search: string, param: string): string | null {
  const id = new URLSearchParams(search).get(param)?.trim();
  return id ? id : null;
}

/** /rfq?rfq=<id>: the RFQ page opens that RFQ once its list has loaded (the Inbox's "Open RFQ", review #775 N1). */
export function rfqHref(id: string): string {
  return `/rfq?rfq=${encodeURIComponent(id)}`;
}
