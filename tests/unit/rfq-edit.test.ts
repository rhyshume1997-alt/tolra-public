// @vitest-environment jsdom
/**
 * Correcting a saved RFQ and moving it on: lib/rfq-edit.ts over the real supabase-js client and in-memory tables, then the Edit box, the card's
 * move choice and RFQ Control itself. What an office user must be able to rely on: only what they changed is saved, nobody else's change is
 * overwritten, the stage is left alone once a quote exists, and a status this version doesn't know never breaks the page. No network.
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakePostgrest } from "../support/fake-postgrest";

const held = vi.hoisted(() => ({ client: null as unknown, toasts: [] as string[], session: null as null | { support: boolean; read_only: boolean }, hidden: [] as string[] }));
vi.mock("@/lib/supabase", () => ({ get supabase() { return held.client; }, isSupabaseConfigured: true }));
vi.mock("sonner", () => {
  const say = (kind: string) => (text: string) => { held.toasts.push(`${kind}: ${text}`); };
  return { toast: { success: say("success"), error: say("error"), info: say("info"), warning: say("warning"), message: say("message") } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), usePathname: () => "/rfq" }));
vi.mock("@/lib/use-user", () => {
  // The same objects on every render, as the real provider gives: the page reloads when the profile changes.
  const who = { profile: { id: "ann", role: "office", organization_id: "org-a" }, user: { id: "ann" }, activeRole: "office", loading: false, hiddenSections: [], hasRole: (role: string) => role === "office", hasAnyRole: (roles: string[]) => roles.includes("office") };
  const useUser = () => ({ ...who, session: held.session, hiddenSections: held.hidden });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("@/components/inbound-email-links", () => ({ EmailLinkPanel: () => null, EmailViewer: () => null, loadLinkedEmails: async () => [] }));

import RfqPage from "@/app/(dashboard)/rfq/page";
import { EditRfqDialog, MoveRfqSelect } from "@/components/rfq/edit-rfq-dialog";
import { clearSalesCache } from "@/lib/quotes/sales-cache";
import { RFQ_MATERIALS, RFQ_STATUSES, canMoveRfq, materialChoices, moveRfq, plainStatus, readRfqToEdit, rfqChanges, saveRfqEdit } from "@/lib/rfq-edit";

const READ_AT = "2026-12-01T09:30:00.123456+00:00";
const rfqRow = (over: Record<string, unknown> = {}) => ({ id: "r1", customer: "Northbank Pumps", email: "buyer@northbank.example", phone: null, description: "Shafts", quantity: null, material: "EN24T bar", estimated_value: null, status: "new", notes: null, created_at: "2026-11-30T09:00:00+00:00", updated_at: READ_AT, ...over });
const setup = (rfq: Record<string, unknown> = {}, quotes: Array<Record<string, unknown>> = []) => {
  const fake = fakePostgrest({ rfqs: [rfqRow(rfq)], quotes, inbound_emails: [] });
  held.client = fake.client;
  return fake;
};
const quote = (over: Record<string, unknown> = {}) => ({ id: "q1", quote_ref: "QUO-9", status: "draft", rfq_id: "r1", created_at: "2026-12-01T10:00:00Z", ...over });

let root: Root | null = null;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
async function show(element: React.ReactElement) {
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(element));
  await settle();
}
const button = (label: string, scope: ParentNode = document) => [...scope.querySelectorAll("button")].find((el) => el.textContent?.trim() === label);
const field = (label: string) => [...document.querySelectorAll("label")].find((el) => el.firstChild?.textContent === label)?.querySelector("input, select, textarea") as HTMLInputElement | undefined;
async function type(el: HTMLElement | undefined, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el!.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
  await settle();
}
const press = async (el: HTMLElement | undefined) => { await act(async () => el!.click()); await settle(); };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  held.toasts = [];
  held.session = null;
  held.hidden = [];
  clearSalesCache();
  vi.stubGlobal("fetch", async () => Response.json({}));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the fields", () => {
  it("a stored blank shows blank, never 0, and only what changed is saved", async () => {
    const { client } = setup();
    const rfq = (await readRfqToEdit(client, "r1"))!;
    expect(rfq).toMatchObject({ updatedAt: READ_AT, quoteKnown: true, form: { quantity: "", value: "", phone: "", notes: "", material: "EN24T bar" } });
    expect(rfqChanges(rfq.form, { ...rfq.form })).toEqual({});
    expect(rfqChanges(rfq.form, { ...rfq.form, notes: " Call first ", quantity: "12", value: "99.95" })).toEqual({ notes: "Call first", quantity: 12, estimated_value: 99.95 });
    const full = { ...rfq.form, quantity: "0", value: "5", email: "a@b.example" };
    expect(rfqChanges(full, { ...full, quantity: "", value: "", email: " ", material: "" })).toEqual({ quantity: null, estimated_value: null, email: null, material: null });
  });

  it.each([
    [{ customer: " " }, "Enter the customer."], [{ description: "" }, "Enter the description."],
    [{ quantity: "1.5" }, "Quantity must be a whole number, 0 or more."], [{ quantity: "-1" }, "Quantity must be a whole number, 0 or more."], [{ quantity: "3000000000" }, "That quantity is too large."],
    [{ value: "1.234" }, "Value must be 0 or more, with no more than 2 decimals."], [{ value: "-1" }, "Value must be 0 or more, with no more than 2 decimals."],
    [{ status: "quoted" }, "That stage can't be changed here."],
  ])("refuses %j", async (over, message) => {
    const { form } = (await readRfqToEdit(setup().client, "r1"))!;
    expect(() => rfqChanges(form, { ...form, ...over })).toThrow(message);
  });

  it("offers the same materials and stages as the New RFQ form", () => {
    const page = readFileSync("app/(dashboard)/rfq/page.tsx", "utf8");
    expect(page).toContain(`<option value="">Choose material</option>${RFQ_MATERIALS.map((material) => `<option>${material}</option>`).join("")}</select>`);
    expect(page).toContain(`${RFQ_STATUSES.map((status) => `<option value="${status.value}">${status.label}</option>`).join("")}</select>`);
  });

  it("a material that isn't in the list stays as a choice; a status this version doesn't know can't be moved", () => {
    expect(materialChoices("EN24T bar")).toEqual(["EN24T bar", ...RFQ_MATERIALS]);
    expect(materialChoices("Mild Steel")).toEqual([...RFQ_MATERIALS]);
    expect(materialChoices("")).toEqual([...RFQ_MATERIALS]);
    expect([canMoveRfq("ready", undefined), canMoveRfq("quoted", undefined), canMoveRfq("lost", undefined), canMoveRfq("new", { ref: "QUO-1", status: "rejected" })]).toEqual([true, false, false, false]);
    expect(plainStatus("on_hold")).toBe("On hold");
  });
});

describe("saving", () => {
  it("goes through on the exact version read, microseconds and all", async () => {
    const { client, writes, state } = setup();
    const rfq = (await readRfqToEdit(client, "r1"))!;
    expect(await saveRfqEdit(client, rfq, { ...rfq.form, customer: "Northbank Pumps Ltd" })).toEqual({ kind: "saved" });
    expect(writes()).toEqual([{ method: "PATCH", table: "rfqs", query: { id: "eq.r1", updated_at: `eq.${READ_AT}`, select: "id" }, body: { customer: "Northbank Pumps Ltd" } }]);
    expect(state.tables.rfqs[0]).toMatchObject({ customer: "Northbank Pumps Ltd", material: "EN24T bar" });
  });

  it("someone else saved first: refused, their change stands", async () => {
    const { client, state } = setup();
    const rfq = (await readRfqToEdit(client, "r1"))!;
    Object.assign(state.tables.rfqs[0], { notes: "Theirs", updated_at: "2026-12-01T09:30:00.123457+00:00" });
    expect(await saveRfqEdit(client, rfq, { ...rfq.form, notes: "Mine" })).toEqual({ kind: "clash" });
    expect(state.tables.rfqs[0].notes).toBe("Theirs");
  });

  it("nothing changed: no write at all. Details of a quoted RFQ are saved without looking at, or touching, the quote", async () => {
    const { client, writes, state } = setup({ status: "ready" }, [quote({ status: "accepted" })]);
    const rfq = (await readRfqToEdit(client, "r1"))!;
    expect(await saveRfqEdit(client, rfq, { ...rfq.form })).toEqual({ kind: "unchanged" });
    expect(writes()).toEqual([]);
    expect(await saveRfqEdit(client, rfq, { ...rfq.form, notes: "x" })).toEqual({ kind: "saved" });
    expect(writes().map((request) => request.table)).toEqual(["rfqs"]);
    expect(state.tables.quotes[0]).toEqual(quote({ status: "accepted" }));
  });
});

describe("moving", () => {
  it("New to Clarification to Ready to New, each from a fresh read, writing the status only", async () => {
    const { client, writes, state } = setup();
    for (const to of ["clarification", "ready", "new"] as const) expect(await moveRfq(client, "r1", to)).toEqual({ kind: "saved" });
    expect(writes().map((request) => request.body)).toEqual([{ status: "clarification" }, { status: "ready" }, { status: "new" }]);
    expect(state.requests.some((request) => request.table === "email_history")).toBe(false);
  });

  it("a quote made meanwhile, an unreadable quote list, a stored Quoted, an unknown status or a vanished RFQ: nothing is written", async () => {
    const quoted = setup({}, [quote()]);
    expect(await moveRfq(quoted.client, "r1", "ready")).toMatchObject({ kind: "quoted", quote: { ref: "QUO-9" } });
    const failed = setup();
    failed.state.failing.add("quotes");
    expect(await moveRfq(failed.client, "r1", "ready")).toEqual({ kind: "unchecked" });
    const stored = setup({ status: "quoted" });
    expect(await moveRfq(stored.client, "r1", "ready")).toMatchObject({ kind: "quoted" });
    const unknown = setup({ status: "lost" });
    expect(await moveRfq(unknown.client, "r1", "ready")).toEqual({ kind: "clash" });
    expect(await moveRfq(unknown.client, "gone", "ready")).toEqual({ kind: "clash" });
    for (const fake of [quoted, failed, stored, unknown]) expect(fake.writes()).toEqual([]);
  });
});

describe("the Edit box", () => {
  const calls: string[] = [];
  const box = (rfqId: string | null = "r1") => createElement(EditRfqDialog, { rfqId, fromEmail: true, onClose: () => calls.push("close"), onSaved: () => calls.push("saved"), onStale: () => calls.push("stale") });
  beforeEach(() => { calls.length = 0; });

  it("fills in from the database, keeps an unlisted material and saves", async () => {
    const { writes } = setup();
    await show(box());
    expect(field("Material")!.value).toBe("EN24T bar");
    expect(field("Quantity")!.value).toBe("");
    expect(document.body.textContent).toContain("Replies from Tolra still go to the sender of the original e-mail.");
    await type(field("Notes"), "Certs needed");
    await press(button("Save changes"));
    expect(writes().map((request) => request.body)).toEqual([{ notes: "Certs needed" }]);
    expect([calls, held.toasts]).toEqual([["saved"], ["success: RFQ updated"]]);
  });

  it("a clash is said in the box and the typed words stay", async () => {
    const { state } = setup();
    await show(box());
    state.tables.rfqs[0].updated_at = "2026-12-02T00:00:00+00:00";
    await type(field("Notes"), "Mine");
    await press(button("Save changes"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Someone else has changed this RFQ. Close this and open it again to see their change.");
    expect(field("Notes")!.value).toBe("Mine");
    expect(calls).toEqual(["stale"]);
  });

  it("a save whose answer was lost: pressing Save again says it is saved, and blames nobody", async () => {
    const { state } = setup();
    await show(box());
    await type(field("Notes"), "Mine");
    await type(field("Value"), "99.50");
    await type(field("Quantity"), "12");
    state.losing.add("PATCH rfqs");
    state.before = (request) => { if (request.method === "PATCH") state.before = null; else return; Object.assign(state.tables.rfqs[0], request.body, { updated_at: "2026-12-02T00:00:00+00:00", estimated_value: "99.50" }); };
    await press(button("Save changes"));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Can't reach the server.");
    state.losing.clear();
    await press(button("Save changes"));
    expect([calls, held.toasts]).toEqual([["saved"], ["success: RFQ updated"]]);
  });

  it("with a quote there is no stage to choose, and it says why", async () => {
    setup({}, [quote({ quote_ref: "QUO-123" })]);
    await show(box());
    expect(field("Where it has got to")).toBeUndefined();
    expect(document.body.textContent).toContain("This RFQ has quote QUO-123, so its stage follows the quote. Changes here do not change the quote.");
  });

  it("a quote made while the box is open: the stage isn't written, the rest stays typed and saves next time", async () => {
    const { state, writes } = setup();
    await show(box());
    await type(field("Where it has got to"), "ready");
    await type(field("Notes"), "Keep me");
    state.tables.quotes.push(quote());
    await press(button("Save changes"));
    expect(writes()).toEqual([]);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("A quote has been made for this RFQ, so its stage now follows the quote.");
    expect([calls, field("Where it has got to"), field("Notes")!.value]).toEqual([["stale"], undefined, "Keep me"]);
    await press(button("Save changes"));
    expect(writes().map((request) => request.body)).toEqual([{ notes: "Keep me" }]);
  });

  it("the card's choice says what happened, and isn't there for a status it doesn't know", async () => {
    const { state } = setup();
    const moved: unknown[] = [];
    const choice = (status: string) => createElement(MoveRfqSelect, { rfq: { id: "r1", customer: "Northbank Pumps", status }, onMoved: (to: unknown) => moved.push(to) });
    await show(choice("new"));
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Move RFQ from Northbank Pumps"]')!;
    await type(select, "ready");
    state.tables.quotes.push(quote());
    await type(select, "clarification");
    expect(held.toasts).toEqual(["success: Moved to Ready", "error: A quote has been made for this RFQ, so its stage now follows the quote."]);
    expect(moved).toEqual(["ready", null]);
    await show(choice("lost"));
    expect(document.querySelector("select")).toBeNull();
  });
});

describe("RFQ Control", () => {
  const card = () => [...document.querySelectorAll('[data-slot="card"]')].find((el) => el.textContent?.includes("Northbank Pumps")) as HTMLElement;

  it("a move from the card changes the tiles and brings the Clarify button", async () => {
    setup();
    await show(createElement(RfqPage));
    expect(button("Edit", card())).toBeDefined();
    expect(button("Clarify", card())).toBeUndefined();
    await type(card().querySelector("select")!, "clarification");
    expect(button("Clarify", card())).toBeDefined();
    expect(card().querySelector('[data-rfq-field="status"]')?.textContent).toBe("Clarification");
    await type(card().querySelector("select")!, "ready");
    expect(button("Clarify", card())).toBeUndefined();
  });

  it("a stored status it doesn't know is a plain badge, not a crash, and offers no move", async () => {
    setup({ status: "on_hold" });
    await show(createElement(RfqPage));
    expect(card().querySelector('[data-rfq-field="status"]')?.textContent).toBe("On hold");
    expect(card().querySelector("select")).toBeNull();
    expect(button("Mark as lost", card())).toBeUndefined();
  });

  it.each([{ support: true, read_only: false }, { support: false, read_only: true }])("no Edit and no move for %j", async (session) => {
    held.session = session;
    setup();
    await show(createElement(RfqPage));
    expect(button("Edit", card())).toBeUndefined();
    expect(button("Mark as lost", card())).toBeUndefined();
    expect(card().querySelector("select")).toBeNull();
    await press(button("View", card()));
    expect(button("Edit")).toBeUndefined();
  });

  it("Mark as lost asks first, saying it comes back as New; with Quotes hidden it isn't offered, as nobody could tell if there is a quote", async () => {
    const { writes } = setup();
    await show(createElement(RfqPage));
    await press(button("Mark as lost", card()));
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')?.textContent).toContain("You can put it back later, and it comes back as New.");
    expect(writes()).toEqual([]);
    await press(button("Cancel"));
    held.hidden = ["quotes"];
    await show(createElement(RfqPage));
    expect(button("View", card())).toBeDefined();
    expect(button("Mark as lost", card())).toBeUndefined();
  });
});
