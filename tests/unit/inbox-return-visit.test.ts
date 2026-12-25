// @vitest-environment jsdom
/**
 * BOUNDARY (module 6, Inbox): what the Inbox page shows, and when, while its reads are on their way: the e-mails first, then the replies and the
 * numbers; and on a return visit the list as it was left. Rendered with the real page; the database calls and GET /api/mail/replied are fakes.
 * Must not change: no e-mail is called "Needs a reply" while the replies are being checked; last visit's rows can't be used until this visit's
 * read is in; another person or company never sees them; an older answer never replaces a newer one.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ loadInbox: vi.fn(), countInbox: vi.fn(), sortInboxEmail: vi.fn() }));
const who = vi.hoisted(() => ({ profile: { id: "person-1", organization_id: "org-a" } }));
vi.mock("@/lib/integrations/microsoft/inbox-list", async (original) => ({ ...(await original<typeof import("@/lib/integrations/microsoft/inbox-list")>()), ...db }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/demo", () => ({ DEMO_MODE: false }));
vi.mock("@/lib/use-user", () => ({ useMaybeUser: () => who, useUser: () => who }));
vi.mock("@/lib/org-settings", () => ({ useOrgSettings: () => ({ hiddenNav: ["inbox-flow:on"], loaded: true }) }));
vi.mock("@/components/role-gate", () => ({ RoleGate: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/inbound-email-links", () => ({ EmailViewer: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { InboxPage } from "@/components/integrations/inbox-page";
import { INBOX_NEW_EVENT } from "@/lib/inbox-auto-check";
import type { InboxRow } from "@/lib/integrations/microsoft/inbox-list";
import { forgetKeptLists } from "@/lib/kept-lists";

const row = (id: string, patch: Partial<InboxRow> = {}): InboxRow => ({
  id, receivedAt: "2026-12-23T09:00:00Z", from: "buyer@acme.example", fromName: "Buyer", subject: `Mail ${id}`, preview: "", kind: "rfq", label: "Request for quote",
  sortStatus: "to_sort", rfqId: null, quoteId: null, purchaseOrderId: null, invoiceId: null, hasAttachments: false, answersHistoryId: null, notDeliveredMark: false,
  hiddenState: null, hiddenReason: null, kindAuto: null, matchedCustomerId: null, ...patch,
});
const list = (...rows: InboxRow[]) => ({ ok: true, rows, more: false, cursor: null, p200: true });
const answered = (...ids: string[]) => ({ replied: Object.fromEntries(ids.map((id) => [id, { at: "2026-12-23T10:00:00Z", via: "outlook" }])), checkedFrom: "2026-12-01T00:00:00Z" });
function later<T>() {
  let give!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { give = resolve; });
  return { promise, give: async (value: T) => { await act(async () => { give(value); }); } };
}

const fetchFn = vi.fn();
let host: HTMLDivElement;
let root: Root | null = null;
const text = () => host.textContent ?? "";
const lights = () => Array.from(host.querySelectorAll('[data-testid="inbox-light"]')).map((light) => light.textContent);
const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim().startsWith(label))!;
const click = (label: string) => act(async () => { button(label).click(); });
const usable = (label: string) => button(label).closest("[inert]") === null;
const replies = (read: () => Promise<unknown>) => fetchFn.mockImplementation(async (url: unknown) => (String(url) === "/api/mail/replied" ? new Response(JSON.stringify(await read()), { status: 200 }) : new Response("{}")));
async function open() {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(createElement(InboxPage)));
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  forgetKeptLists();
  who.profile = { id: "person-1", organization_id: "org-a" };
  vi.stubGlobal("fetch", fetchFn.mockReset());
  replies(async () => answered());
  db.loadInbox.mockReset().mockImplementation(async () => list(row("1"), row("2")));
  db.countInbox.mockReset().mockResolvedValue({ business: 2, replied: 0, all: 2 });
  db.sortInboxEmail.mockReset().mockResolvedValue({ ok: true, sortStatus: "ignored", rfqId: null });
});
afterEach(async () => { await leave(); vi.unstubAllGlobals(); });

describe("the numbers on the tabs", () => {
  it("are read once for a visit, not again for each change of tab", async () => {
    await open();
    for (const tab of ["All emails", "Replied", "Business inbox"]) await click(tab);
    expect(db.loadInbox).toHaveBeenCalledTimes(4);
    expect(db.countInbox).toHaveBeenCalledTimes(1);
  });

  it("only the tabs' own; every label's once the Filters panel shows them", async () => {
    await open();
    expect(db.countInbox.mock.calls[0][1]).toMatchObject({ labels: false });
    await click("Filters");
    expect(db.countInbox).toHaveBeenCalledTimes(2);
    expect(db.countInbox.mock.calls[1][1]).toMatchObject({ labels: true });
  });

  it("are read again by Refresh, by new e-mail and after a sort", async () => {
    await open();
    await click("Refresh");
    await act(async () => { window.dispatchEvent(new Event(INBOX_NEW_EVENT)); });
    await click("Ignore");
    expect(db.countInbox).toHaveBeenCalledTimes(4);
  });

  it("an older answer that comes last is not used", async () => {
    const slow = later<unknown>();
    db.countInbox.mockReturnValueOnce(slow.promise).mockResolvedValue({ business: 7, replied: 0, all: 9 });
    await open();
    await click("Refresh");
    expect(text()).toContain("Business inbox (7)");
    await slow.give({ business: 1, replied: 0, all: 1 });
    expect(text()).toContain("Business inbox (7)");
  });

  it("one that couldn't be read has no number, and is asked for again with the next list", async () => {
    db.countInbox.mockResolvedValueOnce({});
    await open();
    expect(text()).not.toContain("(0)");
    await click("All emails");
    expect(text()).toContain("All emails (2)");
  });

  it("follow the replies: a list on screen before they are known is counted with them", async () => {
    const slow = later<unknown>();
    replies(() => slow.promise);
    await open();
    expect(db.countInbox).not.toHaveBeenCalled();
    await slow.give(answered("1"));
    expect(db.countInbox).toHaveBeenCalledTimes(1);
    expect(db.countInbox.mock.calls[0][1].replied.has("1")).toBe(true);
  });
});

describe("a list never stands beside numbers counted for something else", () => {
  const tabs = () => Array.from(host.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent);
  const search = async (words: string) => {
    const box = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, words);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { box.form!.requestSubmit(); });
  };

  it("a search: the numbers stay with the list they belong to, then the tabs have none until the search is counted", async () => {
    await open();
    const found = later<unknown>();
    const counted = later<unknown>();
    db.loadInbox.mockReturnValue(found.promise);
    db.countInbox.mockReturnValue(counted.promise);
    await search("bolt");
    expect(text()).toContain("Mail 1");
    expect(tabs()).toEqual(["Business inbox (2)", "Replied (0)", "All emails (2)", "Sent"]);
    await found.give(list(row("bolt")));
    expect(text()).toContain("Mail bolt");
    expect(tabs()).toEqual(["Business inbox", "Replied", "All emails", "Sent"]);
    await counted.give({ business: 1, replied: 0, all: 1 });
    expect(tabs()).toEqual(["Business inbox (1)", "Replied (0)", "All emails (1)", "Sent"]);
  });

  it("a return visit: last visit's numbers go with last visit's list, and are not kept for the next one", async () => {
    await open();
    await leave();
    const rows = later<unknown>();
    const checked = later<unknown>();
    db.loadInbox.mockReturnValue(rows.promise);
    db.countInbox.mockResolvedValue({ business: 3, replied: 0, all: 3 });
    replies(() => checked.promise);
    await open();
    expect(tabs()).toEqual(["Business inbox (2)", "Replied (0)", "All emails (2)", "Sent"]);
    await rows.give(list(row("new"), row("1"), row("2")));
    expect(tabs()).toEqual(["Business inbox", "Replied", "All emails", "Sent"]);
    await leave();
    db.loadInbox.mockReturnValue(new Promise(() => undefined));
    await open();
    expect(text()).toContain("Mail new");
    expect(tabs()).toEqual(["Business inbox", "Replied", "All emails", "Sent"]);
    await leave();

    db.loadInbox.mockResolvedValue(list(row("new"), row("1"), row("2")));
    replies(async () => answered());
    await open();
    expect(tabs()).toEqual(["Business inbox (3)", "Replied (0)", "All emails (3)", "Sent"]);
  });

  it("a change of tab keeps them: they are the same search, counted on this visit", async () => {
    await open();
    await click("All emails");
    expect(tabs()).toEqual(["Business inbox (2)", "Replied (0)", "All emails (2)", "Sent"]);
    expect(db.countInbox).toHaveBeenCalledTimes(1);
  });
});

describe("replies that come after the e-mails", () => {
  it("a page left short by answered e-mails is read again with them; one with nothing older is not", async () => {
    const slow = later<unknown>();
    replies(() => slow.promise);
    await open();
    await slow.give(answered("1"));
    expect(text()).not.toContain("Mail 1");
    expect(db.loadInbox).toHaveBeenCalledTimes(1);
    await leave();

    forgetKeptLists();
    const again = later<unknown>();
    replies(() => again.promise);
    db.loadInbox.mockImplementation(async () => ({ ...list(row("1"), row("2")), more: true, cursor: { receivedAt: "2026-12-23T09:00:00Z", id: "2" } }));
    await open();
    await again.give(answered("1"));
    expect(db.loadInbox).toHaveBeenCalledTimes(3);
    expect(db.loadInbox.mock.calls.at(-1)![2].replied.has("1")).toBe(true);
  });

  it("older e-mails already asked for stay on screen", async () => {
    const slow = later<unknown>();
    replies(() => slow.promise);
    const cursor = { receivedAt: "2026-12-23T09:00:00Z", id: "2" };
    db.loadInbox.mockImplementation(async (_db: unknown, _view: unknown, opts: { before?: unknown }) => ({ ...(opts.before ? list(row("3")) : list(row("1"), row("2"))), more: true, cursor }));
    await open();
    await click("Show older e-mails");
    await slow.give(answered("1"));
    expect(text()).toContain("Mail 3");
    expect(text()).not.toContain("Mail 1");
  });
});

describe("a return visit", () => {
  it("shows the list as it was left at once: marked as updating, unusable, and nothing called waiting until the replies are checked again", async () => {
    await open();
    expect(lights()).toEqual(["Needs a reply", "Needs a reply"]);
    await leave();
    const rows = later<unknown>();
    const checked = later<unknown>();
    db.loadInbox.mockReturnValue(rows.promise);
    replies(() => checked.promise);
    await open();
    expect(text()).toContain("Mail 1");
    expect(text()).toContain("Business inbox (2)");
    expect(host.querySelector('[data-testid="list-updating"]')).not.toBeNull();
    for (const label of ["View", "Make RFQ", "Ignore", "Hide"]) expect(usable(label)).toBe(false);
    expect(lights()).toEqual(["Reply not checked", "Reply not checked"]);

    await rows.give(list(row("new"), row("2")));
    expect(text()).toContain("Mail new");
    expect(text()).not.toContain("Mail 1");
    expect(host.querySelector('[data-testid="list-updating"]')).toBeNull();
    expect(usable("Ignore")).toBe(true);
    expect(lights()).toEqual(["Reply not checked", "Reply not checked"]);
    await checked.give(answered("2"));
    expect(lights()).toEqual(["Needs a reply"]);
  });

  it("in the view it was left in", async () => {
    await open();
    await click("All emails");
    await leave();
    db.loadInbox.mockReturnValue(new Promise(() => undefined));
    await open();
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("All emails");
    expect(db.loadInbox.mock.calls.at(-1)![1]).toBe("all");
    expect(text()).toContain("Mail 1");
  });

  it("a read that fails says so, without last visit's e-mails under it", async () => {
    await open();
    await leave();
    db.loadInbox.mockResolvedValue({ ok: false, reason: "error" });
    await open();
    expect(text()).toContain("Couldn’t read the inbox");
    expect(text()).not.toContain("Mail 1");
  });

  it.each([
    ["another person", () => { who.profile = { id: "person-2", organization_id: "org-a" }; }],
    ["another company", () => { who.profile = { id: "person-1", organization_id: "org-b" }; }],
    ["after a sign-out", () => { forgetKeptLists(); }],
  ])("%s starts from nothing", async (_who, change) => {
    await open();
    await click("All emails");
    await leave();
    change();
    db.loadInbox.mockReturnValue(new Promise(() => undefined));
    await open();
    expect(text()).not.toContain("Mail 1");
    expect(text()).not.toContain("(2)");
    expect(text()).toContain("Loading e-mails");
  });

  it("the company changing while the page is open takes the first company's e-mails off it at once, and a late answer doesn't bring them back", async () => {
    const slow = later<unknown>();
    await open();
    db.loadInbox.mockReturnValueOnce(slow.promise).mockReturnValue(new Promise(() => undefined));
    await click("Refresh");
    who.profile = { id: "person-1", organization_id: "org-b" };
    await act(async () => root!.render(createElement(InboxPage)));
    expect(text()).not.toContain("Mail 1");
    await slow.give(list(row("late")));
    expect(text()).not.toContain("Mail late");
  });
});
