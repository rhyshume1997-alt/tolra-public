// @vitest-environment jsdom
/**
 * Business Inbox page (module 6; p200), rendered with the real page and dialog; only the database calls are fakes. Proves: the first screen (view
 * switch, one search box, Filters, Rules), Hide / Restore / relabel when p200 is there, the plain "needs the database update (p200)" note and no new
 * controls when it is not, the filters reaching the read, and the Rules dialog listing every rule with what it hid and what deleting does.
 */
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ loadInbox: vi.fn(), countInbox: vi.fn(), sortInboxEmail: vi.fn(), clearNotDelivered: vi.fn() }));
const biz = vi.hoisted(() => ({ hideInboxEmail: vi.fn(), restoreInboxEmail: vi.fn(), reclassifyInboxEmail: vi.fn(), loadInboxRules: vi.fn(), deleteInboxRule: vi.fn(), addInboxRule: vi.fn(), applyInboxRules: vi.fn(), loadCustomerChoices: vi.fn() }));
vi.mock("@/lib/integrations/microsoft/inbox-list", async (original) => ({ ...(await original<typeof import("@/lib/integrations/microsoft/inbox-list")>()), ...db }));
vi.mock("@/lib/integrations/microsoft/inbox-business", async (original) => ({ ...(await original<typeof import("@/lib/integrations/microsoft/inbox-business")>()), ...biz }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/demo", () => ({ DEMO_MODE: false }));
vi.mock("@/lib/org-settings", () => ({ useOrgSettings: () => ({ hiddenNav: ["inbox-flow:on"], loaded: true }) }));
vi.mock("@/components/role-gate", () => ({ RoleGate: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/inbound-email-links", () => ({ EmailViewer: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { InboxPage } from "@/components/integrations/inbox-page";
import type { InboxRow } from "@/lib/integrations/microsoft/inbox-list";

const row = (id: string, patch: Partial<InboxRow> = {}): InboxRow => ({
  id, receivedAt: "2026-12-07T09:00:00Z", from: "buyer@acme.example", fromName: "Buyer", subject: `Mail ${id}`, preview: "", kind: "reply", label: "Reply",
  sortStatus: "sorted", rfqId: null, quoteId: null, purchaseOrderId: null, invoiceId: null, hasAttachments: false, answersHistoryId: null, notDeliveredMark: false,
  hiddenState: null, hiddenReason: null, kindAuto: null, matchedCustomerId: null, ...patch,
});
const loaded = (rows: InboxRow[], p200: boolean) => ({ ok: true as const, rows, more: false, cursor: null, p200 });

let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? "";
const all = (sel: string) => Array.from(document.body.querySelectorAll<HTMLElement>(sel));
const button = (label: string) => all("button").find((b) => b.textContent?.trim() === label)!;
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  for (const f of [...Object.values(db), ...Object.values(biz)]) f.mockReset();
  db.countInbox.mockResolvedValue({ business: 2, all: 3 });
  biz.loadCustomerChoices.mockResolvedValue([{ id: "123e4567-e89b-12d3-a456-426614174000", name: "Acme Ltd" }]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("the first screen", () => {
  it("is the Business inbox with a view switch, one search box, a Filters button and a Rules button; the other filters wait behind Filters", async () => {
    db.loadInbox.mockResolvedValue(loaded([row("1")], true));
    await act(async () => root.render(createElement(InboxPage)));
    expect(db.loadInbox.mock.calls[0][1]).toBe("business");
    expect(all('[role="tab"]').map((t) => t.textContent)).toEqual(["Business inbox (2)", "Replied", "All emails (3)", "Sent"]);
    expect(all('[role="tab"]')[0].getAttribute("aria-selected")).toBe("true");
    expect(all('input[type="search"]')).toHaveLength(1);
    expect(button("Rules")).toBeTruthy();
    expect(button("Filters")).toBeTruthy();
    expect(all('[data-testid="inbox-filters"]')).toHaveLength(0);
    await click(button("Filters"));
    expect(all('[data-testid="inbox-filters"]')).toHaveLength(1);
    for (const label of ["To sort", "Ignored", "Their reply"]) expect(button(label) ?? null).not.toBeNull();
    expect(text()).toContain("Supplier mail only");
  });
  it("filters and the search box reach the read once typing pauses", async () => {
    db.loadInbox.mockResolvedValue(loaded([row("1")], true));
    await act(async () => root.render(createElement(InboxPage)));
    const search = all('input[type="search"]')[0] as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "bracket, (x)");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(db.loadInbox).toHaveBeenCalledTimes(1); // not yet: typing
    await wait(450);
    expect(db.loadInbox).toHaveBeenCalledTimes(2);
    expect(db.loadInbox.mock.calls[1][2].filters.search).toBe("bracket, (x)");
  });
});

describe("with p200", () => {
  it("Hide takes a mail out of the Business inbox (Tolra only); All emails shows it with Restore, and Restore brings it back", async () => {
    db.loadInbox.mockImplementation(async (_d: unknown, view: string) => loaded(view === "all" ? [row("1", { hiddenState: "hidden", hiddenReason: "manual" }), row("2")] : [row("1"), row("2")], true));
    biz.hideInboxEmail.mockResolvedValue({ ok: true, data: {} });
    biz.restoreInboxEmail.mockResolvedValue({ ok: true, data: {} });
    await act(async () => root.render(createElement(InboxPage)));
    expect(text()).toContain("Mail 1");
    await click(all("button").filter((b) => b.textContent?.trim() === "Hide")[0]);
    expect(biz.hideInboxEmail).toHaveBeenCalledWith({}, "1");
    expect(text()).not.toContain("Mail 1");
    expect(text()).toContain("Mail 2");
    await click(all('[role="tab"]').find((t) => t.textContent?.startsWith("All emails"))!);
    expect(text()).toContain("Hidden");
    await click(button("Restore"));
    expect(biz.restoreInboxEmail).toHaveBeenCalledWith({}, "1");
    expect(db.sortInboxEmail).not.toHaveBeenCalled();
  });
  it("a label can be changed from the fixed list, and the classifier's own label is shown", async () => {
    db.loadInbox.mockResolvedValue(loaded([row("1", { kind: "system", label: "System e-mail", hiddenState: "shown" })], true));
    biz.reclassifyInboxEmail.mockResolvedValue({ ok: true, data: {} });
    await act(async () => root.render(createElement(InboxPage)));
    const sel = all("select")[0] as HTMLSelectElement;
    expect(sel.options.length).toBe(17);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, "complaint");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(biz.reclassifyInboxEmail).toHaveBeenCalledWith({}, "1", "complaint");
    expect(text()).toContain("Was: System e-mail");
  });
});

describe("without p200 (the app degrades safely)", () => {
  it("the list still reads and sorts; the new controls are replaced by one plain note; Rules says it needs the update", async () => {
    db.loadInbox.mockResolvedValue(loaded([row("1")], false));
    biz.loadInboxRules.mockResolvedValue({ ok: false, reason: "needs_update" });
    await act(async () => root.render(createElement(InboxPage)));
    expect(text()).toContain("Mail 1");
    expect(text()).toContain("need the database update (p200)");
    expect(all("button").some((b) => ["Hide", "Restore"].includes(b.textContent?.trim() ?? ""))).toBe(false);
    expect(all("select")).toHaveLength(0);
    expect(button("Make RFQ")).toBeTruthy();
    await click(button("Rules"));
    expect(document.body.textContent).toContain("needs the database update (p200)");
    expect(all("form[aria-label='Add a rule']")).toHaveLength(0);
  });
});

describe("the Rules dialog", () => {
  const rules = [
    { id: "r1", matchType: "domain", matchValue: "vendor.example", action: "hide", kind: null, createdAt: "" },
    { id: "r2", matchType: "subject_contains", matchValue: "weekly digest", action: "hide", kind: null, createdAt: "" },
    { id: "r3", matchType: "sender", matchValue: "a@b.example", action: "set_kind", kind: "supplier_invoice", createdAt: "" },
  ];
  const effects = new Map([["r1", { hidden: 12, reclassified: 0 }], ["r2", { hidden: 0, reclassified: 0 }], ["r3", { hidden: 0, reclassified: 3 }]]);
  it("lists every rule with what it hid, says what deleting does, and deletes only on the person's click", async () => {
    db.loadInbox.mockResolvedValue(loaded([row("1")], true));
    biz.loadInboxRules.mockResolvedValue({ ok: true, rules, effects });
    biz.deleteInboxRule.mockResolvedValue({ ok: true, data: {} });
    await act(async () => root.render(createElement(InboxPage)));
    await click(button("Rules"));
    const items = all('ul[aria-label="Rules"] li');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain("Hide mail from @vendor.example");
    expect(items[0].textContent).toContain("Hid 12 e-mails");
    expect(items[1].textContent).toContain("Hasn't hidden anything");
    expect(items[2].textContent).toContain("Label mail from a@b.example as Supplier invoice");
    expect(items[2].textContent).toContain("Relabelled 3 e-mails");
    expect(document.body.textContent).toContain("Deleting a rule deletes only the rule. Mail it already hid or relabelled stays as it is");
    expect(document.body.textContent).toContain("never hides unsure or unlabelled mail, delivery failures, supplier mail, mail from a known customer");
    expect(biz.deleteInboxRule).not.toHaveBeenCalled();
    await click(all("button").find((b) => b.getAttribute("aria-label")?.startsWith("Delete rule: Hide mail from @vendor.example"))!);
    expect(biz.deleteInboxRule).toHaveBeenCalledWith({}, "r1");
  });
  it("Apply to existing asks first, then runs once", async () => {
    db.loadInbox.mockResolvedValue(loaded([row("1")], true));
    biz.loadInboxRules.mockResolvedValue({ ok: true, rules, effects });
    biz.applyInboxRules.mockResolvedValue({ ok: true, hidden: 2, relabelled: 0 });
    await act(async () => root.render(createElement(InboxPage)));
    await click(button("Rules"));
    await click(button("Apply to existing…"));
    expect(biz.applyInboxRules).not.toHaveBeenCalled();
    await click(button("Yes, apply to all stored e-mails"));
    expect(biz.applyInboxRules).toHaveBeenCalledTimes(1);
  });
});
