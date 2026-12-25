// @vitest-environment jsdom
/**
 * BOUNDARY (Needs Approval). Inputs: the real page, rendered over a fake in-memory database and server whose answers can be held back.
 * Output: pass/fail. Proves what a person sees: on a first visit the drafts are up without waiting for the e-mail provider's answer, but
 * never before it is known which are chase drafts; on a return visit the last visit's drafts are up at once and can't be used until the
 * fresh list is in; a change drops them; another company or person never gets them; an older answer never replaces a newer one.
 * Must not change: the fake answers with the rows as they were when it was asked (that is what makes a slow answer stale), and press()
 * does nothing inside an inert area, as in a browser (jsdom itself would let the click through). No network, no Supabase, nothing sent.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: unknown };

const fake = vi.hoisted(() => {
  /** The questions the page asks of email_history, by the columns it asks for. */
  const QUESTIONS: Record<string, string> = {
    "id, to_email, to_name, subject, body, related_to_type, related_to_id, drafted_by, drafted_at, skipped_until": "drafts",
    "id, to_email, to_name, status, sent_at, drafted_at": "last sent",
    "id, to_email, subject, status, related_to_type, drafted_at": "held",
    "id, delivery_status, delivery_reason": "marks",
    related_to_id: "refused before",
  };
  const state = {
    tables: {} as Record<string, Row[]>,
    held: new Set<string>(),
    waiting: [] as Array<{ name: string; go: () => void }>,
    failing: new Set<string>(),
    asked: [] as string[],
    writes: [] as string[],
    counts: [] as number[],
    toasts: [] as string[],
    org: "org-a" as string | null,
    user: "ann" as string | null,
    connected: true,
  };
  const pause = async (name: string) => { if (state.held.has(name)) await new Promise<void>((go) => { state.waiting.push({ name, go }); }); };
  const from = (table: string) => {
    const tests: Array<(row: Row) => boolean> = [];
    let name = table, one = false, limit = Infinity;
    let write: Row | null = null;
    const run = async (): Promise<Answer> => {
      const rows = (state.tables[table] ??= []).filter((row) => tests.every((test) => test(row)));
      if (write) {
        state.writes.push(`${table} ${JSON.stringify(write)}`);
        await pause("save");
        for (const row of rows) Object.assign(row, write);
        return { data: rows.map((row) => ({ id: row.id })), error: null };
      }
      state.asked.push(name);
      const answer = structuredClone(rows).slice(0, limit); // as the rows are now, however late the answer arrives
      const fails = state.failing.has(name);
      await pause(name);
      if (fails || (one && answer.length !== 1)) return { data: null, error: { message: "boom", code: "XX000" } };
      return { data: one ? answer[0] : answer, error: null };
    };
    const query: Record<string, unknown> = new Proxy({}, {
      get: (_target, key: string) => {
        if (key === "then") return (ok: (value: Answer) => unknown, bad: (error: unknown) => unknown) => run().then(ok, bad);
        return (...args: unknown[]) => {
          if (key === "select" && !write) name = table === "email_history" ? QUESTIONS[String(args[0])] ?? `${table} ${String(args[0])}` : table;
          else if (key === "update") write = args[0] as Row;
          else if (key === "eq") tests.push((row) => row[args[0] as string] === args[1]);
          else if (key === "in") tests.push((row) => (args[1] as unknown[]).includes(row[args[0] as string]));
          else if (key === "or") { const now = String(args[0]).split("skipped_until.lt.")[1]; tests.push((row) => !row.skipped_until || String(row.skipped_until) < now); }
          else if (key === "limit") limit = args[0] as number;
          else if (key === "single") one = true;
          return query;
        };
      },
    });
    return query;
  };
  /** The routes the page calls. An approval marks the draft as sent, when its answer is let through. */
  const fetch = async (url: string, init?: { body?: string }) => {
    const answer = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 409, json: async () => body });
    const send = (id: unknown) => { for (const row of state.tables.email_history) if (row.id === id) Object.assign(row, { status: "sent_via_system", sent_at: new Date().toISOString() }); };
    const body = init?.body ? JSON.parse(init.body) : {};
    if (url === "/api/email/provider-status") { await pause("status"); return answer({ connected: state.connected, provider: "resend" }); }
    if (url === "/api/email/provider-options") { state.asked.push("options"); await pause("options"); return answer({ resend: true, admin: true }); }
    state.writes.push(url);
    await pause(url);
    if (state.failing.has(url)) return answer({ error: "refused" }, false);
    if (url === "/api/email/approve") { send(body.draft_id); return answer({ provider: "resend" }); }
    if (url === "/api/chase/approve") { send(body.history_id); return answer({ status: "sent", recorded: true }); }
    throw new Error(`Not expected: ${url}`);
  };
  return { state, fetch, supabase: { from, rpc: async () => ({ data: null, error: null }) } };
});
const db = fake.state;

