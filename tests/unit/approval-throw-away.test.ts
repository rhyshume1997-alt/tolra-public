// @vitest-environment jsdom
/**
 * Needs Approval: throwing drafts away. What an office user must be able to rely on: one plain question, then exactly those drafts are deleted
 * and never sent; one that is being sent or has been sent is never touched; the activity log says what went; support can't do it. The real page
 * and the real supabase-js client over in-memory tables. No network. The browser journey is tests/e2e/approvals-throw-away.spec.ts.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakePostgrest } from "../support/fake-postgrest";

const held = vi.hoisted(() => ({ client: null as unknown, toasts: [] as string[], session: null as null | { support: boolean; read_only: boolean }, connected: true }));
vi.mock("@/lib/supabase", () => ({ get supabase() { return held.client; }, isSupabaseConfigured: true }));
vi.mock("sonner", () => {
  const say = (kind: string) => (text: string) => { held.toasts.push(`${kind}: ${text}`); };
  return { toast: { success: say("success"), error: say("error"), info: say("info"), warning: say("warning"), message: say("message") } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), usePathname: () => "/approval" }));
vi.mock("@/lib/use-user", () => {
  const who = { profile: { id: "ann", role: "office", organization_id: "org-a" }, user: { id: "ann" }, activeRole: "office", loading: false, hiddenSections: [], hasRole: (role: string) => role === "office", hasAnyRole: (roles: string[]) => roles.includes("office") };
  const useUser = () => ({ ...who, session: held.session });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("@/lib/email/provider-connected", async (original) => ({ ...(await original<Record<string, unknown>>()), useEmailProviderConnected: () => held.connected }));

import ApprovalPage from "@/app/(dashboard)/approval/page";
import { describeEntry } from "@/lib/activity";
import { clearApprovalCache } from "@/lib/approval-cache";
import { throwAwayDrafts, throwAwayQuestion, throwAwayUnknown } from "@/lib/approval-queue";

const draft = (id: string, over: Record<string, unknown> = {}) => ({
  id, status: "drafted", to_email: `${id}@x.example`, to_name: `Customer ${id}`, subject: `Subject ${id}`, body: "Body", related_to_type: "general", related_to_id: null, drafted_by: "ann", drafted_at: "2026-12-01T10:00:00Z", skipped_until: null, ...over,
});
const seen = (...ids: string[]) => ids.map((id) => ({ id, to: `${id}@x.example`, subject: `Subject ${id}`, body: "Body" }));
let audits: Array<Record<string, unknown>> = [];
let calls: string[] = [];
let auditOk = true;
const setup = (drafts: Array<Record<string, unknown>>, chase: string[] = []) => {
  const fake = fakePostgrest({ email_history: drafts, chase_sends: chase.map((id) => ({ draft_history_id: id })) });
  held.client = fake.client;
  return fake;
};

describe("throwAwayDrafts", () => {
  it("deletes exactly those drafts, and only while they are still waiting", async () => {
    const { client, state, writes } = setup([draft("a"), draft("b", { status: "sending" }), draft("c", { status: "sent_manually" }), draft("d")]);
    expect(await throwAwayDrafts(client, seen("a", "b", "c", "gone"))).toEqual({ gone: [draft("a")], unknown: 0, error: null });
    expect(writes()).toMatchObject([{ method: "DELETE", table: "email_history", query: { status: "eq.drafted", select: "id,subject,related_to_type,related_to_id" } }]);
    expect(state.tables.email_history.map((row) => row.id)).toEqual(["b", "c", "d"]);
  });

  it("a long list goes a hundred at a time; a refusal part way says which had already gone", async () => {
    const ids = Array.from({ length: 130 }, (_, i) => `d${i}`);
    const { client, state, writes } = setup(ids.map((id) => draft(id)));
    state.before = (request) => { if (request.method === "DELETE" && writes().length === 2) state.failing.add("email_history"); };
    const { gone, unknown, error } = await throwAwayDrafts(client, seen(...ids));
    expect(unknown).toBe(30);
    expect(gone.map((row) => row.id)).toEqual(ids.slice(0, 100));
    expect(error).toMatchObject({ message: "boom" });
    expect(state.tables.email_history).toHaveLength(30);
  });

  it.each(["to_email", "subject", "body"])("one whose %s was changed since the person saw it stays, whatever was ticked with it", async (field) => {
    const { client, state } = setup([draft("a", { [field]: "Corrected" }), draft("b")]);
    expect((await throwAwayDrafts(client, seen("a", "b"))).gone.map((row) => row.id)).toEqual(["b"]);
    expect(state.tables.email_history).toEqual([draft("a", { [field]: "Corrected" })]);
    expect(await throwAwayDrafts(client, seen("a"))).toEqual({ gone: [], unknown: 0, error: null });
  });

  it("a lost answer: the ones no longer there count as gone, and a long list goes on", async () => {
    const ids = Array.from({ length: 130 }, (_, i) => `d${i}`);
    const { client, state } = setup(ids.map((id) => draft(id, { related_to_type: "invoice", related_to_id: `INV-${id}` })));
    state.losing.add("DELETE email_history");
    const { gone, unknown, error } = await throwAwayDrafts(client, seen(...ids));
    expect([gone.map((row) => row.id), unknown, error]).toEqual([ids, 0, null]);
    expect(gone[0]).toEqual({ id: "d0", subject: "Subject d0", related_to_type: "invoice", related_to_id: "INV-d0" });
  });
});

describe("the question", () => {
  const item = { customer: "Acme Ltd", subject: "Invoice INV-1 is overdue", chase: false, type: "general" };
  it("says what goes, that it is not sent, and what won't be drafted again", () => {
    const start = `Throw away the email to Acme Ltd? "Invoice INV-1 is overdue" will be deleted and will not be sent. This can't be undone.`;
    expect(throwAwayQuestion([item])).toBe(start);
    expect(throwAwayQuestion([{ ...item, chase: true, type: "invoice" }])).toBe(`${start} This chase step won't be drafted again for this invoice. Later steps still will.`);
    expect(throwAwayQuestion([{ ...item, type: "quote" }])).toBe(`${start} If this is an automatic follow-up, the quote won't get another one.`);
    expect(throwAwayQuestion([item, item])).toBe("Throw away these 2 emails? They will be deleted and will not be sent. Chase steps and quote follow-ups among them won't be drafted again. This can't be undone.");
  });
});

it("the Activity page has one plain line for it", () => {
  const entry = { id: "1", created_at: "2026-12-01T10:00:00Z", actor_name: "Ann", action: "DELETE", entity_table: "email_history", entity_id: "a", changes: null, snapshot: { description: "Subject a" }, metadata: null };
  expect(describeEntry(entry)).toEqual({ title: "Draft email thrown away: Subject a", details: [] });
  expect(describeEntry({ ...entry, snapshot: {} }).title).toBe("Draft email thrown away");
});

describe("the page", () => {
  let root: Root | null = null;
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 25)); });
  const button = (label: string, scope: ParentNode = document) => [...scope.querySelectorAll("button")].find((el) => el.textContent?.trim() === label);
  const card = (id: string) => [...document.querySelectorAll('[data-slot="card"]')].find((el) => el.textContent?.includes(`${id}@x.example`) || el.textContent?.includes(`Customer ${id}`)) as HTMLElement | undefined;
  const press = async (el: HTMLElement | undefined) => { expect(el).toBeDefined(); await act(async () => el!.click()); await settle(); };
  let questions: string[] = [];
  let answer = true;
  async function open() {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(ApprovalPage)));
    await settle();
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    Object.assign(held, { toasts: [], session: null, connected: true });
    [audits, calls, questions, answer, auditOk] = [[], [], [], true, true];
    clearApprovalCache();
    vi.stubGlobal("confirm", (question: string) => { questions.push(question); return answer; });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url === "/api/audit") { audits.push(JSON.parse(String(init?.body))); return auditOk ? Response.json({}) : Response.json({}, { status: 500 }); }
      return Response.json({ resend: false, admin: false });
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("one draft: saying no changes nothing; saying yes deletes it, logs it once and sends nothing", async () => {
    const { state, writes } = setup([draft("a"), draft("b")]);
    await open();
    answer = false;
    await press(button("Throw away", card("a")));
    expect(writes()).toEqual([]);
    answer = true;
    await press(button("Throw away", card("a")));
    expect(state.tables.email_history.map((row) => row.id)).toEqual(["b"]);
    expect(card("a")).toBeUndefined();
    expect(card("b")).toBeDefined();
    expect(held.toasts).toEqual(["success: Thrown away. Nothing was sent."]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "DELETE", entityTable: "email_history", entityId: "a", oldData: { description: "Subject a" } });
    expect(calls.filter((url) => /email\/approve|chase\/approve|send/.test(url))).toEqual([]);
  });

  it.each([true, false])("a chase draft has it too, e-mail connected: %s", async (connected) => {
    held.connected = connected;
    const { state } = setup([draft("a", { related_to_type: "invoice", related_to_id: "INV-1", drafted_by: null })], ["a"]);
    await open();
    await press(button("Throw away"));
    expect(questions[0]).toContain("This chase step won't be drafted again for this invoice. Later steps still will.");
    expect(state.tables.email_history).toEqual([]);
  });

  it("several: one being sent meanwhile stays, and the page says so and reads the list again", async () => {
    const { state } = setup([draft("a"), draft("b"), draft("c")]);
    await open();
    await press(button("Select all 3"));
    state.tables.email_history[1].status = "sending";
    await press(button("Throw away selected"));
    expect(questions).toEqual([expect.stringMatching(/^Throw away these 3 emails\?/)]);
    expect(state.tables.email_history.map((row) => row.id)).toEqual(["b"]);
    expect(audits.map((entry) => entry.entityId)).toEqual(["a", "c"]);
    expect(held.toasts).toEqual(["error: 1 couldn't be thrown away: it has been sent, changed or already removed. The list has been read again."]);
  });

  it("a refused delete keeps the draft; an entry that couldn't be logged is said", async () => {
    const { state } = setup([draft("a")]);
    await open();
    state.failing.add("DELETE email_history");
    await press(button("Throw away"));
    expect(state.tables.email_history).toHaveLength(1);
    expect(card("a")).toBeDefined();
    expect([held.toasts.length, held.toasts[0].startsWith("error: "), audits]).toEqual([1, true, []]);
    state.failing.clear();
    auditOk = false;
    await press(button("Throw away"));
    expect(state.tables.email_history).toEqual([]);
    expect(held.toasts.slice(1)).toEqual(["success: Thrown away. Nothing was sent.", "warning: Thrown away, but the activity log entry couldn't be saved."]);
  });

  it("a lost answer: the draft that went is logged and said as gone", async () => {
    const { state } = setup([draft("a"), draft("b")]);
    await open();
    state.losing.add("DELETE email_history");
    await press(button("Throw away", card("a")));
    expect(audits).toMatchObject([{ action: "DELETE", entityId: "a", oldData: { description: "Subject a" } }]);
    expect(held.toasts).toEqual(["success: Thrown away. Nothing was sent."]);
    expect([card("a"), Boolean(card("b"))]).toEqual([undefined, true]);
  });

  it("a lost answer and no way to look again: it says nobody knows, and logs nothing", async () => {
    const { state } = setup([draft("a")]);
    await open();
    state.losing.add("DELETE email_history");
    state.before = (request) => { if (request.method === "DELETE") state.failing.add("GET email_history"); };
    await press(button("Throw away"));
    expect(held.toasts).toEqual(["error: The connection was lost, so it isn't known whether this email was thrown away. Check the list before you try again."]);
    expect(audits).toEqual([]);
    expect(throwAwayUnknown(100, 30)).toBe("The connection was lost, so it isn't known whether 100 emails were thrown away. 30 more weren't. Check the list before you try again.");
  });

  it("someone else corrected it meanwhile: it stays, and the list shows their words", async () => {
    const { state, writes } = setup([draft("a")]);
    await open();
    Object.assign(state.tables.email_history[0], { body: "Ben's better words", to_email: "right@x.example" });
    await press(button("Throw away"));
    expect(writes()).toEqual([]);
    expect(held.toasts).toEqual(["error: 1 couldn't be thrown away: it has been sent, changed or already removed. The list has been read again."]);
    expect(document.body.textContent).toContain("Ben's better words");
  });

  it.each([{ support: true, read_only: false }, { support: false, read_only: true }])("not there for %j", async (session) => {
    held.session = session;
    setup([draft("a"), draft("b")]);
    await open();
    expect(card("a")).toBeDefined();
    expect(button("Throw away")).toBeUndefined();
    expect(button("Throw away selected")).toBeUndefined();
    expect(button("Skip", card("a"))).toBeDefined();
  });
});
