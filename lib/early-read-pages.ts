/**
 * BOUNDARY (module 7, Shell): the pages whose own list read can start at the tap that opens them (lib/early-read.ts), and where that read's code is.
 * Inputs: none. Outputs: `EARLY_READ_PAGES`: a page's address, and how to fetch the code of its read.
 * Must not change: only `import()` here, never a plain import: this file is part of every page's frame, and a page's code must not be. One line for
 * each page, added by the module that owns the page; the file it names exports `earlyRead` (a lib/early-read PageRead). The pages people open most stand
 * first: they are read ahead in this order (lib/read-ahead.ts).
 */
import type { EarlyReadPages } from "@/lib/early-read";

export const EARLY_READ_PAGES: EarlyReadPages = {
  "/dashboard": () => import("@/lib/dashboard/early-read").then((page) => page.earlyRead),
  "/jobs": () => import("@/lib/jobs/board-early-read").then((page) => page.earlyRead),
  "/invoices": () => import("@/lib/invoices/list-early-read").then((page) => page.earlyRead),
  "/quotes": () => import("@/lib/quotes/list-early-read").then((page) => page.earlyRead),
  "/purchase-orders": () => import("@/lib/purchase-orders/early-read").then((page) => page.earlyRead),
  "/delivery-notes": () => import("@/lib/delivery-notes/read-delivery-notes").then((page) => page.earlyRead),
  "/customers": () => import("@/lib/customers/early-read").then((page) => page.earlyRead),
  "/suppliers": () => import("@/lib/suppliers/early-read").then((page) => page.earlyRead),
  "/rfq": () => import("@/lib/rfq/early-read").then((page) => page.earlyRead),
  "/approval": () => import("@/lib/approval-early-read").then((page) => page.earlyRead),
  "/numbers": () => import("@/lib/numbers-early-read").then((page) => page.earlyRead),
  "/schedule": () => import("@/lib/schedule-early-read").then((page) => page.earlyRead),
};