vi.mock("@/lib/supabase", () => ({ supabase: fake.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/use-user", () => {
  const useUser = () => ({
    user: fake.state.user ? { id: fake.state.user } : null, profile: fake.state.org ? { id: fake.state.user, role: "admin", organization_id: fake.state.org } : null,
    loading: !fake.state.org, activeRole: "admin", hasRole: () => true, hasAnyRole: () => true, session: null, hiddenSections: [], organizations: [],
  });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), usePathname: () => "/approval" }));
vi.mock("sonner", () => {
  const say = (kind: string) => (text: string) => { fake.state.toasts.push(`${kind}: ${text}`); };
  return { toast: { success: say("success"), error: say("error"), message: say("message"), warning: say("warning") } };
});
vi.mock("@/lib/audit", () => ({ auditEvent: async () => {} }));

import ApprovalPage from "@/app/(dashboard)/approval/page";
import { clearApprovalCache, readApprovalCache } from "@/lib/approval-cache";
import { cancelEarlyRead, earlyReadsFor, startEarlyRead } from "@/lib/early-read";
import { resetEmailProviderConnected } from "@/lib/email/provider-connected";

let root: Root | null = null;
let confirms: string[] = [];
const settle = (ms = 15) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const draw = () => act(async () => root!.render(createElement(ApprovalPage)));
async function open() {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await draw();
  await settle();
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
}
/** These questions are answered with the rows as they are when asked, but the answers only arrive on release. */
const hold = (...names: string[]) => { for (const name of names) db.held.add(name); };
async function release(...names: string[]) {
  for (const name of names) db.held.delete(name);
  // An answer let through can lead to the same question again: let everything through until nothing waits.
  for (let i = 0; i < 4; i += 1) {
    const through = db.waiting.filter((question) => names.includes(question.name));
    db.waiting = db.waiting.filter((question) => !names.includes(question.name));
    through.forEach((question) => question.go());
    await settle();
  }
}
const page = () => document.body.textContent ?? "";
const updating = () => [...document.querySelectorAll('[role="status"]')].filter((el) => el.textContent === "Updating the list…").length;
const loading = () => page().includes("Loading approval drafts");
const label = (el: Element) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
const card = (text: string) => [...document.querySelectorAll('[data-slot="card"]')].find((el) => el.textContent?.includes(text));
const button = (name: string, scope: ParentNode | undefined = document) => [...(scope?.querySelectorAll("button, input[type=checkbox]") ?? [])].find((el) => label(el) === name);
const usable = (el: Element | undefined) => Boolean(el) && !el!.closest("[inert]") && !(el as HTMLButtonElement).disabled;
/** What a real press does: nothing at all inside an inert area. */
async function press(el: Element | undefined) {
  if (!el) throw new Error("There is nothing to press");
  if (el.closest("[inert]")) return;
  await act(async () => { (el as HTMLElement).click(); });
  await settle();
}
async function type(el: Element | null | undefined, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el!.dispatchEvent(new Event("input", { bubbles: true })); });
}
const dialog = () => document.querySelector('[role="dialog"]');
const kept = () => readApprovalCache<{ id: string; body: string }>("org-a", "ann");

