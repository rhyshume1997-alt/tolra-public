// The Business Inbox's pure logic and its database calls (module 6; request by Rhys, 8 Dec 2026; proposal p200). The default Inbox view is
// "Business inbox": correspondence and whatever needs attention. "All emails" still lists everything stored, hidden mail included.
// Inputs: the view, the person's filters (text boxes, dates, selects), stored rows, a Supabase client (the browser's, under the person's own session).
// Outputs: PostgREST query steps (QueryOp) for a view and for the filters, the same membership rule as a pure function (inBusinessInbox), and the
// calls to p200's hide_inbound_email, restore_inbound_email, set_inbound_email_kind, add_inbox_rule, delete_inbox_rule, apply_inbox_rules.
// Hiding and reclassifying are Tolra-side only: nothing here (or in the Inbox page) calls Microsoft Graph, moves, flags, deletes or sends anything.
// Without p200 the Business inbox is computed from kind and sort status only, and every p200 call answers P200_NEEDED: nothing crashes or hides wrongly.
// Must not change: user text never reaches a PostgREST filter unescaped (escapeSearch); unsure, bounce and NULL-kind mail is never taken out of the
// Business inbox by a rule or by its kind (the SQL enforces the same limits for rules, tests/db/business-inbox-200.test.ts).
import type { SupabaseClient } from "@supabase/supabase-js";

import { missingDbObject } from "@/lib/db-missing";
import { INBOX_KINDS, isInboxKind, SUPPLIER_KINDS, type InboxKind } from "@/lib/integrations/microsoft/inbox-kinds";

export const P200_NEEDED = "This needs the database update (p200), which hasn't been applied yet.";

// ---- membership -----------------------------------------------------------------------------------------------------------------------------

/** What the Business inbox rule reads of a row. */
export type BusinessFields = { kind: InboxKind | null; sortStatus: "to_sort" | "sorted" | "ignored" | null; hiddenState: "hidden" | "shown" | null };

/**
 * The Business inbox: everything except mail hidden by a person or a rule, automatic replies and system mail (unless a person showed it) and
 * ignored mail. Unsure, unlabelled and bounce mail is always in it (a delivery failure must stay visible) except one a PERSON hid.
 * A person's Restore ('shown') puts any mail in. The same rule as businessExpr below.
 */
export function inBusinessInbox(r: BusinessFields): boolean {
  if (r.hiddenState === "hidden") return false;
  if (r.hiddenState === "shown") return true;
  if (r.kind === null || r.kind === "unsure" || r.kind === "bounce") return true;
  return r.kind !== "auto_reply" && r.kind !== "system" && r.sortStatus !== "ignored";
}

const BASE_EXPR = "kind.is.null,kind.in.(unsure,bounce),and(kind.not.in.(auto_reply,system),or(sort_status.is.null,sort_status.neq.ignored))";
/** The Business inbox as one PostgREST `or` filter. With p200: a person's/rule's hide and Restore are read too; without it, kind and sort status only. */
export function businessExpr(p200: boolean): string {
  return p200 ? `hidden_state.eq.shown,and(hidden_state.is.null,or(${BASE_EXPR}))` : BASE_EXPR;
}

// ---- user text in a PostgREST filter ----------------------------------------------------------------------------------------------------------

/**
 * The text a person typed, made safe for a PostgREST `ilike` inside an `or=(...)` list: control characters and `*` go, the LIKE wildcards % and _
 * and the backslash are escaped (so they match themselves), then the whole pattern is double-quoted with " and \ escaped, so a comma, a
 * parenthesis or a keyword inside it can never end the value or add a filter. Null when nothing is left to search for. At most 100 characters.
 */
