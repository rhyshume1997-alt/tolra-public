/**
 * The app can be deployed before a migration is applied (Rhys applies the SQL later). These helpers let a feature tell "the database
 * doesn't have this yet" apart from a real error, so it can hide itself or say "needs a database update" while everything that
 * existed before keeps working.
 */
import { supabase } from "@/lib/supabase";

import { MISSING_DB_OBJECT_CODES, NEEDS_DATABASE_UPDATE, missingDbObject } from "@/lib/db-missing";

export { MISSING_DB_OBJECT_CODES, NEEDS_DATABASE_UPDATE, missingDbObject };

/**
 * The answer to "does the database have 067?" from a probe that reads at most one row of document_attachments (as a GET), which 067
 * creates in the same transaction as everything else it adds (quote_attachments.kind, replace_draft_invoice,
 * link_delivery_note_to_invoice, job_file_quote_reference_ok). Any role may ask (row rules just give 0 rows). A missing table means
 * "not yet"; any other failure (offline, a timeout) is not an answer, so the feature is not hidden for it and the next call asks again.
 */
export type ProbeResult = { error: { code?: string | null; message?: string | null } | null };
export function featurePresent(result: ProbeResult): boolean | null {
  if (!result.error) return true;
  return missingDbObject(result.error) ? false : null;
}

let cached067: boolean | null = null;
let pending067: Promise<boolean> | null = null;

export async function databaseHas067(): Promise<boolean> {
  if (cached067 !== null) return cached067;
  if (!supabase) return false;
  pending067 ??= (async () => {
    try {
      // A GET, never a head-only count. On a HEAD request PostgREST sends no body, and supabase-js turns a 404 with an empty body into
      // "204, no error", so a missing table would read as present (tests/unit/db-probe-get.test.ts).
      const result = await supabase!.from("document_attachments").select("id").limit(1);
      const present = featurePresent(result);
      if (present !== null) cached067 = present;
      return present ?? true;
    } catch {
      return true;
    } finally {
      pending067 = null;
    }
  })();
  return pending067;
}

let cached068: boolean | null = null;
let pending068: Promise<boolean> | null = null;

/**
 * "Does the database have 068?" (quote versions, partial acceptance, part / drawing / revision per line). A GET of at most one
 * row's quote_line_items.declined (never head-only: a HEAD carries no error body, so supabase-js would read a missing column as
 * present; tests/unit/db-probe-get.test.ts), which 068 adds in the same transaction as everything else (revise_quote, accept_quote's
 * p_lines, the part columns). A missing column (42703 / PGRST204) means "not yet": the quote screens then read and write only what
 * existed before. Any other failure is not an answer: the features stay on and the next call asks again.
 */
export async function databaseHas068(): Promise<boolean> {
  if (cached068 !== null) return cached068;
  if (!supabase) return false;
  pending068 ??= (async () => {
    try {
      const result = await supabase!.from("quote_line_items").select("declined").limit(1);
      const present = featurePresent(result);
      if (present !== null) cached068 = present;
      return present ?? true;
    } catch {
      return true;
    } finally {
      pending068 = null;
    }
  })();
  return pending068;
}

/**
 * Does the database have 073 (invoice screen: void_invoice, £0 text lines, invoice note, delivery address, customer mobile)? A GET of
 * invoices.invoice_note, at most one row (never a head-only count: see the 067 probe above), a column 073 adds in the same
 * transaction as everything else
 * (void_invoice, invoices_void_guard, check_invoice_line, invoices.delivery_address, customers.mobile). Admin and office ask it (the
 * screens that use it are theirs); other roles just get 0 rows. A missing column means "not yet"; any other failure (offline, a
 * timeout) is not an answer: the feature stays hidden for that call (it writes, so it waits for a real yes) and the next call asks again.
 */
let cached073: boolean | null = null;
let pending073: Promise<boolean> | null = null;

export async function databaseHas073(): Promise<boolean> {
  if (cached073 !== null) return cached073;
  if (!supabase) return false;
  pending073 ??= (async () => {
    try {
      // A GET: a missing column comes back as 400 with 42703 (or PGRST204), which a HEAD request would lose.
      const result = await supabase!.from("invoices").select("invoice_note").limit(1);
      const present = featurePresent(result);
      if (present !== null) cached073 = present;
      return present ?? false;
    } catch {
      return false;
    } finally {
      pending073 = null;
    }
  })();
  return pending073;
}