const draft = (id: string, over: Row = {}): Row => ({
  id, organization_id: "org-a", to_email: `${id}@x.example`, to_name: `${id} Ltd`, subject: `Subject ${id}`, body: `Words of ${id}`, related_to_type: "general", related_to_id: `rec-${id}`,
  drafted_by: "ann", drafted_at: "2026-12-01T10:00:00Z", skipped_until: null, status: "drafted", sent_at: null, delivery_status: null, delivery_reason: null, ...over,
});
/** Two ordinary drafts (Bravo was refused once before) and a payment reminder a chase step drafted (Chaser). */
const queue = () => ({
  email_history: [
    draft("Alpha"), draft("Bravo"), draft("Chaser", { related_to_type: "invoice", related_to_id: "inv-1" }),
    draft("Old", { status: "failed", related_to_id: "rec-Bravo" }), draft("Unsure", { status: "unknown" }),
    draft("Gone", { status: "sent_via_system", sent_at: "2026-12-02T09:00:00Z", delivery_status: "not_delivered", delivery_reason: "mailbox full" }),
  ],
  chase_sends: [{ draft_history_id: "Chaser" }],
  invoices: [{ id: "inv-1", organization_id: "org-a", customer: "Chaser Ltd", invoice_ref: "INV-1" }],
  customers: [{ id: "c1", organization_id: "org-a", name: "Chaser Ltd" }],
});
const row = (id: string) => db.tables.email_history.find((entry) => entry.id === id)!;
const count = (event: Event) => { db.counts.push((event as CustomEvent<{ count: number }>).detail.count); };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(db, { tables: queue(), held: new Set(), waiting: [], failing: new Set(), asked: [], writes: [], counts: [], toasts: [], org: "org-a", user: "ann", connected: true });
  confirms = [];
  clearApprovalCache();
  resetEmailProviderConnected();
  window.localStorage.clear();
  window.confirm = (text?: string) => { confirms.push(String(text)); return true; };
  window.addEventListener("approval-count-change", count);
  vi.stubGlobal("fetch", fake.fetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => { await leave(); window.removeEventListener("approval-count-change", count); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a visit whose answers began at the tap", () => {
  const drafts = () => db.asked.filter((name) => name === "drafts").length;
  const tap = async () => {
    earlyReadsFor({ owner: "org-a:ann", orgId: "org-a", userId: "ann", role: "admin" });
    startEarlyRead("/approval");
    await vi.waitFor(() => expect(drafts()).toBe(1));
  };
  afterEach(() => cancelEarlyRead());

  it("uses them, and asks for nothing twice", async () => {
    await tap();
    await open();
    expect(usable(button("Approve and send", card("Words of Alpha")))).toBe(true);
    expect(drafts()).toBe(1);
  });

  it("reads the queue again when a draft was changed in between, and when they failed", async () => {
    await tap();
    await settle();
    clearApprovalCache();
    db.tables.email_history = db.tables.email_history.filter((entry) => entry.id !== "Alpha");
    await open();
    expect(card("Words of Alpha")).toBeUndefined();
    expect(card("Words of Bravo")).toBeDefined();
    expect(drafts()).toBe(2);
    await leave();

    cancelEarlyRead();
    db.asked = [];
    db.failing.add("drafts");
    await tap();
    await settle();
    db.failing.clear();
    await open();
    expect(card("Words of Bravo")).toBeDefined();
    expect(page()).not.toContain("Couldn't load Needs Approval");
  });
});

describe("a first visit", () => {
  it("the drafts are up and usable while the provider's answer, what needs checking and the last sent are still on their way", async () => {
    hold("options", "held", "marks");
    await open();
    expect(loading()).toBe(false);
    for (const name of ["Alpha", "Bravo"]) expect(usable(button("Approve and send", card(`Words of ${name}`))), name).toBe(true);
    expect(page()).toContain("3 drafts waiting.");
    expect(page()).not.toContain("Send via Resend instead");
    expect(page()).not.toContain("Nothing has been sent yet.");

    // Resend is offered when the answer arrives, and only where an earlier send was refused.
    await release("options");
    expect(usable(button("Send via Resend instead", card("Words of Bravo")))).toBe(true);
    expect(button("Send via Resend instead", card("Words of Alpha"))).toBeUndefined();
    await release("held", "marks");
    expect(button("I checked: it was sent", card("Unsure@x.example"))).toBeDefined();
    expect(card("Gone Ltd")?.textContent).toContain("Not delivered: mailbox full");
  });

  it.each([[true, "Approve and send"], [false, "Mark as Sent Manually"]])("a draft's buttons wait until it is known whether the company sends from here (%s), so none turns into another", async (connected, first) => {
    db.connected = connected;
    hold("status");
    await open();
    expect(page()).toContain("Words of Alpha");
    for (const name of ["Approve and send", "Mark as Sent Manually", "Copy to Clipboard", "Edit", "Skip"]) expect(button(name, card("Words of Alpha")), name).toBeUndefined();
    await release("status");
    for (const name of [first, "Edit", "Skip"]) expect(usable(button(name, card("Words of Alpha"))), name).toBe(true);
    expect(button(connected ? "Mark as Sent Manually" : "Approve and send", card("Words of Alpha"))).toBeUndefined();
  });

  it("everything that doesn't depend on the drafts is asked before they are in", async () => {
    hold("drafts");
    await open();
    expect(db.asked.filter((name) => ["drafts", "last sent", "held", "options"].includes(name)).sort()).toEqual(["drafts", "held", "last sent", "options"]);
    expect(loading()).toBe(true);
  });

  it("nothing can be used before it is known which drafts are chase drafts", async () => {
    hold("chase_sends");
    await open();
    expect(loading()).toBe(true);
    expect(page()).not.toContain("Alpha");
    expect(button("Approve and send")).toBeUndefined();

    await release("chase_sends");
    // The reminder has the chase card, which approves through the chase route; the others have the ordinary one.
    expect(button("Pause chasing for this customer", card("Payment reminder"))).toBeDefined();
    expect(document.querySelectorAll('[data-testid="approval-approve-send"]')).toHaveLength(2);
    await press(button("Approve and send", card("Payment reminder")));
    expect(db.writes).toEqual(["/api/chase/approve"]);
  });

  it("when that can't be found out, no draft is treated as a chase draft, as before", async () => {
    db.failing.add("chase_sends");
    await open();
    expect(document.querySelectorAll('[data-testid="approval-approve-send"]')).toHaveLength(3);
  });
});