export function escapeSearch(input: string): string | null {
  // eslint-disable-next-line no-control-regex
  const text = input.replace(/[\u0000-\u001F\u007F*]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  if (!text) return null;
  const like = text.replace(/[\\%_]/g, (c) => `\\${c}`);
  const quoted = `*${like}*`.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${quoted}"`;
}

const contains = (cols: readonly string[], text: string): string | null => {
  const v = escapeSearch(text);
  return v ? cols.map((c) => `${c}.ilike.${v}`).join(",") : null;
};

// ---- filters --------------------------------------------------------------------------------------------------------------------------------

export type RecordFilter = "any" | "none" | "rfq" | "quote" | "purchase_order" | "invoice";
export type InboxFilters = {
  /** Text over subject, sender and preview. */
  search: string;
  /** Text in the sender's address or name. */
  sender: string;
  customerId: string | null;
  /** Only mail with a supplier label. */
  supplier: boolean;
  kind: InboxKind | null;
  record: RecordFilter | null;
  /** yyyy-mm-dd, inclusive. */
  from: string | null;
  to: string | null;
  attachments: "yes" | "no" | null;
  status: "to_sort" | "sorted" | "ignored" | null;
};
export const NO_FILTERS: InboxFilters = { search: "", sender: "", customerId: null, supplier: false, kind: null, record: null, from: null, to: null, attachments: null, status: null };

/** How many of the filters (not the search box) are set. */
export function activeFilterCount(f: InboxFilters): number {
  return [f.sender.trim(), f.customerId, f.supplier || null, f.kind, f.record, f.from, f.to, f.attachments, f.status].filter(Boolean).length;
}

/** One step of a query; applied in order. Only these shapes ever reach the database. */
export type QueryOp =
  | { op: "eq"; col: string; val: string | boolean }
  | { op: "is"; col: string; val: null }
  | { op: "gte" | "lt"; col: string; val: string }
  | { op: "in"; col: string; vals: readonly string[] }
  | { op: "or"; expr: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (d: string | null): d is string => d !== null && DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString();
const RECORD_COLUMNS = { rfq: "rfq_id", quote: "linked_quote_id", purchase_order: "linked_purchase_order_id", invoice: "linked_invoice_id" } as const;

/** The query steps for the person's filters. An invalid value (a bad date, a malformed customer id) adds no step. Dates are UTC days. */
export function filterOps(f: InboxFilters): QueryOp[] {
  const ops: QueryOp[] = [];
  const search = contains(["subject", "from_address", "from_name", "body_preview"], f.search);
  if (search) ops.push({ op: "or", expr: search });
  const sender = contains(["from_address", "from_name"], f.sender);
  if (sender) ops.push({ op: "or", expr: sender });
  if (f.customerId && UUID.test(f.customerId)) ops.push({ op: "eq", col: "matched_customer_id", val: f.customerId });
  if (f.supplier) ops.push({ op: "in", col: "kind", vals: SUPPLIER_KINDS });
  if (f.kind && isInboxKind(f.kind)) ops.push({ op: "eq", col: "kind", val: f.kind });
  if (f.record === "any") ops.push({ op: "or", expr: Object.values(RECORD_COLUMNS).map((c) => `${c}.not.is.null`).join(",") });
  else if (f.record === "none") for (const c of Object.values(RECORD_COLUMNS)) ops.push({ op: "is", col: c, val: null });
  else if (f.record && f.record in RECORD_COLUMNS) ops.push({ op: "or", expr: `${RECORD_COLUMNS[f.record as keyof typeof RECORD_COLUMNS]}.not.is.null` });
  if (validDay(f.from)) ops.push({ op: "gte", col: "received_at", val: `${f.from}T00:00:00.000Z` });
  if (validDay(f.to)) ops.push({ op: "lt", col: "received_at", val: nextDay(f.to) });
  if (f.attachments === "yes") ops.push({ op: "eq", col: "has_attachments", val: true });
  else if (f.attachments === "no") ops.push({ op: "or", expr: "has_attachments.is.null,has_attachments.eq.false" });
  if (f.status === "to_sort" || f.status === "sorted" || f.status === "ignored") ops.push({ op: "eq", col: "sort_status", val: f.status });
  return ops;
}

/** A minimal PostgREST filter builder (the browser client's), so the steps can be applied to a real or a fake one. */
export type Filterable<Q> = {
  eq: (c: string, v: string | boolean) => Q; or: (f: string) => Q; is?: (c: string, v: null) => Q; gte?: (c: string, v: string) => Q;
  lt?: (c: string, v: string) => Q; in?: (c: string, v: readonly string[]) => Q;
};
export function applyOps<Q extends Filterable<Q>>(q: Q, ops: readonly QueryOp[]): Q {
  let out = q;
  for (const o of ops) {
    if (o.op === "eq") out = out.eq(o.col, o.val);
    else if (o.op === "or") out = out.or(o.expr);
    else if (o.op === "is") out = out.is!(o.col, o.val);
    else if (o.op === "gte") out = out.gte!(o.col, o.val);
    else if (o.op === "lt") out = out.lt!(o.col, o.val);
    else if (o.op === "in") out = out.in!(o.col, o.vals);
  }
  return out;
}

// ---- hide, restore, reclassify ------------------------------------------------------------------------------------------------------------------

type DbError = { code?: string; hint?: string; message?: string };
export type ActionResult<T = Record<string, never>> = ({ ok: true } & T) | { ok: false; message: string; needsUpdate?: boolean };

/** Fixed wording for every refusal; the database's own message is never shown. */
export function businessError(error: DbError, what: string): { ok: false; message: string; needsUpdate?: boolean } {
  if (missingDbObject(error)) return { ok: false, message: P200_NEEDED, needsUpdate: true };
  if (error.hint === "switch_off") return { ok: false, message: "The inbox is switched off for your company." };
  if (error.hint === "support_refused") return { ok: false, message: "Support access can't change e-mails." };
  if (error.code === "42501") return { ok: false, message: "You can't do this. Check your role and your second sign-in step." };
  if (error.code === "P0002") return { ok: false, message: "That e-mail or rule is no longer there." };
  if (error.code === "22023") return { ok: false, message: "That isn't allowed. Check what you entered." };
  if (error.code === "54000") return { ok: false, message: "There are too many rules. Delete one first." };
  return { ok: false, message: `Couldn't ${what}. Try again.` };
}

async function call(db: SupabaseClient, fn: string, args: Record<string, unknown>, what: string): Promise<ActionResult<{ data: Record<string, unknown> }>> {
  try {
    const { data, error } = await db.rpc(fn, args);
    if (error) return businessError(error as DbError, what);
    return { ok: true, data: (data ?? {}) as Record<string, unknown> };
  } catch {
    return { ok: false, message: `Couldn't ${what}. Try again.` };
  }
}

/** A person's Hide: Tolra only. */
export const hideInboxEmail = (db: SupabaseClient, emailId: string) => call(db, "hide_inbound_email", { p_email: emailId }, "hide the e-mail");
/** A person's Restore: shows it in the Business inbox; no rule hides it again. */
export const restoreInboxEmail = (db: SupabaseClient, emailId: string) => call(db, "restore_inbound_email", { p_email: emailId }, "restore the e-mail");
/** A person's change of label, from the fixed list. The classifier's own label is kept by the database (kind_auto). */
export async function reclassifyInboxEmail(db: SupabaseClient, emailId: string, kind: InboxKind) {
  if (!isInboxKind(kind)) return { ok: false as const, message: "That isn't a label." };
  return call(db, "set_inbound_email_kind", { p_email: emailId, p_kind: kind }, "change the label");
}

// ---- rules ------------------------------------------------------------------------------------------------------------------------------------

export const RULE_MATCH_TYPES = ["sender", "domain", "sender_pattern", "subject_contains"] as const;
export type RuleMatchType = (typeof RULE_MATCH_TYPES)[number];
export type InboxRule = { id: string; matchType: RuleMatchType; matchValue: string; action: "hide" | "set_kind"; kind: InboxKind | null; createdAt: string };
export type RuleEffect = { hidden: number; reclassified: number };

export const RULE_MATCH_LABELS: Record<RuleMatchType, string> = {
  sender: "Sender address is", domain: "Sender's domain is", sender_pattern: "Sender name part contains (e.g. noreply)", subject_contains: "Subject contains",
};

export function toInboxRule(r: Record<string, unknown>): InboxRule | null {
  const t = RULE_MATCH_TYPES.find((m) => m === r.match_type);
  if (typeof r.id !== "string" || !t || typeof r.match_value !== "string" || (r.action !== "hide" && r.action !== "set_kind")) return null;
  return { id: r.id, matchType: t, matchValue: r.match_value, action: r.action, kind: isInboxKind(r.kind) ? r.kind : null, createdAt: typeof r.created_at === "string" ? r.created_at : "" };
}

/** One line for the Rules list: what the rule matches and what it does. */
export function describeRule(rule: InboxRule, kindLabel: (k: InboxKind) => string): string {
  const what = rule.matchType === "sender" ? `mail from ${rule.matchValue}` : rule.matchType === "domain" ? `mail from @${rule.matchValue}`
    : rule.matchType === "sender_pattern" ? `mail from a sender whose name contains "${rule.matchValue}"` : `mail whose subject contains "${rule.matchValue}"`;
  return rule.action === "hide" ? `Hide ${what}` : `Label ${what} as ${rule.kind ? kindLabel(rule.kind) : "?"}`;
}

/** What the Rules list says about one rule's past work: the e-mails it hid or relabelled (they stay so if the rule is deleted). */
export function describeEffect(rule: InboxRule, effect: RuleEffect | undefined): string {
  if (!effect) return "Count not available";
  const n = rule.action === "hide" ? effect.hidden : effect.reclassified;
  if (n === 0) return rule.action === "hide" ? "Hasn't hidden anything" : "Hasn't relabelled anything";
  return `${rule.action === "hide" ? "Hid" : "Relabelled"} ${n} e-mail${n === 1 ? "" : "s"}`;
}

export type RulesLoad = { ok: true; rules: InboxRule[]; effects: Map<string, RuleEffect> } | { ok: false; reason: "needs_update" | "failed" };

/** Every rule of the company (RLS decides) and, for each, how many e-mails it hid and relabelled. Never throws. */
export async function loadInboxRules(db: SupabaseClient): Promise<RulesLoad> {
  try {
    const { data, error } = await db.from("inbox_rules").select("id, match_type, match_value, action, kind, created_at").order("created_at", { ascending: true }).limit(500);
    if (error) return { ok: false, reason: missingDbObject(error as DbError) ? "needs_update" : "failed" };
    const rules = (Array.isArray(data) ? (data as Array<Record<string, unknown>>) : []).map(toInboxRule).filter((r): r is InboxRule => r !== null);
    const effects = new Map<string, RuleEffect>();
    const count = async (col: "hidden_rule_id" | "kind_rule_id", id: string): Promise<number | null> => {
      const { count: n, error: e } = await db.from("inbound_emails").select("id", { count: "exact", head: true }).eq(col, id);
      return e || typeof n !== "number" ? null : n;
    };
    for (let i = 0; i < rules.length; i += 10) {
      await Promise.all(rules.slice(i, i + 10).map(async (r) => {
        const [hidden, reclassified] = await Promise.all([count("hidden_rule_id", r.id), count("kind_rule_id", r.id)]);
        if (hidden !== null && reclassified !== null) effects.set(r.id, { hidden, reclassified });
      }));
    }
    return { ok: true, rules, effects };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

export type RuleDraft = { matchType: RuleMatchType; matchValue: string; action: "hide" | "set_kind"; kind: InboxKind | null };
/** Checks a draft the way the database will, so the person gets a plain message first. Null when it is fine. */
export function ruleDraftProblem(d: RuleDraft): string | null {
  const v = d.matchValue.trim().toLowerCase().replace(d.matchType === "domain" ? /^@/ : /^$/, "");
  if (!v) return "Enter what to match.";
  if (v.length > 200) return "That is too long.";
  if (d.matchType === "sender" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return "Enter a full e-mail address.";
  if (d.matchType === "domain" && !/^[^@\s]+\.[^@\s]+$/.test(v)) return "Enter a domain such as example.com.";
  if (d.matchType === "sender_pattern" && (/[@\s]/.test(v) || v.length < 3)) return "Enter at least 3 letters with no @ or spaces, such as noreply.";
  if (d.matchType === "subject_contains" && v.length < 3) return "Enter at least 3 characters.";
  if (d.action === "set_kind" && (!d.kind || !(INBOX_KINDS as readonly string[]).includes(d.kind))) return "Choose a label.";
  return null;
}

export const addInboxRule = async (db: SupabaseClient, d: RuleDraft) => {
  const problem = ruleDraftProblem(d);
  if (problem) return { ok: false as const, message: problem };
  return call(db, "add_inbox_rule", { p_match_type: d.matchType, p_match_value: d.matchValue, p_action: d.action, p_kind: d.action === "set_kind" ? d.kind : null }, "add the rule");
};
/** Deletes the rule only: what it already hid or relabelled stays as it is. */
export const deleteInboxRule = (db: SupabaseClient, ruleId: string) => call(db, "delete_inbox_rule", { p_rule: ruleId }, "delete the rule");
/** The person's "apply to existing": every rule over every stored e-mail of the company. Never overrides a person's decision. */
export async function applyInboxRules(db: SupabaseClient): Promise<ActionResult<{ hidden: number; relabelled: number }>> {
  const r = await call(db, "apply_inbox_rules", {}, "apply the rules");
  if (!r.ok) return r;
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  return { ok: true, hidden: n(r.data.hidden), relabelled: n(r.data.kind_set) };
}

/** The customers a person may filter by (the signed-in company's, RLS decides), by name. A failed read: none. */
export async function loadCustomerChoices(db: SupabaseClient): Promise<Array<{ id: string; name: string }>> {
  try {
    const { data, error } = await db.from("customers").select("id, name").order("name", { ascending: true }).limit(1000);
    if (error || !Array.isArray(data)) return [];
    return (data as Array<Record<string, unknown>>).filter((c) => typeof c.id === "string" && typeof c.name === "string").map((c) => ({ id: c.id as string, name: c.name as string }));
  } catch {
    return [];
  }
}