/**
 * Does the database have 075 (site network check, phase 1; refused late time actions reported to the office)? A GET of
 * time_sync_rejections.id, at most one row (never a head-only count: see the 067 probe above), a table 075 adds in the same transaction
 * as everything else (site_networks, site_network_settings, site_network_members, the clock check, report/resolve). Row rules return
 * at most the caller's own rows (admin and office: the company's), so every role can ask. A missing table means "not yet"; any other
 * failure is not an answer: the feature stays hidden for that call and the next call asks again.
 */
let cached075: boolean | null = null;
let pending075: Promise<boolean> | null = null;

export async function databaseHas075(): Promise<boolean> {
  if (cached075 !== null) return cached075;
  if (!supabase) return false;
  pending075 ??= (async () => {
    try {
      const result = await supabase!.from("time_sync_rejections").select("id").limit(1);
      const present = featurePresent(result);
      if (present !== null) cached075 = present;
      return present ?? false;
    } catch {
      return false;
    } finally {
      pending075 = null;
    }
  })();
  return pending075;
}

/**
 * "Does the database have 084?" (Xero + Integrations, G22). A GET of at most one integration_mappings row, which 084 creates in the same
 * transaction as everything else (connections, the send log, integration_overview, integration_set_mapping, integration_retry_send). Row
 * rules give the company's admins its rows and everyone else none, so any role may ask. A missing table means "not yet": the Integrations
 * link and page stay hidden. Any other failure (offline, a timeout) is not an answer: as for 067 and 068 the feature is not hidden for it
 * (the page's own integration_overview call then says "not yet" only on a missing object) and the next call asks again.
 */
let cached084: boolean | null = null;
let pending084: Promise<boolean> | null = null;

export async function databaseHas084(): Promise<boolean> {
  if (cached084 !== null) return cached084;
  if (!supabase) return false;
  pending084 ??= (async () => {
    try {
      const present = featurePresent(await supabase!.from("integration_mappings").select("id").limit(1));
      if (present !== null) cached084 = present;
      return present ?? true;
    } catch {
      return true;
    } finally {
      pending084 = null;
    }
  })();
  return pending084;
}

/**
 * Does the database have 124 (a supplier purchase order linked to the customer quote or job it was bought for, with the part of its value
 * that is for it)? A GET of purchase_orders.linked_net, at most one row (never a head-only count: see the 067 probe above), a column 124
 * adds in the same transaction as quote_id, job_id and their same-company triggers. Only admin and office read purchase orders (others get
 * 0 rows, which is still "present"). A missing column means "not yet": the PO form shows no link field, the PO list reads only what existed
 * before, and the quote and job show no Bought in / Profit line. Any other failure is not an answer: hidden for that call, asked again next.
 */
let cached124: boolean | null = null;
let pending124: Promise<boolean> | null = null;

export async function databaseHas124(): Promise<boolean> {
  if (cached124 !== null) return cached124;
  if (!supabase) return false;
  pending124 ??= (async () => {
    try {
      const present = featurePresent(await supabase!.from("purchase_orders").select("linked_net").limit(1));
      if (present !== null) cached124 = present;
      return present ?? false;
    } catch {
      return false;
    } finally {
      pending124 = null;
    }
  })();
  return pending124;
}

let cached197: boolean | null = null;
let pending197: Promise<boolean> | null = null;

/**
 * Does the database have p197 (costing hours on quote lines: quote_line_items.setup_hours / cycle_hours)? A GET of that column, at most
 * one row (never head-only: see the 067 probe above). A missing column means "not yet": nothing then reads or writes the hours and the
 * quote and booking screens behave exactly as before. Any other failure (offline, a timeout) is not an answer: TRUE for this call and asked
 * again next time, as for 068, because a false answer would leave the hours out of a draft's re-save and wipe them. If the column really is
 * absent the read errors and the save stops, it never stores NULL over saved hours.
 * Only a "yes" is remembered for the life of the tab. A "no" is asked again next time (concurrent callers share one read): a tab opened
 * before p197 was applied would otherwise keep re-saving drafts without the hours, and replace_draft_quote would store NULL over hours saved since.
 */