describe("a return visit", () => {
  /** Everything on a draft or on the bar above them. */
  const CONTROLS = ["Select all 3", "Select the email to Alpha Ltd: Subject Alpha", "Approve and send", "Copy to Clipboard", "Mark as Sent Manually", "Open in email app", "Edit", "Full preview", "Skip"];

  it("the last visit's drafts are up at once, and nothing on them does anything until the fresh list is in", async () => {
    db.connected = false; // the manual ways are on the cards too
    await open();
    const offered = CONTROLS.filter((name) => button(name));
    expect(offered).toEqual(CONTROLS); // "Approve and send" is on the reminder
    await leave();

    // Meanwhile someone else sent Alpha, and a new draft came in.
    Object.assign(row("Alpha"), { status: "sent_manually" });
    db.tables.email_history.unshift(draft("Delta"));
    hold("drafts");
    db.asked = [];
    db.counts = [];
    await open();
    expect(loading()).toBe(false);
    expect(updating()).toBe(1);
    for (const name of ["Alpha", "Bravo", "Chaser"]) expect(page()).toContain(`Words of ${name}`);
    expect(page()).not.toContain("drafts waiting."); // the number is only said from a fresh list
    for (const name of offered) {
      expect(usable(button(name)), `${name} while updating`).toBe(false);
      await press(button(name));
    }
    for (const el of document.querySelector('[aria-label="Drafts waiting for approval"]')!.querySelectorAll("button, input, a")) expect(usable(el), `${label(el)} while updating`).toBe(false);
    expect([dialog(), confirms, db.writes, db.counts]).toEqual([null, [], [], []]);
    expect(page()).toContain("0 selected of 3");
    for (const name of ["invoices", "customers"]) expect(db.asked).not.toContain(name); // a reminder that has gone since is never reported as an error

    await release("drafts");
    expect(updating()).toBe(0);
    expect(page()).not.toContain("Words of Alpha");
    expect(page()).toContain("Words of Delta");
    expect(page()).toContain("3 drafts waiting.");
    expect(db.counts).toEqual([3]);
    expect(button("Pause chasing for this customer")).toBeDefined();
    await press(button("Edit", card("Words of Delta")));
    expect(dialog()?.textContent).toContain("Edit Email");
  });

  it("they stay unusable until it is known which of the fresh drafts are chase drafts", async () => {
    await open();
    await leave();
    hold("chase_sends");
    await open();
    expect(updating()).toBe(1);
    expect(usable(button("Approve and send", card("Words of Alpha")))).toBe(false);
    await release("chase_sends");
    expect(updating()).toBe(0);
    expect(usable(button("Approve and send", card("Words of Alpha")))).toBe(true);
  });

  it("they are kept in memory only", async () => {
    await open();
    expect(kept()).toHaveLength(3);
    expect(JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }])).not.toContain("Words of");
  });

  it("they are kept too when the company and person are only known after the list is in", async () => {
    Object.assign(db, { org: null, user: null });
    await open();
    expect(kept()).toBeNull();
    Object.assign(db, { org: "org-a", user: "ann" });
    await draw();
    expect(kept()).toHaveLength(3);
    expect(db.asked.filter((name) => name === "drafts")).toHaveLength(1);
  });

  it.each([["another company", "org-b", "ann"], ["another person", "org-a", "bob"]])("%s sees nothing of them", async (_who, org, user) => {
    await open();
    await leave();
    Object.assign(db, { org, user, tables: {} });
    hold("drafts");
    await open();
    expect(page()).not.toContain("Alpha");
    expect(updating()).toBe(0);
    expect(loading()).toBe(true);
    await release("drafts");
    expect(page()).toContain("Nothing waiting");
  });

  it("an empty queue is never said to be empty from memory", async () => {
    db.tables = {};
    await open();
    expect(page()).toContain("Nothing waiting");
    await leave();
    hold("drafts");
    await open();
    expect(page()).not.toContain("Nothing waiting");
    expect(loading()).toBe(true);
  });

  it("when the fresh list can't be read: the error and a Retry that works, and none of the old drafts, on screen or kept", async () => {
    await open();
    await leave();
    db.failing.add("drafts");
    await open();
    expect(page()).toContain("Couldn’t load Needs Approval");
    expect(page()).not.toContain("Alpha");
    expect(updating()).toBe(0);
    expect(kept()).toBeNull();
    db.failing.clear();
    await press(button("Retry"));
    expect(usable(button("Approve and send", card("Words of Alpha")))).toBe(true);
  });
});

