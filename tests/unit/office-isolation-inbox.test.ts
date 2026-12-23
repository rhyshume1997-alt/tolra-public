// Office-user company isolation, inbound e-mail side. These helpers run in the person's OWN session (components/integrations/inbox-page.tsx,
// components/inbound-email-links.tsx): they carry no company filter of their own, so the separation is row level security (migration 031
// and p184/p200 functions), which tests/db covers against a real local Supabase and was NOT run here. What is proved here with fakes:
//  - given a session that sees only company A's rows (what RLS gives), nothing of B comes out of the loaders or counts;
//  - the code never uses a service-role client and never lets the caller name a company (the write helpers send only an e-mail id);
//  - the database's "not found / not allowed" answers for another company's e-mail become a safe fixed message with no data.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase", () => ({ get supabase() { return holder.client; } }));

import { loadLinkedEmails } from "@/components/inbound-email-links";
import { addInboxRule, applyInboxRules, hideInboxEmail, restoreInboxEmail } from "@/lib/integrations/microsoft/inbox-business";
import { clearNotDelivered, countInbox, loadInbox, sortInboxEmail } from "@/lib/integrations/microsoft/inbox-list";
import { FakeDb } from "../support/fake-db";

const A = "org-a", B = "org-b";
const mail = (id: string, org: string, extra: Record<string, unknown> = {}) => ({ id, organization_id: org, received_at: `2026-12-0${id.length}T09:00:00Z`, from_address: `x@${org}.test`, from_name: org, subject: `Subject of ${org}`, body_preview: "p", kind: "customer", sort_status: "to_sort", has_attachments: false, ...extra });
const all = [mail("a1", A), mail("a22", A), mail("b1", B), mail("b22", B)];
// A session as row level security shows it: only the signed-in company's rows.
const sessionOf = (org: string) => new FakeDb({ inbound_emails: all.filter((r) => r.organization_id === org), email_history: [] });

describe("inbox list (lib/integrations/microsoft/inbox-list.ts)", () => {
  it("a company A session loads and counts only A's e-mails", async () => {
    const load = await loadInbox(sessionOf(A) as never, "all", { p200: false });
    expect(load.ok).toBe(true);
    if (!load.ok) return;
    expect(load.rows.map((r) => r.id).sort()).toEqual(["a1", "a22"]);
    expect(JSON.stringify(load.rows)).not.toContain(B);
  });
  it("dependency, stated honestly: the loader adds no company filter itself, so it is exactly as isolated as the session it is given", async () => {
    const load = await loadInbox(new FakeDb({ inbound_emails: all, email_history: [] }) as never, "all", { p200: false });
    expect(load.ok && load.rows.length).toBe(4);
  });
  it("counts for a company A session never include B's rows", async () => {
    const counts = await countInbox(sessionOf(A) as never, { p200: false });
    for (const n of Object.values(counts)) expect(n === undefined || n <= 2).toBe(true);
  });
});

describe("linked e-mails (components/inbound-email-links.tsx loadLinkedEmails)", () => {
  const linkedRow = (id: string, org: string) => ({ id, organization_id: org, kind: "po", rfq_id: null, from_address: "x@y.test", from_name: "X", subject: `S ${org}`, received_at: "2026-12-01T09:00:00Z", body_text: "t", link_status: "linked", linked_quote_id: "q1", linked_purchase_order_id: null, linked_po_number: null, link_suggestions: [] });
  const builder = (rows: Array<Record<string, unknown>>) => {
    const q: Record<string, unknown> = {};
    const self = () => q;
    Object.assign(q, { select: self, eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; }, not: self, contains: () => { rows = []; return q; }, order: self, limit: async () => ({ data: rows, error: null }) });
    return q;
  };
  beforeEach(() => { holder.client = null; });
  it("with a company A session, the quote's linked e-mails are A's only", async () => {
    const aRows = [linkedRow("l1", A)];
    holder.client = { from: () => builder(aRows) };
    const out = await loadLinkedEmails({ quoteId: "q1" });
    expect(out?.map((e) => e.id)).toEqual(["l1"]);
    expect(JSON.stringify(out)).not.toContain(B);
  });
  it("a failed read shows nothing (null), never another company's rows", async () => {
    holder.client = { from: () => ({ select: () => ({ not: () => ({ order: () => ({ limit: async () => ({ data: null, error: { code: "42501", message: "denied" } }) }) }) }) }) };
    expect(await loadLinkedEmails()).toBeNull();
  });
});

describe("write helpers send an e-mail id and never a company; the database's refusal of another company's id is a safe message", () => {
  const rpcDb = (answer: { data?: unknown; error?: { code?: string; hint?: string } | null }) => { const rpc = vi.fn().mockResolvedValue({ data: answer.data ?? null, error: answer.error ?? null }); return { db: { rpc } as never, rpc }; };
  it("hide / restore / sort / clear pass only the id (and action), no company argument", async () => {
    const { db, rpc } = rpcDb({ data: {} });
    await hideInboxEmail(db, "e-b"); await restoreInboxEmail(db, "e-b"); await sortInboxEmail(db, "e-b", "ignore"); await clearNotDelivered(db, "h-b");
    expect(rpc.mock.calls.map((c) => [c[0], Object.keys(c[1] as object)])).toEqual([
      ["hide_inbound_email", ["p_email"]], ["restore_inbound_email", ["p_email"]], ["sort_inbound_email", ["p_email", "p_action"]], ["clear_not_delivered", ["p_history"]],
    ]);
    for (const c of rpc.mock.calls) expect(JSON.stringify(c)).not.toMatch(/org|organization/i);
  });
  it("company B's e-mail id from company A (database says not found, P0002) -> fixed 'no longer there' message, no data", async () => {
    const { db } = rpcDb({ error: { code: "P0002" } });
    expect(await hideInboxEmail(db, "e-b")).toEqual({ ok: false, message: "That e-mail or rule is no longer there." });
    expect(await sortInboxEmail(db, "e-b", "make_rfq")).toEqual({ ok: false, message: "That e-mail is no longer there." });
    expect(await clearNotDelivered(db, "h-b")).toEqual({ ok: false, message: "That sent e-mail is no longer there." });
  });
  it("a refused role or company (42501) -> fixed 'you can't' message", async () => {
    const { db } = rpcDb({ error: { code: "42501" } });
    const out = await hideInboxEmail(db, "e-b");
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).toContain("can't");
  });
  it("rules: add and apply take no company either", async () => {
    const { db, rpc } = rpcDb({ data: {} });
    await addInboxRule(db, { matchType: "domain", matchValue: "spam.test", action: "hide", kind: null });
    await applyInboxRules(db);
    for (const c of rpc.mock.calls) expect(Object.keys((c[1] ?? {}) as object).join()).not.toMatch(/org/i);
  });
});

describe("no service-role client in the inbox code paths", () => {
  it.each(["lib/integrations/microsoft/inbox-list.ts", "lib/integrations/microsoft/inbox-business.ts", "components/inbound-email-links.tsx"])("%s", (file) => {
    const source = readFileSync(file, "utf8");
    expect(source).not.toMatch(/service_role|SERVICE_ROLE|createAdminClient|supabase-admin|adminClient/);
  });
});