export async function databaseHas197(): Promise<boolean> {
  if (cached197 === true) return true;
  if (!supabase) return false;
  pending197 ??= (async () => {
    try {
      const present = featurePresent(await supabase!.from("quote_line_items").select("setup_hours").limit(1));
      if (present === true) cached197 = true; // only "yes" is remembered: a tab opened before p197 is applied must notice it afterwards
      return present ?? true;
    } catch {
      return true;
    } finally {
      pending197 = null;
    }
  })();
  return pending197;
}

/**
 * A save or read that touched the p197 columns failed with "column does not exist" (42703 / PGRST204): p197 was rolled back (or never there),
 * so forget a remembered "yes" and let the next call ask again. Anything else is left alone.
 */
export function forgetDatabaseHas197IfMissing<E>(error: E): E {
  if (error && typeof error === "object" && missingDbObject(error as { code?: string | null; message?: string | null })) cached197 = null;
  return error; // so a caller can write `throw forgetDatabaseHas197IfMissing(error)`
}

/** Functions a proposal adds with no table or column to read: each is asked for with nothing in it, which it refuses before it reads or changes anything. */
const ASKED_WITH_NOTHING = {
  /** p202: join two saved customers of the same name. */
  join_duplicate_customer: { p_keep: null, p_duplicate: null, p_reason: null },
  /** p203: unlink an inbox e-mail from its quote or purchase order. */
  unlink_inbound_email: { p_email: null, p_kind: null, p_target: null },
} as const;
export type ProbedFunction = keyof typeof ASKED_WITH_NOTHING;
const functionsThere = new Set<ProbedFunction>();
const functionsAsked = new Map<ProbedFunction, Promise<boolean>>();

/**
 * Does the database have this function? Only its own refusal is a yes (22023 "choose two records", or 42501 "not you": both come from inside
 * it). A missing function, any other failure and no answer at all are "not now": the button stays hidden and the next caller asks again, as
 * the feature writes. Only a yes is remembered, so a tab opened before the update notices it afterwards.
 */
export async function databaseHasFunction(name: ProbedFunction): Promise<boolean> {
  if (functionsThere.has(name)) return true;
  if (!supabase) return false;
  let asked = functionsAsked.get(name);
  if (!asked) {
    asked = (async () => {
      try {
        const { error } = await supabase!.rpc(name, ASKED_WITH_NOTHING[name]);
        const there = error?.code === "22023" || error?.code === "42501";
        if (there) functionsThere.add(name);
        return there;
      } catch {
        return false;
      } finally {
        functionsAsked.delete(name);
      }
    })();
    functionsAsked.set(name, asked);
  }
  return asked;
}

let cached207: boolean | null = null;
let pending207: Promise<boolean> | null = null;

/**
 * Does the database have p207 (record_invoice_overpayment: a payment above what an invoice owes, the extra kept as customer credit)? p207
 * adds only that function, so there is no table or column to read: it is called with nothing filled in, which it always refuses before it
 * reads or writes anything ("A request id is required", or "not authorised"). Missing (PGRST202) means "not yet": more than the balance is
 * refused as before. Any other failure (offline, a timeout) is not an answer: not offered for that call, as it writes, and asked again next.
 * Only a "yes" is remembered, so a tab opened before p207 is applied notices it afterwards.
 */
export async function databaseHas207(): Promise<boolean> {
  if (cached207 === true) return true;
  if (!supabase) return false;
  pending207 ??= (async () => {
    try {
      const { error } = await supabase!.rpc("record_invoice_overpayment", { p_invoice: null, p_amount: null, p_paid_on: null, p_method: null, p_reference: null, p_request_id: null, p_credit: null, p_seen_paid: null });
      const present = error?.code === "22023" || error?.code === "42501";
      if (present) cached207 = true;
      return present;
    } catch {
      return false;
    } finally {
      pending207 = null;
    }
  })();
  return pending207;
}

/** p207 turned out to be missing (rolled back): forget the remembered "yes". */
export function forgetDatabaseHas207() {
  cached207 = null;
}

/** For tests: forget the cached answers. */
export function resetDatabaseFeatureCache() {
  cached067 = null;
  pending067 = null;
  cached068 = null;
  pending068 = null;
  cached073 = null;
  pending073 = null;
  cached075 = null;
  pending075 = null;
  cached084 = null;
  pending084 = null;
  cached124 = null;
  pending124 = null;
  cached197 = null;
  pending197 = null;
  functionsThere.clear();
  functionsAsked.clear();
  cached207 = null;
  pending207 = null;
}