describe("a change drops what was kept, at once", () => {
  const edit = async (id: string) => {
    await press(button("Edit", card(`Words of ${id}`)));
    await type(dialog()!.querySelector("textarea"), "New words");
    await press(button("Save Draft", dialog()!));
  };
  const changes: Array<[string, boolean, () => Promise<void>, () => unknown, unknown]> = [
    ["skipping one", true, () => press(button("Skip", card("Words of Alpha"))), () => Boolean(row("Alpha").skipped_until), true],
    ["skipping several", true, async () => { await press(button("Select the email to Alpha Ltd: Subject Alpha")); await press(button("Skip selected")); }, () => Boolean(row("Alpha").skipped_until), true],
    ["editing", true, () => edit("Alpha"), () => row("Alpha").body, "New words"],
    ["marking as sent", false, () => press(button("Mark as Sent Manually", card("Words of Alpha"))), () => row("Alpha").status, "sent_manually"],
    ["approving and sending", true, () => press(button("Approve and send", card("Words of Alpha"))), () => row("Alpha").status, "sent_via_system"],
    ["sending through Resend", true, () => press(button("Send via Resend instead", card("Words of Bravo"))), () => row("Bravo").status, "sent_via_system"],
    ["approving a payment reminder", true, () => press(button("Approve and send", card("Payment reminder"))), () => row("Chaser").status, "sent_via_system"],
    ["skipping a payment reminder", true, () => press(button("Skip", card("Payment reminder"))), () => Boolean(row("Chaser").skipped_until), true],
  ];
  it.each(changes)("%s: coming back shows nothing from memory", async (_what, connected, change, stored, expected) => {
    db.connected = connected;
    await open();
    expect(kept()).toHaveLength(3);
    hold("drafts"); // a list read after the change may be kept again, but it isn't in yet
    await change();
    expect(stored()).toEqual(expected);
    expect(kept()).toBeNull();
    await leave();
    await open();
    expect(updating()).toBe(0);
    expect(page()).not.toContain("Words of");
  });

  it.each([["Alpha", "Words of Alpha", "/api/email/approve"], ["Chaser", "Payment reminder", "/api/chase/approve"]])("it is dropped when the send of %s starts, so leaving before the answer doesn't bring the draft back", async (id, words, route) => {
    await open();
    hold(route, "drafts");
    await press(button("Approve and send", card(words)));
    expect(db.writes).toEqual([route]);
    expect(row(id).status).toBe("drafted"); // the server hasn't answered
    expect(kept()).toBeNull();
    await leave();
    await open();
    expect(page()).not.toContain(`Words of ${id}`);
  });

  it("after the change the fresh list is kept again, without the draft that went", async () => {
    await open();
    await press(button("Approve and send", card("Words of Alpha")));
    expect(kept()?.map((item) => item.id)).toEqual(["Bravo", "Chaser"]);
    expect(card("Alpha Ltd")?.textContent).toContain("Submitted by Tolra"); // now under Recently Sent
  });
});

