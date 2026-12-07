/**
 * The Inbox page (plan "email to invoice", Track A, A1): lib/integrations/microsoft/inbox-list.ts (rows, filters, one-click actions, the read
 * and the sort call), the switch helpers, the menu link and the Settings switch. Supabase is faked; nothing reaches the network.
 * Must not change: no e-mail is hidden (machine mail is listed under its label); the only write is p184's sort_inbound_email; no action sends,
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
  filterInbox, INBOX_COLUMNS, inboxActions, inboxFilterOptions, loadInbox, sortInboxEmail, toInboxRow, type InboxRow,
} from "@/lib/integrations/microsoft/inbox-list";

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
    const opts = inboxFilterOptions(rows);
    expect(opts.map((o) => o.label)).toEqual(["To sort", "All", "Request for quote", "Remittance", "Not delivered", "Automatic reply", "System e-mail", "Unsure", "Ignored"]);
    expect(opts.find((o) => o.value === "all")?.count).toBe(7);
    expect(opts.find((o) => o.value === "ignored")?.count).toBe(3);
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
    expect(labels(row(raw("3", "remittance", "sorted", { linked_invoice_id: "i1" })))[0]).toBe("Open invoice");
    expect(labels(row(raw("4", "customer_po", "sorted", { linked_purchase_order_id: "p1" })))[0]).toBe("Open purchase order");
  });
  it("an e-mail stored before p184 can only be opened; and no action anywhere sends, prices or pays", () => {
    expect(labels(row(raw("1", null, null)))).toEqual([]);
    for (const kind of INBOX_KINDS) for (const s of ["to_sort", "sorted", "ignored"]) {
      for (const a of inboxActions(row(raw("1", kind, s, { rfq_id: "r", linked_quote_id: "q", linked_invoice_id: "i" })))) {
        expect(["open", "sort"]).toContain(a.type);
        expect(a.label).not.toMatch(/send|price|pay|record payment|accept/i);
      }
    }
  });
});

describe("reading and sorting", () => {
  const reader = (result: { data?: unknown; error?: unknown }) => {
    const calls: unknown[] = [];
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "order"]) chain[m] = (...a: unknown[]) => { calls.push([m, ...a]); return chain; };
    chain.limit = async (n: number) => { calls.push(["limit", n]); return { data: result.data ?? null, error: result.error ?? null }; };
    return { db: { from: (t: string) => { calls.push(["from", t]); return chain; } } as unknown as SupabaseClient, calls };
  };
  it("reads the company's newest stored e-mails (RLS decides) and says when there are more", async () => {
    const { db, calls } = reader({ data: [raw("1", "rfq", "sorted"), raw("2", "bounce", "ignored"), raw("3", "unsure", "to_sort")] });
    expect(await loadInbox(db, 2)).toMatchObject({ ok: true, truncated: true });
    expect(calls).toContainEqual(["from", "inbound_emails"]);
    expect(calls).toContainEqual(["limit", 3]);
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
