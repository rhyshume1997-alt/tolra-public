/**
 * BOUNDARY (module 7, Shell): the addresses of the pages in lib/early-read-pages.ts, by themselves, for instrumentation-client.ts, which every page of
 * the app brings with it, the ones outside the dashboard included.
 * Inputs: none. Outputs: `EARLY_READ_ADDRESSES`.
 * Must not change: the same addresses as in lib/early-read-pages.ts, no more and no fewer (tests/unit/first-download.test.ts); no imports here, and
 * none of a page outside the dashboard, of the sign-in, of the second step or of the choice of view.
 */
export const EARLY_READ_ADDRESSES: readonly string[] = [
  "/dashboard",
  "/jobs",
  "/invoices",
  "/quotes",
  "/purchase-orders",
  "/delivery-notes",
  "/customers",
  "/suppliers",
  "/rfq",
  "/approval",
  "/numbers",
  "/schedule",
];