describe("while the list is read again after a change", () => {
  const reminder = (id: string, invoice: string, over: Row = {}) => draft(id, { related_to_type: "invoice", related_to_id: invoice, ...over });
  /** Three reminders: two for one customer, one for another. */
  const reminders = () => {
    db.tables.email_history.push(reminder("Dunner", "inv-2"), reminder("Eager", "inv-3"));
    db.tables.chase_sends.push({ draft_history_id: "Dunner" }, { draft_history_id: "Eager" });
    db.tables.invoices.push({ id: "inv-2", organization_id: "org-a", customer: " chaser LTD ", invoice_ref: "INV-2" }, { id: "inv-3", organization_id: "org-a", customer: "Eager Ltd", invoice_ref: "INV-3" });
    db.tables.customers.push({ id: "c2", organization_id: "org-a", name: "Eager Ltd" });
  };
  const asked = (name: string) => db.asked.filter((question) => question === name).length;

  it("the invoices and customers of all the reminders are asked for once each, and each card gets its own", async () => {
    reminders();
    await open();
    expect([asked("invoices"), asked("customers")]).toEqual([1, 1]);
    for (const [id, ref] of [["Chaser", "INV-1"], ["Dunner", "INV-2"], ["Eager", "INV-3"]]) expect(card(`Words of ${id}`)?.textContent).toContain(`Invoice ${ref} · To: ${id}@x.example`);
  });

  it("the list doesn't wait for them: the other drafts are usable, and a reminder has no action until it is known whose it is", async () => {
    hold("invoices");
    await open();
    expect(usable(button("Approve and send", card("Words of Alpha")))).toBe(true);
    expect(page()).toContain("Loading chase reminder…");
    expect(button("Pause chasing for this customer")).toBeUndefined();
    await release("invoices");
    expect(usable(button("Pause chasing for this customer"))).toBe(true);
  });

  it("a reminder whose customer can't be said for certain says so and has no action; the others are untouched", async () => {
    reminders();
    db.tables.customers.push({ id: "c3", organization_id: "org-a", name: "chaser ltd" });
    await open();
    expect(page().split("Could not load this chase reminder. Check the customer record and reload the page.")).toHaveLength(3);
    expect(card("Words of Chaser")).toBeUndefined();
    expect(usable(button("Approve and send", card("Words of Eager")))).toBe(true);
  });

  it("the queue stays on screen and does nothing until the fresh list is in, and the reminders keep their own cards", async () => {
    reminders();
    await open();
    hold("drafts");
    await press(button("Approve and send", card("Words of Alpha")));
    expect(loading()).toBe(false);
    expect(updating()).toBe(1);
    expect(page()).not.toContain("Words of Alpha");
    expect(page()).not.toContain("drafts waiting.");
    for (const id of ["Bravo", "Chaser", "Dunner", "Eager"]) expect(usable(button("Approve and send", card(`Words of ${id}`))), id).toBe(false);
    const before = [...db.writes];
    await press(button("Approve and send", card("Words of Eager")));
    expect(db.writes).toEqual(before);
    expect(button("Pause chasing for this customer", card("Words of Eager"))).toBeDefined();

    await release("drafts");
    expect(updating()).toBe(0);
    expect(page()).toContain("4 drafts waiting.");
    expect(usable(button("Approve and send", card("Words of Eager")))).toBe(true);
  });

  it("when the last draft has just gone, nothing is said to be empty before the fresh list says so", async () => {
    db.tables.email_history = [draft("Alpha")];
    await open();
    hold("drafts");
    await press(button("Approve and send", card("Words of Alpha")));
    expect(page()).not.toContain("Nothing waiting");
    expect(loading()).toBe(true);
    await release("drafts");
    expect(page()).toContain("Nothing waiting");
  });

  it("a reminder that was only paused can be used again once the list is in, and what is typed on another one is still there", async () => {
    reminders();
    await open();
    await press(button("Edit", card("Words of Eager")));
    const typing = () => card("INV-3")!.querySelector("textarea");
    await type(typing(), "Half written");
    await press(button("Pause chasing for this customer", card("Words of Chaser")));
    expect(updating()).toBe(0);
    expect(usable(button("Approve and send", card("Words of Chaser")))).toBe(true);
    expect(typing()?.value).toBe("Half written");
  });

  it("what is approved is what is on the card: a reminder someone changed meanwhile comes back with its new words", async () => {
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => { if (url === "/api/chase/approve") sent.push(JSON.parse(init!.body!)); return fake.fetch(url, init); });
    await open();
    row("Chaser").body = "Changed by someone else";
    db.failing.add("/api/email/approve"); // refused, so the list is read again
    await press(button("Approve and send", card("Words of Alpha")));
    expect(card("INV-1")?.textContent).toContain("Changed by someone else");
    await press(button("Approve and send", card("INV-1")));
    expect(sent).toEqual([{ history_id: "Chaser", expected_to: "Chaser@x.example", expected_subject: "Subject Chaser", expected_body: "Changed by someone else" }]);
  });
});

