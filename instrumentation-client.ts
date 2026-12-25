/**
 * BOUNDARY (module 7, Shell): runs once in the browser when a page of the app is loaded, before React starts (Next's own place for it).
 * Inputs: the address. Outputs: on a page with a read of its own (lib/early-read-addresses.ts) the person and the page's rows are asked for now, while
 * React is still starting (lib/confirmed-reads.ts openDocumentAhead); on every other page nothing happens and nothing is fetched.
 * Must not change:
 * - every page brings this file with it, so what it uses comes by `import()`, after the address has been looked at: no plain import but the addresses;
 * - it shows nothing and decides nothing: who may see the answers is settled where it always is, when the person has been confirmed;
 * - it can't keep the app from starting: whatever goes wrong here is left, and the frame asks by itself (components/dashboard-shell.tsx).
 */
import { EARLY_READ_ADDRESSES } from "@/lib/early-read-addresses";

try {
  if (EARLY_READ_ADDRESSES.includes(window.location.pathname)) {
    void import("@/lib/confirmed-reads").then((reads) => reads.openDocumentAhead()).catch(() => {});
  }
} catch {
  // The frame asks by itself.
}
