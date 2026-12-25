/**
 * BOUNDARY (module 4, Purchase orders): the list's read, begun at the tap or refresh that opens the page, and read ahead (lib/list-read.ts).
 * Inputs: none. Outputs: `earlyRead` for lib/early-read-pages.ts; `purchaseOrdersForVisit` for the page's own load.
 * Must not change: the same read as the page's (readPurchaseOrders); what is read ahead goes only where the page keeps last visit's orders.
 */
import { module4Changes, readModule4Cache, writeModule4Cache } from "@/lib/invoices/invoice-cache";
import { AHEAD_ROWS, listRead, sinceCount } from "@/lib/list-read";
import { readPurchaseOrders } from "@/lib/purchase-orders/read-purchase-orders";

const SCOPE = "purchase_orders";

export const { earlyRead, forVisit: purchaseOrdersForVisit } = listRead({
  path: "/purchase-orders", question: "every purchase order", begin: sinceCount(module4Changes), read: (client) => readPurchaseOrders(client),
  ahead: {
    has: (orgId) => readModule4Cache(orgId, SCOPE) !== null,
    read: async (client) => { const { rows, truncated } = await readPurchaseOrders(client, AHEAD_ROWS); return truncated ? null : rows; },
    keep: (orgId, rows) => writeModule4Cache(orgId, SCOPE, rows),
  },
});