describe("the order of answers", () => {
  it("an older list that arrives last never replaces the newer one, on screen, kept or in the menu's count", async () => {
    db.connected = false;
    await open();
    hold("/api/chase/approve", "drafts");
    await press(button("Approve and send", card("Payment reminder")));
    await press(button("Mark as Sent Manually", card("Words of Alpha"))); // reads the list again: the reminder is still in this answer
    const older = db.waiting.filter((question) => question.name === "drafts");
    db.waiting = db.waiting.filter((question) => question.name !== "drafts");
    expect(older).toHaveLength(1);
    await release("/api/chase/approve"); // sent: the list is read once more
    await release("drafts");
    expect(page()).toContain("1 draft waiting.");
    db.counts = [];

    older.forEach((question) => question.go());
    await settle(30);
    expect(page()).toContain("1 draft waiting.");
    expect(page()).not.toContain("Words of Chaser");
    expect(kept()?.map((item) => item.id)).toEqual(["Bravo"]);
    expect(db.counts).toEqual([]);
  });

  it("an edit saved while the list is being read is not undone by it", async () => {
    await open();
    hold("/api/chase/approve", "drafts");
    await press(button("Approve and send", card("Payment reminder")));
    await press(button("Edit", card("Words of Alpha")));
    await release("/api/chase/approve"); // the list is read again, with Alpha's old words
    await type(dialog()!.querySelector("textarea"), "New words");
    await press(button("Save Draft", dialog()!));
    await release("drafts");
    expect(card("Alpha Ltd")?.textContent).toContain("New words");
    expect(page()).not.toContain("Words of Alpha");
    expect(kept()?.find((item) => item.id === "Alpha")?.body).toBe("New words");
  });

  it("nor by a list first asked for while the edit was still being saved", async () => {
    await open();
    hold("/api/chase/approve", "drafts", "save");
    await press(button("Approve and send", card("Payment reminder")));
    await press(button("Edit", card("Words of Alpha")));
    await type(dialog()!.querySelector("textarea"), "New words");
    await press(button("Save Draft", dialog()!));
    await release("/api/chase/approve"); // the list is read again, and Alpha's new words aren't stored yet
    await release("save");
    await release("drafts");
    expect(card("Alpha Ltd")?.textContent).toContain("New words");
    expect(kept()?.find((item) => item.id === "Alpha")?.body).toBe("New words");
  });

  it("a page that has been left doesn't touch the menu's count when its list arrives", async () => {
    hold("drafts");
    await open();
    await leave();
    await release("drafts");
    expect(db.counts).toEqual([]);
    expect(kept()).toBeNull();
  });

  it("a send answered after leaving still brings the menu's count up to date", async () => {
    await open();
    hold("/api/email/approve");
    await press(button("Approve and send", card("Words of Alpha")));
    await leave();
    db.counts = [];
    await release("/api/email/approve");
    expect(db.counts).toEqual([2]);
  });

  it("the count says whose queue it is: the person who opened the page, also when somebody else is signed in by the time it is known", async () => {
    const owners: unknown[] = [];
    const note = (event: Event) => { owners.push((event as CustomEvent<{ owner: string }>).detail.owner); };
    window.addEventListener("approval-count-change", note);
    try {
      await open();
      hold("/api/email/approve");
      await press(button("Approve and send", card("Words of Alpha")));
      await leave();
      db.user = "bob";
      await release("/api/email/approve");
      expect(owners).toEqual(["org-a:ann", "org-a:ann"]);
    } finally {
      window.removeEventListener("approval-count-change", note);
    }
  });
});
