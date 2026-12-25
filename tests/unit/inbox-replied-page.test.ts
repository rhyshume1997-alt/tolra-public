// @vitest-environment jsdom
/**
 * The Inbox page's Replied view and traffic light (request by Rhys, 23 Dec 2026), rendered with the real page; the database calls and
 * GET /api/mail/replied are fakes. Proves what a person sees: an answered e-mail is green, out of the Business inbox and in Replied; a waiting one
 * is red; and when replies can't be checked the page says so and claims nothing.
 */
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ loadInbox: vi.fn(), countInbox: vi.fn() }));
vi.mock("@/lib/integrations/microsoft/inbox-list", async (original) => ({ ...(await original<typeof import("@/lib/integrations/microsoft/inbox-list")>()), ...db }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/demo", () => ({ DEMO_MODE: false }));
vi.mock("@/lib/org-settings", () => ({ useOrgSettings: () => ({ hiddenNav: ["inbox-flow:on"], loaded: true }) }));
vi.mock("@/components/role-gate", () => ({ RoleGate: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/inbound-email-links", () => ({ EmailViewer: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { InboxPage } from "@/components/integrations/inbox-page";
import { INBOX_NEW_EVENT } from "@/lib/inbox-auto-check";
import type { InboxRow } from "@/lib/integrations/microsoft/inbox-list";

const row = (id: string, patch: Partial<InboxRow> = {}): InboxRow => ({
  id, receivedAt: "2026-12-23T09:00:00Z", from: "buyer@acme.example", fromName: "Buyer", subject: `Mail ${id}`, preview: "", kind: "rfq", label: "Request for quote",
  sortStatus: "sorted", rfqId: "r", quoteId: null, purchaseOrderId: null, invoiceId: null, hasAttachments: false, answersHistoryId: null, notDeliveredMark: false,
  hiddenState: null, hiddenReason: null, kindAuto: null, matchedCustomerId: null, ...patch,
});
const rows = [row("1"), row("2"), row("3", { kind: "unsure", label: "Unsure" })];
let state: unknown;
const fetchFn = vi.fn();
/** How often the replies were read (the inbox check bar has a read of its own). */
const repliesRead = () => fetchFn.mock.calls.filter(([url]) => String(url) === "/api/mail/replied").length;
let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? "";
const lights = () => Array.from(host.querySelectorAll('[data-testid="inbox-light"]')).map((l) => l.textContent);
const tab = (label: string) => Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]')).find((b) => b.textContent?.startsWith(label))!;
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const render = () => act(async () => root.render(createElement(InboxPage)));

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  state = { replied: { "1": { at: "2026-12-23T10:00:00Z", via: "outlook" } }, checkedFrom: "2026-12-01T00:00:00Z" };
  fetchFn.mockReset().mockImplementation(async () => new Response(JSON.stringify(state), { status: state ? 200 : 500 }));
  vi.stubGlobal("fetch", fetchFn);
  db.loadInbox.mockReset().mockImplementation(async () => ({ ok: true, rows, more: false, cursor: null, p200: true }));
  db.countInbox.mockReset().mockResolvedValue({ business: 2, replied: 1, all: 3 });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Replied and the traffic light", () => {
  it("the Business inbox shows who is waiting; the answered e-mail is in Replied, green, with when and from where", async () => {
    await render();
    expect(tab("Replied").textContent).toBe("Replied (1)");
    expect(text()).not.toContain("Mail 1");
    expect(lights()).toEqual(["Needs a reply", "Have a look"]);
    await click(tab("Replied"));
    expect(db.loadInbox.mock.calls.at(-1)![1]).toBe("replied");
    expect(db.loadInbox.mock.calls.at(-1)![2].replied.get("1")).toBe("2026-12-23T10:00:00Z");
    expect(lights()).toEqual(["Replied"]);
    expect(text()).toContain("Mail 1");
    expect(text()).toContain("from Outlook");
    await click(tab("All emails"));
    expect(lights()).toEqual(["Replied", "Needs a reply", "Have a look"]);
    expect(repliesRead()).toBe(1); // changing view doesn't read Outlook again
    expect(host.querySelectorAll('[role="note"]')).toHaveLength(0);
  });
  it("new mail and Refresh check the replies again", async () => {
    await render();
    await act(async () => { window.dispatchEvent(new Event(INBOX_NEW_EVENT)); });
    expect(repliesRead()).toBe(2);
    await click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Refresh")!);
    expect(repliesRead()).toBe(3);
  });
  it("replies can't be checked: every e-mail stays, nothing is called Needs a reply, and the page says so", async () => {
    state = null;
    await render();
    expect(text()).toContain("Mail 1");
    expect(lights()).toEqual(["Reply not checked", "Reply not checked", "Have a look"]);
    expect(text()).toContain("couldn’t check which e-mails have been replied to");
  });
  it("Outlook can't be read: replies from Tolra still count, and the page says some may not be marked", async () => {
    state = { replied: { "1": { at: "2026-12-23T10:00:00Z", via: "tolra" } }, checkedFrom: null };
    await render();
    expect(lights()).toEqual(["Reply not checked", "Have a look"]);
    expect(text()).toContain("some answered e-mails may not be marked");
  });
  it("a slow check never holds the list: it shows at once, says it is still checking and calls nothing waiting, then moves the answered e-mail out", async () => {
    vi.useFakeTimers();
    let finish!: (r: Response) => void;
    fetchFn.mockImplementation((url: unknown) => String(url) === "/api/mail/replied" ? new Promise<Response>((r) => { finish = r; }) : Promise.resolve(new Response("{}")));
    await render(); // no time has passed
    for (const waited of [0, 4_100]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(waited); });
      expect(text()).toContain("Mail 1");
      expect(text()).toContain("Still checking");
      expect(lights()).toEqual(["Reply not checked", "Reply not checked", "Have a look"]);
    }
    await act(async () => { finish(new Response(JSON.stringify(state), { status: 200 })); await vi.advanceTimersByTimeAsync(10); });
    expect(text()).not.toContain("Mail 1");
    expect(text()).not.toContain("Still checking");
    expect(lights()).toEqual(["Needs a reply", "Have a look"]);
  });
  it("Show older pressed while new e-mail is being read: the new e-mail still appears", async () => {
    vi.useFakeTimers();
    db.loadInbox.mockImplementation(async () => ({ ok: true, rows, more: true, cursor: { receivedAt: "2026-12-23T09:00:00Z", id: "3" }, p200: true }));
    await render();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const before = await db.loadInbox();
    db.loadInbox.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 2_000)); return before; }); // a slow read, begun before the new e-mail was stored
    await act(async () => { window.dispatchEvent(new Event(INBOX_NEW_EVENT)); await vi.advanceTimersByTimeAsync(500); });
    db.loadInbox.mockImplementation(async () => ({ ok: true, rows: [row("new"), ...rows], more: true, cursor: { receivedAt: "2026-12-23T09:00:00Z", id: "3" }, p200: true }));
    await click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Show older e-mails")!);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(lights()).toHaveLength(3); // the two that were waiting and the new one, read again from the top
    expect(text().indexOf("Mail new")).toBeLessThan(text().indexOf("Mail 2"));
    expect(text()).toContain("Mail new");
  });
  it("a later check that fails keeps the replies already found, and says nothing else was checked", async () => {
    await render();
    state = null;
    await click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Refresh")!);
    expect(text()).not.toContain("Mail 1");
    expect(lights()).toEqual(["Reply not checked", "Have a look"]);
    expect(text()).toContain("some answered e-mails may not be marked");
  });
  it("replies never read: the counts are asked for without them, and Replied doesn't say nobody was answered", async () => {
    state = null;
    await render();
    expect(db.countInbox.mock.calls.at(-1)![1].replied).toBeUndefined();
    await click(tab("Replied"));
    expect(text()).toContain("Replies not checked yet");
    expect(text()).not.toContain("No replies yet");
  });
});
