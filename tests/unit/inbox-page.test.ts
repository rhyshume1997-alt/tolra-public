/**
 * The Inbox page (plan "email to invoice", Track A, A1): lib/integrations/microsoft/inbox-list.ts (rows, filters, one-click actions, the read
 * and the sort call), the switch helpers, the menu link and the Settings switch. Supabase is faked; nothing reaches the network.
 * Must not change: no e-mail is hidden (machine mail is listed under its label); the only writes are p184's sort_inbound_email and clear_not_delivered; no action sends,
 * prices or records money; the page and its link are admin and office only and only while inbox-flow:on is on; the switch is admin only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { nextHiddenNav } from "@/components/jobs/jobs-reports-settings-card";
import { canOpenDestination } from "@/lib/destinations";
import { INBOX_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";
import { canSeeInbox, canSwitchInboxFlow, inboxFlowEnabled, inboxFlowSwitchChange } from "@/lib/integrations/microsoft/inbox-flow-switch";
import {
  clearNotDelivered, countInbox, DB_PAGE, filterInbox, INBOX_COLUMNS, INBOX_PAGE, inboxActions, inboxFilterOptions, loadInbox, olderThan, sortInboxEmail, TO_SORT_CAP,
  toInboxRow, type InboxRow,
} from "@/lib/integrations/microsoft/inbox-list";
import { sectionForPath } from "@/lib/sections";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

const raw = (id: string, kind: string | null, sort: string | null, extra: Record<string, unknown> = {}) => ({
  id, received_at: `2026-12-07T09:${id.padStart(2, "0")}:00Z`, from_address: "buyer@acme.example", from_name: "Buyer", subject: `Mail ${id}`,
  body_preview: "Hello", kind, sort_status: sort, rfq_id: null, linked_quote_id: null, linked_purchase_order_id: null, linked_invoice_id: null,
  has_attachments: false, ...extra,
});
const row = (r: Record<string, unknown>) => toInboxRow(r) as InboxRow;

describe("rows", () => {
  it("whitelists a stored row and labels it in plain English; a row with no id or date is dropped", () => {
    expect(row(raw("1", "supplier_invoice", "to_sort"))).toMatchObject({ id: "1", kind: "supplier_invoice", label: "Supplier invoice", sortStatus: "to_sort" });
    expect(row(raw("2", "bounce", "sorted"))).toMatchObject({ label: "Not delivered" });
    expect(row(raw("3", null, null))).toMatchObject({ kind: null, label: "Not labelled", sortStatus: null });
    expect(row(raw("4", "made-up", "weird"))).toMatchObject({ kind: null, sortStatus: null });
    expect(toInboxRow({ id: "x" })).toBeNull();
    expect(row({ ...raw("5", "rfq", "sorted"), subject: "" }).subject).toBe("(no subject)");
  });

  it("reads exactly the columns it shows (no body text in the list)", () => {
    expect(INBOX_COLUMNS).not.toContain("body_text");
    expect(INBOX_COLUMNS).toContain("kind");
    expect(INBOX_COLUMNS).toContain("sort_status");
  });
});

describe("filters: no e-mail is hidden", () => {
  const rows = [
    row(raw("1", "rfq", "sorted")), row(raw("2", "bounce", "ignored")), row(raw("3", "auto_reply", "ignored")), row(raw("4", "system", "ignored")),
    row(raw("5", "unsure", "to_sort")), row(raw("6", "remittance", "to_sort")), row(raw("7", null, null)),
  ];
  it("All lists every e-mail, machine mail included; each label has its own chip with a count", () => {
    expect(filterInbox(rows, "all")).toHaveLength(7);
    // the chips carry the database's counts (review #775 M1); a label counted at 0 has no chip, one whose count failed still has one
    const zero = Object.fromEntries(INBOX_KINDS.map((k) => [k, 0]));
    const opts = inboxFilterOptions({ ...zero, business: 4, to_sort: 2, all: 7, ignored: 3, rfq: 1, remittance: 1, bounce: 1, auto_reply: 1, system: 1, unsure: 1 });
    expect(opts.map((o) => o.label)).toEqual(["Business inbox", "All emails", "To sort", "Request for quote", "Remittance", "Not delivered", "Automatic reply", "System e-mail", "Unsure", "Ignored"]);
    expect(opts.find((o) => o.value === "all")?.count).toBe(7);
    expect(opts.find((o) => o.value === "ignored")?.count).toBe(3);
    const unknown = inboxFilterOptions({});
    expect(unknown).toHaveLength(INBOX_KINDS.length + 4);
    expect(unknown.every((o) => o.count === null)).toBe(true);
    expect(filterInbox(rows, "bounce").map((r) => r.id)).toEqual(["2"]);
  });
  it("To sort is the e-mails waiting for a person; every kind's chip is reachable", () => {
    expect(filterInbox(rows, "to_sort").map((r) => r.id)).toEqual(["5", "6"]);
    for (const kind of INBOX_KINDS) expect(filterInbox([row(raw("9", kind, "to_sort"))], kind)).toHaveLength(1);
  });
});

describe("one-click actions", () => {
  const labels = (r: InboxRow) => inboxActions(r).map((a) => a.label);
  it("to sort: Make RFQ and Ignore; ignored: Make RFQ and Back to sort; machine mail can still be made an RFQ by a person", () => {
    expect(labels(row(raw("1", "unsure", "to_sort")))).toEqual(["Make RFQ", "Ignore"]);
    expect(labels(row(raw("2", "bounce", "ignored")))).toEqual(["Make RFQ", "Back to sort"]);
    expect(labels(row(raw("3", "auto_reply", "ignored")))).toEqual(["Make RFQ", "Back to sort"]);
  });
  it("a linked e-mail opens its record; one with an RFQ offers no second RFQ", () => {
    expect(inboxActions(row(raw("1", "reply", "sorted", { linked_quote_id: "q1" })))).toEqual([
      { type: "open", label: "Open quote", href: "/quotes?quote=q1" }, { type: "sort", label: "Make RFQ", action: "make_rfq" },
      { type: "sort", label: "Ignore", action: "ignore" }, { type: "sort", label: "Back to sort", action: "to_sort" },
    ]);
    expect(labels(row(raw("2", "rfq", "sorted", { rfq_id: "r1" })))).toEqual(["Open RFQ", "Ignore", "Back to sort"]);
    // review #775 N1: Open RFQ opens the RFQ itself (the RFQ page reads ?rfq=), not the stored e-mail
    expect(inboxActions(row(raw("2", "rfq", "sorted", { rfq_id: "r1" })))[0]).toEqual({ type: "open", label: "Open RFQ", href: "/rfq?rfq=r1" });
    const rfqPage = read("app/(dashboard)/rfq/page.tsx");
    expect(rfqPage).toContain('linkedRecordId(window.location.search, "rfq")');
    expect(rfqPage).toContain("if (found) setViewing(found);");
    expect(labels(row(raw("3", "remittance", "sorted", { linked_invoice_id: "i1" })))[0]).toBe("Open invoice");
    expect(labels(row(raw("4", "customer_po", "sorted", { linked_purchase_order_id: "p1" })))[0]).toBe("Open purchase order");
  });
  it("an e-mail stored before p184 can only be opened; and no action anywhere sends, prices or pays", () => {
    expect(labels(row(raw("1", null, null)))).toEqual([]);
    for (const kind of INBOX_KINDS) for (const s of ["to_sort", "sorted", "ignored"]) {
      for (const a of inboxActions(row(raw("1", kind, s, { rfq_id: "r", linked_quote_id: "q", linked_invoice_id: "i" })))) {
        expect(["open", "sort", "clear_not_delivered"]).toContain(a.type);
        expect(a.label).not.toMatch(/send|price|pay|record payment|accept/i);
      }
    }
  });
});

describe("reading and sorting", () => {
  const reader = (result: { data?: unknown; error?: unknown }) => {
    const calls: unknown[] = [];
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "order", "eq", "or"]) chain[m] = (...a: unknown[]) => { calls.push([m, ...a]); return chain; };
    chain.limit = async (n: number) => { calls.push(["limit", n]); return { data: result.data ?? null, error: result.error ?? null }; };
    return { db: { from: (t: string) => { calls.push(["from", t]); return chain; } } as unknown as SupabaseClient, calls };
  };
  it("reads one view of the company's stored e-mails (RLS decides) and says when there are older ones", async () => {
    const { db, calls } = reader({ data: [raw("3", "unsure", "to_sort"), raw("2", "bounce", "ignored"), raw("1", "rfq", "sorted")] });
    expect(await loadInbox(db, "all", { limit: 2 })).toMatchObject({ ok: true, more: true, cursor: { id: "2", receivedAt: "2026-12-07T09:02:00Z" } });
    expect(calls).toContainEqual(["from", "inbound_emails"]);
    expect(calls).toContainEqual(["limit", 3]);
    expect(calls.some((c) => (c as unknown[])[0] === "eq")).toBe(false);
  });
  it("review #775 M1: To sort is its own server query with a high cap, so an old unsorted PO never drops off behind newer mail", async () => {
    // 600 newer sorted e-mails and one old unsorted PO: To sort asks the database for to_sort rows only
    const { db, calls } = reader({ data: [raw("9", "customer_po", "to_sort")] });
    const r = await loadInbox(db, "to_sort");
    expect(r).toMatchObject({ ok: true, more: false });
    expect(r.ok && r.rows.map((x) => x.id)).toEqual(["9"]);
    expect(calls).toContainEqual(["eq", "sort_status", "to_sort"]);
    expect(calls).toContainEqual(["limit", DB_PAGE]);
    expect(TO_SORT_CAP).toBeGreaterThanOrEqual(2000);
    // the other views are filtered in the database too, a page at a time
    const ig = reader({ data: [] }); await loadInbox(ig.db, "ignored");
    expect(ig.calls).toContainEqual(["eq", "sort_status", "ignored"]);
    expect(ig.calls).toContainEqual(["limit", INBOX_PAGE + 1]);
    const k = reader({ data: [] }); await loadInbox(k.db, "remittance");
    expect(k.calls).toContainEqual(["eq", "kind", "remittance"]);
    // Show older: the page after the last row, newest first with ties by id; a cursor that could break the filter is refused
    const o = reader({ data: [] }); await loadInbox(o.db, "all", { before: { receivedAt: "2026-12-07T09:02:00.5+00:00", id: "ab-12" } });
    expect(o.calls).toContainEqual(["or", 'received_at.lt."2026-12-07T09:02:00.5+00:00",and(received_at.eq."2026-12-07T09:02:00.5+00:00",id.gt.ab-12)']);
    expect(olderThan({ receivedAt: 'x",id.gt.0', id: "a" })).toBeNull();
    expect(olderThan({ receivedAt: "2026-12-07", id: "a,b" })).toBeNull();
    expect(await loadInbox(o.db, "all", { before: { receivedAt: "x", id: "a)" } })).toEqual({ ok: false, reason: "failed" });
  });
  // A fake PostgREST: newest first, ties by id, the "after this row" cursor, and max_rows 1000 (supabase/config.toml) cutting every
  // response short WITHOUT an error, as the real server does.
  const cappedServer = (waiting: number) => {
    const all = Array.from({ length: waiting }, (_, i) => {
      const t = new Date(Date.UTC(2026, 11, 7, 9) - i * 60_000).toISOString();
      return { ...raw(String(i + 1), "customer_po", "to_sort"), id: `00000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}`, received_at: t };
    });
    const asked: number[] = [];
    const db = { from: () => {
      let after: { at: string; id: string } | null = null;
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "eq"]) q[m] = () => q;
      q.or = (f: string) => { const m = /^received_at\.lt\."([^"]+)",and\(received_at\.eq\."[^"]+",id\.gt\.([^)]+)\)$/.exec(f); after = m ? { at: m[1], id: m[2] } : null; return q; };
      q.limit = async (n: number) => {
        asked.push(n);
        const rows = all.filter((r) => !after || r.received_at < after.at || (r.received_at === after.at && r.id > after.id));
        return { data: rows.slice(0, Math.min(n, 1000)), error: null };
      };
      return q;
    } } as unknown as SupabaseClient;
    return { db, asked };
  };
  it("review #775 RM1: the server's 1,000-row cap never hides waiting mail; every request asks for at most DB_PAGE rows", async () => {
    // 1,500 waiting: all 1,500 shown, none dropped, nothing older
    const a = cappedServer(1500);
    const r = await loadInbox(a.db, "to_sort");
    expect(r.ok && r.rows.length).toBe(1500);
    expect(r).toMatchObject({ ok: true, more: false });
    expect(r.ok && new Set(r.rows.map((x) => x.id)).size).toBe(1500);
    expect(a.asked.every((n) => n <= DB_PAGE && n < 1000)).toBe(true);
    // 2,500 waiting: the newest 2,000 shown, "more" says there are older ones (the page shows its over-cap notice and Show older)
    const b = cappedServer(2500);
    const first = await loadInbox(b.db, "to_sort");
    expect(first).toMatchObject({ ok: true, more: true });
    expect(first.ok && first.rows.length).toBe(TO_SORT_CAP);
    // Show older reads the remaining 500 by the cursor, with nothing repeated or skipped
    const older = await loadInbox(b.db, "to_sort", { before: first.ok ? first.cursor : null });
    expect(older).toMatchObject({ ok: true, more: false });
    const ids = [...(first.ok ? first.rows : []), ...(older.ok ? older.rows : [])].map((x) => x.id);
    expect(ids.length).toBe(2500);
    expect(new Set(ids).size).toBe(2500);
    expect(b.asked.every((n) => n <= DB_PAGE)).toBe(true);
  });
  it("review #775 N4: DB_PAGE stays below PostgREST's max_rows, so a short page really is the end of a view", () => {
    // loadInbox stops on a page shorter than it asked for; that is only right while no request asks for more than the server's cap.
    // The hosted projects use Supabase's default max_rows (1000), the same as the local stack's config.
    const config = readFileSync(path.join(process.cwd(), "supabase", "config.toml"), "utf8");
    const maxRows = Number(/^\s*max_rows\s*=\s*(\d+)\s*$/m.exec(config)?.[1]);
    expect(maxRows).toBeGreaterThan(0);
    expect(DB_PAGE).toBeLessThan(maxRows);
    expect(INBOX_PAGE + 1).toBeLessThanOrEqual(DB_PAGE);
  });
  it("review #775 M1: each chip's count is the database's own count, per view; a failed count is left out", async () => {
    const seen: unknown[] = [];
    const db = { from: () => ({ select: (_c: string, o: unknown) => {
      seen.push(o);
      const filters: string[] = [];
      const q: Record<string, unknown> = {
        eq: (c: string, v: string) => { filters.push(`${c}=${v}`); return q; },
        then: (ok: (r: unknown) => unknown) => ok(filters.includes("kind=bounce") ? { count: null, error: { code: "XX000" } } : { count: filters.length ? 2 : 9, error: null }),
      };
      return q;
    } }) } as unknown as SupabaseClient;
    const counts = await countInbox(db);
    expect(seen.every((o) => JSON.stringify(o) === JSON.stringify({ count: "exact", head: true }))).toBe(true);
    expect(counts).toMatchObject({ all: 9, to_sort: 2, ignored: 2, remittance: 2 });
    expect("bounce" in counts).toBe(false);
  });
  it("a missing column (p184 not applied) is 'needs update'; anything else is 'failed'; never throws", async () => {
    expect(await loadInbox(reader({ error: { code: "42703", message: "column inbound_emails.kind does not exist" } }).db)).toEqual({ ok: false, reason: "needs_update" });
    expect(await loadInbox(reader({ error: { code: "XX000", message: "secret detail" } }).db)).toEqual({ ok: false, reason: "failed" });
    expect(await loadInbox({ from: () => { throw new Error("down"); } } as unknown as SupabaseClient)).toEqual({ ok: false, reason: "failed" });
  });

  const rpc = (result: { data?: unknown; error?: unknown }) => {
    const calls: Array<[string, unknown]> = [];
    return { db: { rpc: async (fn: string, args: unknown) => { calls.push([fn, args]); return { data: result.data ?? null, error: result.error ?? null }; } } as unknown as SupabaseClient, calls };
  };
  it("sorting calls only p184's sort_inbound_email with the e-mail and the action", async () => {
    const { db, calls } = rpc({ data: { sort_status: "sorted", rfq_id: "r9" } });
    expect(await sortInboxEmail(db, "e1", "make_rfq")).toEqual({ ok: true, sortStatus: "sorted", rfqId: "r9" });
    expect(calls).toEqual([["sort_inbound_email", { p_email: "e1", p_action: "make_rfq" }]]);
  });
  it("refusals get fixed plain wording; the database's own message is never shown", async () => {
    const msg = async (error: unknown) => {
      const r = await sortInboxEmail(rpc({ error }).db, "e1", "ignore");
      return r.ok ? null : r.message;
    };
    expect(await msg({ code: "42501", hint: "switch_off", message: "x" })).toBe("The inbox is switched off for your company.");
    expect(await msg({ code: "42501", hint: "support_refused", message: "x" })).toBe("Support access can't sort e-mails.");
    expect(await msg({ code: "42501", message: "not authorised" })).toMatch(/^You can't sort e-mails/);
    expect(await msg({ code: "PGRST202", message: "Could not find the function" })).toBe("This needs a database update that hasn't been applied yet.");
    expect(await msg({ code: "XX000", message: "secret detail" })).toBe("Couldn't sort the e-mail. Try again.");
  });
});

describe("the switch, the menu link and the page gate", () => {
  it("off by default; admin switches it; admin and office see the page", () => {
    expect(inboxFlowEnabled([])).toBe(false);
    expect(inboxFlowEnabled(["inbox-flow:on"])).toBe(true);
    expect(canSwitchInboxFlow("admin")).toBe(true);
    for (const r of ["office", "workshop", "viewer", null]) expect(canSwitchInboxFlow(r)).toBe(false);
    expect(canSeeInbox("admin") && canSeeInbox("office")).toBe(true);
    for (const r of ["workshop", "viewer", undefined]) expect(canSeeInbox(r)).toBe(false);
  });
  it("the switch adds or removes only its marker; every other setting is kept", () => {
    expect(nextHiddenNav(["sales-orders:on", "reports:on"], inboxFlowSwitchChange(true))).toEqual(["sales-orders:on", "reports:on", "inbox-flow:on"]);
    expect(nextHiddenNav(["inbox-flow:on", "reports:on"], inboxFlowSwitchChange(false))).toEqual(["reports:on"]);
  });
  it("the menu link is one item for admin and office, shown only while the switch is on", () => {
    const sidebar = read("components/sidebar.tsx");
    expect(sidebar.match(/href: "\/inbox"/g)).toHaveLength(1);
    expect(sidebar).toContain('{ href: "/inbox", label: "Inbox", roles: ["admin", "office"] }');
    expect(sidebar).toContain('item.href !== "/inbox" || (canSeeInbox(activeRole) && inboxFlowEnabled(orgSettings.hiddenNav))');
  });
  it("shortcuts to /inbox open only for admin and office", () => {
    expect(canOpenDestination("/inbox", { activeRole: "office", hiddenSections: [] })).toBe(true);
    expect(canOpenDestination("/inbox", { activeRole: "workshop", hiddenSections: [] })).toBe(false);
  });
  it("review #775 N3: /inbox follows the RFQ section, so a person with RFQs hidden can't open it (page, menu or shortcut)", () => {
    expect(sectionForPath("/inbox")).toBe("rfq");
    expect(sectionForPath("/inboxes")).toBeNull();
    expect(canOpenDestination("/inbox", { activeRole: "office", hiddenSections: ["rfq"] })).toBe(false);
    expect(canOpenDestination("/inbox", { activeRole: "office", hiddenSections: ["quotes"] })).toBe(true);
    expect(read("middleware.ts")).toContain("const section = sectionForPath(path);");
  });
  it("review #775 N2: a read that started before a newer read or a sort is dropped, so a sorted e-mail never comes back on screen", () => {
    const page = read("components/integrations/inbox-page.tsx");
    expect(page).toContain("const mine = ++seq.current;");
    expect(page.match(/if \(mine !== seq\.current\) return;/g)).toHaveLength(3); // the third: after the replies were read (23 Dec 2026)
    // the sort bumps the number after it succeeds (dropReadsInFlight), so an older read's answer is ignored; a dropped read is started
    // again once the sort ends (review #775, ChatGPT M1: tests/unit/inbox-page-race.test.ts renders it)
    const sort = page.slice(page.indexOf("async function sort("), page.indexOf("function dropReadsInFlight("));
    expect(sort.indexOf("dropReadsInFlight();")).toBeGreaterThan(sort.indexOf("if (!result.ok)"));
    expect(sort.indexOf("dropReadsInFlight();")).toBeLessThan(sort.indexOf("setRows("));
    expect(sort).toContain("restartDroppedRead();");
    const drop = page.slice(page.indexOf("function dropReadsInFlight("), page.indexOf("function restartDroppedRead("));
    expect(drop).toContain("seq.current++;");
  });
  it("the page is a thin wrapper; the component reads nothing while the switch is off; the Settings card is mounted and admin only", () => {
    expect(read("app/(dashboard)/inbox/page.tsx")).not.toMatch(/supabase|from\(|rpc\(/);
    const page = read("components/integrations/inbox-page.tsx");
    expect(page).toContain('<RoleGate allowed={["admin", "office"]}>');
    expect(page).toContain("if (!loaded || !on || !available) return;");
    expect(page).not.toMatch(/sendMail|\/api\/mail\/send|record_payment|\.insert\(|\.update\(|\.delete\(/);
    expect(read("app/(dashboard)/settings/page.tsx")).toContain("<InboxFlowCard />");
    expect(read("components/integrations/inbox-flow-card.tsx")).toContain("if (!canSwitchInboxFlow(activeRole)) return null;");
  });
});

describe("Clear: it was delivered (review #772 M5: the bounce flag's one-click undo)", () => {
  const bounce = (id: string, history: string | null) => row(raw(id, "bounce", "sorted", { answers_history_id: history }));
  const db = (history: unknown[], rpcResult: { data?: unknown; error?: unknown } = {}) => {
    const calls: unknown[] = [];
    const inbound = [raw("b1", "bounce", "sorted", { answers_history_id: "h1" }), raw("b2", "bounce", "sorted", { answers_history_id: "h2" }),
                     raw("b3", "bounce", "to_sort", { answers_history_id: "h3" }), raw("r1", "rfq", "sorted")];
    const client = {
      from: (t: string) => {
        calls.push(["from", t]);
        const chain: Record<string, unknown> = {};
        chain.select = (c: string) => { calls.push(["select", t, c]); return chain; };
        chain.order = () => chain;
        chain.limit = async () => ({ data: inbound, error: null });
        chain.in = async (col: string, ids: string[]) => { calls.push(["in", t, col, ids]); return { data: history, error: null }; };
        return chain;
      },
      rpc: async (fn: string, args: unknown) => { calls.push(["rpc", fn, args]); return { data: rpcResult.data ?? null, error: rpcResult.error ?? null }; },
    } as unknown as SupabaseClient;
    return { client, calls };
  };

  it("shows only on a bounce whose sent e-mail is still marked Not delivered by that bounce", async () => {
    expect(INBOX_COLUMNS).toContain("answers_history_id");
    const { client, calls } = db([
      { id: "h1", delivery_status: "not_delivered", bounce_email_id: "b1" }, // marked by b1: the button shows
      { id: "h2", delivery_status: null, bounce_email_id: null },          // cleared already: no button
      { id: "h3", delivery_status: "not_delivered", bounce_email_id: "b9" }, // marked by another bounce: not this row's to clear
    ]);
    const loaded = await loadInbox(client, "all");
    expect(loaded.ok).toBe(true);
    const rows = loaded.ok ? loaded.rows : [];
    const clear = (id: string) => inboxActions(rows.find((r) => r.id === id)!).filter((a) => a.type === "clear_not_delivered");
    expect(clear("b1")).toEqual([{ type: "clear_not_delivered", label: "Clear: it was delivered", historyId: "h1" }]);
    expect(clear("b2")).toEqual([]);
    expect(clear("b3")).toEqual([]);
    expect(clear("r1")).toEqual([]);
    expect(calls).toContainEqual(["in", "email_history", "id", ["h1", "h2", "h3"]]);
    // no bounce without a sent e-mail, and a failed read: no button, and the list still loads
    expect(inboxActions(bounce("b5", null)).some((a) => a.type === "clear_not_delivered")).toBe(false);
  });

  it("calls only p184's clear_not_delivered with the sent e-mail; refusals have fixed wording", async () => {
    const ok = db([], { data: { history_id: "h1", changed: true } });
    expect(await clearNotDelivered(ok.client, "h1")).toEqual({ ok: true, changed: true });
    expect(ok.calls).toEqual([["rpc", "clear_not_delivered", { p_history: "h1" }]]);
    expect(await clearNotDelivered(db([], { data: { changed: false } }).client, "h1")).toEqual({ ok: true, changed: false });
    const msg = async (error: unknown) => { const r = await clearNotDelivered(db([], { error }).client, "h1"); return r.ok ? null : r.message; };
    expect(await msg({ code: "42501", hint: "support_refused", message: "x" })).toBe("Support access can't change e-mails.");
    expect(await msg({ code: "42501", message: "x" })).toMatch(/^You can't change this/);
    expect(await msg({ code: "P0002", message: "x" })).toBe("That sent e-mail is no longer there.");
    expect(await msg({ code: "PGRST202", message: "Could not find the function" })).toBe("This needs a database update that hasn't been applied yet.");
    expect(await msg({ code: "XX000", message: "secret detail" })).toBe("Couldn't clear the mark. Try again.");
  });

  it("the page wires the button to clearNotDelivered", () => {
    const page = read("components/integrations/inbox-page.tsx");
    expect(page).toContain('a.type === "clear_not_delivered"');
    expect(page).toContain("clearNotDelivered(supabase, historyId)");
  });
});
