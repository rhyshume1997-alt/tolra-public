/**
 * Business Inbox (module 6; p200): the pure rules (what the Business inbox holds), the filters and their escaping, the query steps, the p200
 * fallback, the one-call actions, the rule drafts, the SQL's safety limits (text pins; the database tests prove them), and that nothing here writes
 * to Microsoft Graph. Supabase is faked; nothing reaches the network.
 * Must not change: hiding is Tolra-side only; unsure, unlabelled and bounce mail stays in the Business inbox; a rule never hides known-customer or supplier mail.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import {
  activeFilterCount, applyInboxRules, applyOps, businessExpr, describeEffect, describeRule, escapeSearch, filterOps, hideInboxEmail, inBusinessInbox, NO_FILTERS,
  P200_NEEDED, reclassifyInboxEmail, restoreInboxEmail, ruleDraftProblem, toInboxRule, type BusinessFields, type InboxFilters, type QueryOp,
} from "@/lib/integrations/microsoft/inbox-business";
import { INBOX_KINDS, SUPPLIER_KINDS, type InboxKind } from "@/lib/integrations/microsoft/inbox-kinds";
import { countInbox, INBOX_COLUMNS, INBOX_COLUMNS_P200, inboxFilterOptions, inboxLabel, loadInbox } from "@/lib/integrations/microsoft/inbox-list";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const f = (patch: Partial<InboxFilters>): InboxFilters => ({ ...NO_FILTERS, ...patch });
const b = (kind: InboxKind | null, sortStatus: BusinessFields["sortStatus"] = "sorted", hiddenState: BusinessFields["hiddenState"] = null): BusinessFields => ({ kind, sortStatus, hiddenState });

describe("what the Business inbox holds", () => {
  it("everything except hidden mail, automatic and system mail, and ignored mail", () => {
    expect(inBusinessInbox(b("rfq"))).toBe(true);
    expect(inBusinessInbox(b("customer_po", "to_sort"))).toBe(true);
    expect(inBusinessInbox(b("reply", "ignored"))).toBe(false);
    expect(inBusinessInbox(b("auto_reply", "ignored"))).toBe(false);
    expect(inBusinessInbox(b("system", "sorted"))).toBe(false);
    expect(inBusinessInbox(b("reply", "sorted", "hidden"))).toBe(false);
  });
  it("unsure, unlabelled and bounce mail is always in it, even when its status says ignored", () => {
    for (const status of ["to_sort", "sorted", "ignored", null] as const) {
      expect(inBusinessInbox(b("unsure", status))).toBe(true);
      expect(inBusinessInbox(b("bounce", status))).toBe(true);
      expect(inBusinessInbox(b(null, status))).toBe(true);
    }
  });
  it("a delivery failure stays in the Business inbox however a rule matched its sender (a rule never hides it: the row carries no hidden decision)", () => {
    expect(inBusinessInbox({ kind: "bounce", sortStatus: "ignored", hiddenState: null })).toBe(true);
    // and the database refuses a rule hide of it (tests/db/business-inbox-200.test.ts), pinned here in the SQL
    const sql = read("supabase/proposals/p200_business_inbox.sql");
    const hide = sql.slice(sql.indexOf("-- 2. hide rules"), sql.indexOf("RETURN jsonb_build_object('kind_set'"));
    expect(hide).toContain("e.kind NOT IN ('unsure', 'bounce',");
    expect(hide).toContain("e.kind IS NOT NULL");
    expect(hide).toContain("e.answers_history_id IS NULL");
  });
  it("a person's Restore puts any mail in; a person's Hide takes any mail out", () => {
    expect(inBusinessInbox(b("system", "ignored", "shown"))).toBe(true);
    expect(inBusinessInbox(b("bounce", "sorted", "hidden"))).toBe(false);
  });
  it("without p200 the same rule is computed from kind and status only", () => {
    expect(businessExpr(false)).toBe("kind.is.null,kind.in.(unsure,bounce),and(kind.not.in.(auto_reply,system),or(sort_status.is.null,sort_status.neq.ignored))");
    expect(businessExpr(false)).not.toContain("hidden_state");
    expect(businessExpr(true)).toContain("hidden_state.eq.shown,and(hidden_state.is.null,or(");
  });
  it("the Business inbox expression and the pure rule agree on every kind and status", () => {
    // evaluates businessExpr(true) over rows with a tiny reading of its own grammar, so the two can't drift apart
    const evalExpr = (expr: string, row: Record<string, string | null>): boolean => {
      const split = (s: string) => { const out: string[] = []; let d = 0; let cur = ""; for (const ch of s) { if (ch === "(") d++; if (ch === ")") d--; if (ch === "," && d === 0) { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out; };
      const term = (t: string): boolean => {
        const g = /^(and|or)\((.*)\)$/.exec(t);
        if (g) return g[1] === "and" ? split(g[2]).every(term) : split(g[2]).some(term);
        const m = /^(\w+)\.(is\.null|eq\.(\w+)|neq\.(\w+)|in\.\(([^)]*)\)|not\.in\.\(([^)]*)\))$/.exec(t)!;
        const v = row[m[1]] ?? null;
        if (m[2] === "is.null") return v === null;
        if (m[3]) return v === m[3];
        if (m[4]) return v !== null && v !== m[4];
        if (m[5]) return v !== null && m[5].split(",").includes(v);
        return v !== null && !m[6].split(",").includes(v);
      };
      return split(expr).some(term);
    };
    for (const kind of [null, ...INBOX_KINDS]) for (const sort of [null, "to_sort", "sorted", "ignored"] as const) for (const hid of [null, "hidden", "shown"] as const) {
      const row = { kind, sort_status: sort, hidden_state: hid };
      expect(evalExpr(businessExpr(true), row), JSON.stringify(row)).toBe(inBusinessInbox({ kind, sortStatus: sort, hiddenState: hid }));
      if (hid === null) expect(evalExpr(businessExpr(false), row)).toBe(inBusinessInbox({ kind, sortStatus: sort, hiddenState: null }));
    }
  });
});

describe("user text in a filter", () => {
  it("is quoted and escaped: a comma, bracket, quote, keyword or wildcard can never end the value or add a filter", () => {
    expect(escapeSearch("invoice 123")).toBe('"*invoice 123*"');
    expect(escapeSearch('a,subject.eq.x),or(id.gt.0')).toBe('"*a,subject.eq.x),or(id.gt.0*"');
    expect(escapeSearch('say "hi"')).toBe('"*say \\"hi\\"*"');
    expect(escapeSearch("50% off_now")).toBe('"*50\\\\% off\\\\_now*"');
    expect(escapeSearch("a\\b")).toBe('"*a\\\\\\\\b*"');
    expect(escapeSearch("x*y")).toBe('"*x y*"');
    expect(escapeSearch("  \n\t ")).toBeNull();
    expect(escapeSearch("a".repeat(500))).toBe(`"*${"a".repeat(100)}*"`);
    // every produced value sits inside one double-quoted string: no unescaped quote inside
    for (const evil of ['")', '",x.eq.1', "\\\"", "\u0000;--", "%%__"]) {
      const v = escapeSearch(evil);
      if (v) expect(v.slice(1, -1).replace(/\\./g, "")).not.toContain('"');
    }
  });
  it("search covers subject, sender and preview; sender covers address and name", () => {
    expect(filterOps(f({ search: "bracket" }))).toEqual([{ op: "or", expr: 'subject.ilike."*bracket*",from_address.ilike."*bracket*",from_name.ilike."*bracket*",body_preview.ilike."*bracket*"' }]);
    expect(filterOps(f({ sender: "acme" }))).toEqual([{ op: "or", expr: 'from_address.ilike."*acme*",from_name.ilike."*acme*"' }]);
    expect(filterOps(f({ search: "   " }))).toEqual([]);
  });
});

describe("the filters combine, and a bad value adds nothing", () => {
  const cid = "123e4567-e89b-12d3-a456-426614174000";
  it("each filter is one precise step", () => {
    const ops = filterOps(f({ customerId: cid, supplier: true, kind: "rfq", attachments: "yes", status: "ignored", from: "2026-12-01", to: "2026-12-07" }));
    expect(ops).toEqual<QueryOp[]>([
      { op: "eq", col: "matched_customer_id", val: cid }, { op: "in", col: "kind", vals: SUPPLIER_KINDS }, { op: "eq", col: "kind", val: "rfq" },
      { op: "gte", col: "received_at", val: "2026-12-01T00:00:00.000Z" }, { op: "lt", col: "received_at", val: "2026-12-08T00:00:00.000Z" },
      { op: "eq", col: "has_attachments", val: true }, { op: "eq", col: "sort_status", val: "ignored" },
    ]);
    expect(filterOps(f({ attachments: "no" }))).toEqual([{ op: "or", expr: "has_attachments.is.null,has_attachments.eq.false" }]);
  });
  it("associated record: any, none, or one type", () => {
    expect(filterOps(f({ record: "any" }))).toEqual([{ op: "or", expr: "rfq_id.not.is.null,linked_quote_id.not.is.null,linked_purchase_order_id.not.is.null,linked_invoice_id.not.is.null" }]);
    expect(filterOps(f({ record: "none" })).map((o) => (o.op === "is" ? o.col : ""))).toEqual(["rfq_id", "linked_quote_id", "linked_purchase_order_id", "linked_invoice_id"]);
    expect(filterOps(f({ record: "invoice" }))).toEqual([{ op: "or", expr: "linked_invoice_id.not.is.null" }]);
  });
  it("a malformed customer id, label, date or status is ignored, never sent", () => {
    expect(filterOps(f({ customerId: "x,or(id.gt.0)" }))).toEqual([]);
    expect(filterOps(f({ kind: "made_up" as InboxKind }))).toEqual([]);
    expect(filterOps(f({ from: "2026-13-45", to: "yesterday" }))).toEqual([]);
    expect(filterOps(f({ status: "deleted" as never }))).toEqual([]);
    expect(activeFilterCount(f({ sender: " ", kind: "rfq", supplier: true }))).toBe(2);
  });
  it("applyOps applies every step in order to a builder", () => {
    const calls: unknown[] = [];
    const q: Record<string, unknown> = {};
    for (const m of ["eq", "or", "is", "gte", "lt", "in"]) q[m] = (...a: unknown[]) => { calls.push([m, ...a]); return q; };
    applyOps(q as never, filterOps(f({ kind: "rfq", record: "none", from: "2026-12-01" })));
    expect(calls[0]).toEqual(["eq", "kind", "rfq"]);
    expect(calls.map((c) => (c as string[])[0])).toEqual(["eq", "is", "is", "is", "is", "gte"]);
  });
});

describe("reading the Business inbox, with and without p200", () => {
  const reader = (answers: Array<{ data?: unknown; error?: unknown }>) => {
    const calls: unknown[][] = [];
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "order", "eq", "or", "is", "gte", "lt", "in"]) chain[m] = (...a: unknown[]) => { calls.push([m, ...a]); return chain; };
    chain.limit = async (n: number) => { calls.push(["limit", n]); const a = answers.shift() ?? { data: [] }; return { data: a.data ?? null, error: a.error ?? null }; };
    return { db: { from: () => chain } as unknown as SupabaseClient, calls };
  };
  const row = { id: "1", received_at: "2026-12-07T09:00:00Z", kind: "reply", sort_status: "sorted", hidden_state: "hidden", hidden_reason: "rule", kind_auto: "system" };
  it("with p200: reads p200's columns and the Business inbox filter, and says p200 is there", async () => {
    const { db, calls } = reader([{ data: [row] }]);
    const r = await loadInbox(db, "business", { filters: f({ search: "po" }) });
    expect(r).toMatchObject({ ok: true, p200: true });
    expect(r.ok && r.rows[0]).toMatchObject({ hiddenState: "hidden", hiddenReason: "rule", kindAuto: "system" });
    expect(calls).toContainEqual(["select", INBOX_COLUMNS_P200]);
    expect(calls).toContainEqual(["or", businessExpr(true)]);
    expect(calls.filter((c) => c[0] === "or" && String(c[1]).includes("body_preview.ilike"))).toHaveLength(1);
  });
  it("without p200: the read is repeated on the old columns and the same view is computed from kind and status; nothing crashes", async () => {
    const { db, calls } = reader([{ error: { code: "42703", message: "column inbound_emails.hidden_state does not exist" } }, { data: [{ ...row, hidden_state: undefined }] }]);
    const r = await loadInbox(db, "business");
    expect(r).toMatchObject({ ok: true, p200: false });
    expect(calls).toContainEqual(["select", INBOX_COLUMNS]);
    expect(calls).toContainEqual(["or", businessExpr(false)]);
    expect(r.ok && r.rows[0]).toMatchObject({ hiddenState: null });
  });
  it("a known-missing p200 is not probed again, and the other views read exactly as before", async () => {
    const a = reader([{ data: [] }]);
    await loadInbox(a.db, "to_sort", { p200: false });
    expect(a.calls).toContainEqual(["select", INBOX_COLUMNS]);
    expect(a.calls).toContainEqual(["eq", "sort_status", "to_sort"]);
    expect(a.calls.filter((c) => c[0] === "select")).toHaveLength(1);
    const all = reader([{ data: [] }]);
    await loadInbox(all.db, "all", { p200: false });
    expect(all.calls.some((c) => c[0] === "or")).toBe(false);
    // a real failure is not mistaken for a missing update
    expect(await loadInbox(reader([{ error: { code: "XX000", message: "boom" } }]).db, "business")).toEqual({ ok: false, reason: "failed" });
  });
  it("All emails and the per-label chips stay; the Business inbox and All emails come first", () => {
    const opts = inboxFilterOptions({ business: 3, all: 9 });
    expect(opts.slice(0, 3).map((o) => o.label)).toEqual(["Business inbox", "All emails", "To sort"]);
    expect(opts.map((o) => o.value)).toEqual(expect.arrayContaining(["ignored", "bounce", "supplier_invoice"]));
    expect(inboxLabel("unsure")).toBe("Unsure");
  });
  it("counts: the Business inbox falls back to the old expression when p200 is missing", async () => {
    const seen: string[] = [];
    const db = { from: () => ({ select: () => {
      const q: Record<string, unknown> = { eq: () => q, or: (e: string) => { seen.push(e); return q; },
        then: (ok: (r: unknown) => unknown) => ok(seen[seen.length - 1] === businessExpr(true) ? { count: null, error: { code: "42703" } } : { count: 4, error: null }) };
      return q;
    } }) } as unknown as SupabaseClient;
    expect((await countInbox(db)).business).toBe(4);
    expect(seen).toContain(businessExpr(false));
  });
});

describe("hide, restore, reclassify and the rules call only p200's functions", () => {
  const rpc = (result: { data?: unknown; error?: unknown }) => {
    const calls: Array<[string, unknown]> = [];
    return { db: { rpc: async (fn: string, args: unknown) => { calls.push([fn, args]); return { data: result.data ?? null, error: result.error ?? null }; } } as unknown as SupabaseClient, calls };
  };
  it("one call each, with the e-mail (and label)", async () => {
    const a = rpc({ data: {} });
    await hideInboxEmail(a.db, "e1"); await restoreInboxEmail(a.db, "e1"); await reclassifyInboxEmail(a.db, "e1", "complaint");
    expect(a.calls).toEqual([["hide_inbound_email", { p_email: "e1" }], ["restore_inbound_email", { p_email: "e1" }], ["set_inbound_email_kind", { p_email: "e1", p_kind: "complaint" }]]);
    expect(await reclassifyInboxEmail(a.db, "e1", "nonsense" as InboxKind)).toMatchObject({ ok: false });
    expect(a.calls).toHaveLength(3);
    const apply = rpc({ data: { hidden: 3, kind_set: 1 } });
    expect(await applyInboxRules(apply.db)).toEqual({ ok: true, hidden: 3, relabelled: 1 });
    expect(apply.calls).toEqual([["apply_inbox_rules", {}]]);
  });
  it("without p200 each says it needs the database update (p200); other refusals have fixed wording", async () => {
    for (const code of ["PGRST202", "42883"]) expect(await hideInboxEmail(rpc({ error: { code, message: "x" } }).db, "e1")).toEqual({ ok: false, message: P200_NEEDED, needsUpdate: true });
    expect(P200_NEEDED).toContain("(p200)");
    const msg = async (error: unknown) => { const r = await restoreInboxEmail(rpc({ error }).db, "e1"); return r.ok ? null : r.message; };
    expect(await msg({ code: "42501", hint: "switch_off", message: "x" })).toBe("The inbox is switched off for your company.");
    expect(await msg({ code: "P0002", message: "secret" })).toBe("That e-mail or rule is no longer there.");
    expect(await msg({ code: "XX000", message: "secret detail" })).toBe("Couldn't restore the e-mail. Try again.");
  });
});

describe("rules in the UI's words", () => {
  it("drafts are checked the way the database checks them", () => {
    const d = (matchType: never, matchValue: string, action: "hide" | "set_kind" = "hide", kind: InboxKind | null = null) => ruleDraftProblem({ matchType, matchValue, action, kind });
    expect(d("sender" as never, "alerts@vendor.example")).toBeNull();
    expect(d("sender" as never, "vendor.example")).toMatch(/full e-mail/);
    expect(d("domain" as never, "@vendor.example")).toBeNull();
    expect(d("domain" as never, "nodot")).toMatch(/domain/);
    expect(d("sender_pattern" as never, "no")).toMatch(/3 letters/);
    expect(d("subject_contains" as never, "weekly digest")).toBeNull();
    expect(d("subject_contains" as never, "weekly digest", "set_kind")).toMatch(/label/);
    expect(d("subject_contains" as never, "weekly digest", "set_kind", "supplier")).toBeNull();
    expect(d("domain" as never, "")).toMatch(/Enter what/);
  });
  it("every rule reads as a sentence, and its past work is counted", () => {
    const hide = toInboxRule({ id: "r1", match_type: "domain", match_value: "vendor.example", action: "hide", kind: null, created_at: "2026-12-08T09:00:00Z" })!;
    const kind = toInboxRule({ id: "r2", match_type: "subject_contains", match_value: "statement", action: "set_kind", kind: "supplier_invoice", created_at: "" })!;
    expect(describeRule(hide, inboxLabel)).toBe("Hide mail from @vendor.example");
    expect(describeRule(kind, inboxLabel)).toBe('Label mail whose subject contains "statement" as Supplier invoice');
    expect(describeEffect(hide, { hidden: 12, reclassified: 0 })).toBe("Hid 12 e-mails");
    expect(describeEffect(hide, { hidden: 1, reclassified: 0 })).toBe("Hid 1 e-mail");
    expect(describeEffect(hide, { hidden: 0, reclassified: 0 })).toBe("Hasn't hidden anything");
    expect(describeEffect(kind, { hidden: 0, reclassified: 4 })).toBe("Relabelled 4 e-mails");
    expect(describeEffect(kind, undefined)).toBe("Count not available");
    expect(toInboxRule({ id: "x", match_type: "weird", match_value: "a", action: "hide" })).toBeNull();
  });
});

describe("p200's SQL limits (text pins; tests/db/business-inbox-200.test.ts proves them on the database)", () => {
  const sql = read("supabase/proposals/p200_business_inbox.sql");
  const hide = sql.slice(sql.indexOf("-- 2. hide rules"), sql.indexOf("RETURN jsonb_build_object('kind_set'"));
  it("a rule can never hide a known customer's or a supplier's mail, unsure, unlabelled or bounce mail, or an answer to our e-mail, or a decided mail", () => {
    expect(hide).toContain("e.matched_customer_id IS NULL");
    for (const kind of SUPPLIER_KINDS) expect(hide).toContain(`'${kind}'`);
    expect(hide).toContain("'unsure', 'bounce'");
    expect(hide).toContain("e.kind IS NOT NULL");
    expect(hide).toContain("e.answers_history_id IS NULL");
    expect(hide).toContain("e.hidden_state IS NULL"); // a person's Restore ('shown') and manual hide are never touched
    const kindStep = sql.slice(sql.indexOf("-- 1. set_kind rules"), sql.indexOf("-- 2. hide rules"));
    expect(kindStep).toContain("e.kind_set_by IS NULL");
    expect(kindStep).toContain("e.kind IS DISTINCT FROM 'bounce'");
  });
  it("the new tables and functions follow sort_inbound_email's guard; rule writes are functions only", () => {
    expect(sql).toContain("PERFORM public.assert_privileged_aal();");
    expect(sql).toContain("NOT public.has_org_role(ARRAY['admin', 'office'])");
    expect(sql).toContain("_session_membership()");
    expect(sql).toContain("public.inbox_flow_on(v_org)");
    expect(sql).toContain("security_audit.log_named_event");
    expect(sql).toContain("GRANT SELECT ON public.inbox_rules TO authenticated;");
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*inbox_rules/);
    expect(sql).not.toMatch(/(CREATE|DROP|ALTER)[^;]*mailbox_record_inbound_v2/i);
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.apply_inbox_rules_server(UUID, UUID) TO service_role;");
    expect(read("supabase/proposals/p200_business_inbox.rehearsal.md")).toContain("NOT YET REHEARSED");
  });
});

describe("hiding is Tolra-side only: no Microsoft Graph write", () => {
  const files = ["lib/integrations/microsoft/inbox-business.ts", "lib/integrations/microsoft/inbox-list.ts", "components/integrations/inbox-page.tsx",
    "components/integrations/inbox-rules-panel.tsx", "components/integrations/inbox-filters-panel.tsx"];
  it("the new and changed Inbox code imports nothing from Graph, the mail client, OAuth or the send routes, and makes no fetch", () => {
    for (const file of files) {
      const src = read(file);
      expect(src, file).not.toMatch(/from "@\/lib\/m365|integrations\/microsoft\/(client|oauth|consent|inbox"|sent-ids|attachment-names)|@\/lib\/email\/providers/);
      expect(src, file).not.toMatch(/graph\.microsoft\.com|GRAPH_BASE|\bfetch\(|sendMail|replyToMessage|forwardMessage|\/api\/mail/);
    }
    // the only database writes are p200's functions and p184's sort/clear
    const business = read("lib/integrations/microsoft/inbox-business.ts");
    const fns = [...business.matchAll(/(?:call|db\.rpc)\(\s*(?:db,\s*)?"([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(fns).toEqual(["add_inbox_rule", "apply_inbox_rules", "delete_inbox_rule", "hide_inbound_email", "restore_inbound_email", "set_inbound_email_kind"]);
  });
  it("Microsoft's code never moves, deletes, flags or patches a message: only reads, and the send, reply and forward calls", () => {
    const dirs = ["lib/integrations/microsoft", "lib/m365"];
    const sources = dirs.flatMap((d) => readdirSync(path.join(root, d)).filter((n) => n.endsWith(".ts")).map((n) => [`${d}/${n}`, read(`${d}/${n}`)] as const));
    expect(sources.length).toBeGreaterThan(5);
    const code = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    for (const [name, whole] of sources) {
      const src = code(whole);
      expect(src, name).not.toMatch(/method: *["'](PATCH|PUT|DELETE)["']/);
      expect(src, name).not.toMatch(/\/move\b|\/copy\b|\/permanentDelete|"flag"|followupFlag|isRead: *(true|false)|Mail\.ReadWrite/);
    }
    // The only POSTs: the sign-in token requests (oauth.ts, graph.ts), sendMail, reply and forward (graph.ts). A new one must be reviewed here on purpose.
    const posts = Object.fromEntries(sources.map(([name, src]) => [name, (code(src).match(/method: *"POST"/g) ?? []).length]).filter(([, n]) => n !== 0));
    expect(posts).toEqual({ "lib/integrations/microsoft/oauth.ts": 1, "lib/m365/graph.ts": 4 });
  });
});
