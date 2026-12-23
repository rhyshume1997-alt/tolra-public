// @vitest-environment jsdom
/**
 * Review #775 (ChatGPT M1; the default view is now Business inbox, 8 Dec 2026): a sort and a read on their way at the same time. Make RFQ (or any sort) used to drop a read that started
 * before it, so a filter tab clicked during the sort left the Inbox on the skeleton with Refresh disabled. Now the filter tabs wait while
 * a sort runs, and a read the sort dropped is started again when the sort ends. Rendered with the real page; only the database calls are
 * fakes (deferred promises decide the order).
 */
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ loadInbox: vi.fn(), countInbox: vi.fn(), sortInboxEmail: vi.fn(), clearNotDelivered: vi.fn() }));
vi.mock("@/lib/integrations/microsoft/inbox-list", async (original) => ({ ...(await original<typeof import("@/lib/integrations/microsoft/inbox-list")>()), ...db }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/demo", () => ({ DEMO_MODE: false }));
vi.mock("@/lib/org-settings", () => ({ useOrgSettings: () => ({ hiddenNav: ["inbox-flow:on"], loaded: true }) }));
vi.mock("@/components/role-gate", () => ({ RoleGate: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/inbound-email-links", () => ({ EmailViewer: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { InboxPage } from "@/components/integrations/inbox-page";
import type { InboxFilter, InboxRow } from "@/lib/integrations/microsoft/inbox-list";
import { INBOX_NEW_EVENT } from "@/lib/inbox-auto-check";

const row = (id: string, sortStatus: InboxRow["sortStatus"], subject: string): InboxRow => ({
  id, receivedAt: "2026-12-07T09:00:00Z", from: "buyer@acme.example", fromName: "Buyer", subject, preview: "", kind: "unsure", label: "Unsure",
  sortStatus, rfqId: null, quoteId: null, purchaseOrderId: null, invoiceId: null, hasAttachments: false, answersHistoryId: null, notDeliveredMark: false,
  hiddenState: null, hiddenReason: null, kindAuto: null, matchedCustomerId: null,
});
const loaded = (rows: InboxRow[]) => ({ ok: true as const, rows, more: false, cursor: null });
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? "";
const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>("button"));
const button = (label: string) => buttons().find((b) => b.textContent?.trim() === label)!;
const tab = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) => b.textContent?.trim() === label)!;
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  for (const f of Object.values(db)) f.mockReset();
  db.countInbox.mockResolvedValue({});
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("review #775 (ChatGPT M1): a sort never leaves the Inbox on the skeleton", () => {
  it("start a sort, try another tab, finish the sort: the tabs waited, and the other tab's rows then show", async () => {
    db.loadInbox.mockImplementation(async (_db: unknown, view: InboxFilter) =>
      loaded(view === "all" ? [row("e1", "sorted", "Mail one"), row("e2", "sorted", "Mail two")] : [row("e1", "to_sort", "Mail one")]));
    await act(async () => root.render(createElement(InboxPage)));
    expect(text()).toContain("Mail one");

    const sorting = deferred<unknown>();
    db.sortInboxEmail.mockReturnValue(sorting.promise);
    await click(button("Make RFQ"));
    expect(tab("All emails").disabled).toBe(true); // the tabs wait while the sort runs
    await click(tab("All emails"));
    expect(tab("Business inbox").getAttribute("aria-selected")).toBe("true");

    await act(async () => { sorting.resolve({ ok: true, sortStatus: "sorted", rfqId: "r1" }); });
    expect(tab("All emails").disabled).toBe(false);
    expect(button("Refresh").disabled).toBe(false);
    await click(tab("All emails"));
    expect(tab("All emails").getAttribute("aria-selected")).toBe("true");
    expect(text()).toContain("Mail one");
    expect(text()).toContain("Mail two");
    expect(button("Refresh").disabled).toBe(false);
  });

  it("a read on its way when a sort finishes is dropped and started again, so the view is fresh and never stuck", async () => {
    db.loadInbox.mockResolvedValueOnce(loaded([row("e1", "to_sort", "Mail one")]));
    await act(async () => root.render(createElement(InboxPage)));
    expect(text()).toContain("Mail one");

    // The inbox check stored new mail: a read starts and is still on its way when the sort ends.
    const stale = deferred<unknown>();
    db.loadInbox.mockReturnValueOnce(stale.promise);
    await act(async () => { window.dispatchEvent(new Event(INBOX_NEW_EVENT)); });
    const sorting = deferred<unknown>();
    db.sortInboxEmail.mockReturnValue(sorting.promise);
    await click(button("Make RFQ"));
    db.loadInbox.mockResolvedValueOnce(loaded([row("e3", "to_sort", "Mail three")]));
    await act(async () => { sorting.resolve({ ok: true, sortStatus: "sorted", rfqId: "r1" }); });
    expect(db.loadInbox).toHaveBeenCalledTimes(3); // started again for the same view
    expect(db.loadInbox.mock.calls[2][1]).toBe("business");
    // the old read answers last: dropped, so the sorted e-mail never comes back
    await act(async () => { stale.resolve(loaded([row("e1", "to_sort", "Mail one")])); });
    expect(text()).toContain("Mail three");
    expect(text()).not.toContain("Mail one");
    expect(button("Refresh").disabled).toBe(false);
  });

  it("review #775 (Neon): a sort's own count, answered after a newer read, never overwrites that read's fresher counts", async () => {
    db.loadInbox.mockResolvedValue(loaded([row("e1", "to_sort", "Mail one")]));
    db.countInbox.mockResolvedValue({ business: 1, all: 1 });
    await act(async () => root.render(createElement(InboxPage)));
    expect(text()).toContain("Business inbox (1)");

    db.sortInboxEmail.mockResolvedValue({ ok: true, sortStatus: "sorted", rfqId: "r1" });
    const sortCount = deferred<Record<string, number>>();
    db.countInbox.mockReturnValueOnce(sortCount.promise);
    await click(button("Make RFQ"));
    // while the sort's count is on its way, new mail arrives and its read counts 7 to sort
    db.loadInbox.mockResolvedValue(loaded([row("e1", "sorted", "Mail one"), row("e9", "to_sort", "New mail")]));
    db.countInbox.mockResolvedValue({ business: 7, all: 8 });
    await act(async () => { window.dispatchEvent(new Event(INBOX_NEW_EVENT)); });
    expect(text()).toContain("Business inbox (7)");
    // the sort's count answers last, with the older picture
    await act(async () => { sortCount.resolve({ business: 0, all: 1 }); });
    expect(text()).toContain("Business inbox (7)");
    expect(text()).not.toContain("Business inbox (0)");
  });

  it("with no read on its way, a sort reads nothing again", async () => {
    db.loadInbox.mockResolvedValue(loaded([row("e1", "to_sort", "Mail one")]));
    await act(async () => root.render(createElement(InboxPage)));
    db.sortInboxEmail.mockResolvedValue({ ok: true, sortStatus: "ignored", rfqId: null });
    await click(button("Ignore"));
    expect(db.loadInbox).toHaveBeenCalledTimes(1);
  });
});
