/**
 * BOUNDARY (Module 4 — Invoices): three small date helpers moved out of app/(dashboard)/invoices/page.tsx unchanged (extraction only,
 * to keep that page under its byte ceiling). Inputs: ISO dates (YYYY-MM-DD or timestamps) and payment-terms text. Outputs: whole days
 * and ISO dates. Pure; no I/O.
 * Must not change: the behaviour is exactly the page's previous inline functions (due dates on new invoices depend on it).
 */

/** Whole calendar days from `earlierIso` to `laterIso` (first ten characters of each). */
export function daysBetween(laterIso: string, earlierIso: string) {
  return Math.round((Date.parse(`${laterIso.slice(0, 10)}T00:00:00Z`) - Date.parse(`${earlierIso.slice(0, 10)}T00:00:00Z`)) / 86400000);
}

/** `iso` plus `days` calendar days, as YYYY-MM-DD. */
export function addDays(iso: string, days: number) {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Days implied by a terms string such as "30 days" or "Due on receipt". */
export function termsDays(terms: string) {
  if (/receipt/i.test(terms)) return 0;
  const match = /(\d+)/.exec(terms);
  return match ? Number(match[1]) : 30;
}
