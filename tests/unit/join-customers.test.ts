// @vitest-environment jsdom
/**
 * Customers with one name (module 5): the check before a customer is saved, and the "Join duplicates" dialog. Boundary: synthetic names and
 * fakes only, no database (tests/db/join-duplicate-customer-202.test.ts proves the join itself). Must not be loosened to get a change through.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase", () => ({ supabase: { rpc } }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { DuplicateNameNote, JoinCustomersDialog } from "@/components/customers/join-customers-dialog";
import { describeEntry } from "@/lib/activity";
import type { CustomerRecord } from "@/lib/customers";
import {
  JOIN_NEEDS_UPDATE, JOIN_UNCONFIRMED, NAME_CHECK_FAILED, type JoinClient, type SavedCustomer,
  customerNameProblem, defaultKeep, duplicateGroups, duplicateWords, joinCustomers, joinEmailNote, joinReasonProblem, nameTakenMessage, sameNameCustomer,
} from "@/lib/customers/join";
import { FUNCTION_MISSING_FOR_MS, databaseHasFunction, resetDatabaseFeatureCache } from "@/lib/db-features";

const customer = (id: string, name: string, extra: Partial<CustomerRecord> = {}): SavedCustomer => ({ id, name, contactName: "", email: "", phone: "", address: "", notes: "", ...extra });
const source = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

beforeEach(() => { rpc.mockReset(); toasts.success.mockReset(); toasts.error.mockReset(); resetDatabaseFeatureCache(); vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => vi.restoreAllMocks());

describe("a customer with that name", () => {
  const list = [customer("old", "Acme Ltd"), customer("live", " ACME LTD "), customer("b", "Bolt Co")];
  it("counts whatever the capitals or the spaces at the ends, an active one first, never the one being edited", () => {
    expect(sameNameCustomer(list, "acme ltd  ", new Set(["old"]))?.id).toBe("live");
    expect(sameNameCustomer(list, "Acme Ltd", new Set(["old"]), "live")?.id).toBe("old");
    expect(sameNameCustomer(list, "Bolt Co", new Set(), "b")).toBeUndefined();
    expect(sameNameCustomer(list, "Acme Limited")).toBeUndefined();
    expect(sameNameCustomer(list, "   ")).toBeUndefined();
  });
  it("stops the save with the reason, and says where an archived one is", async () => {
    const read = async () => ({ customers: list, archived: new Set(["b"]) });
    expect(await customerNameProblem("acme ltd", undefined, read)).toBe("You already have a customer called Acme Ltd. Open that one instead. If this is a different firm, put the town after the name.");
    expect(await customerNameProblem("bolt co", undefined, read)).toBe(nameTakenMessage("Bolt Co", true));
    expect(nameTakenMessage("Bolt Co", true)).toContain("it is archived. On Customers choose Show > Archived and unarchive it.");
    expect(await customerNameProblem("Acme Ltd Aberdeen", undefined, read)).toBeNull();
  });
  it("an edit is checked only when it changes the name", async () => {
    const read = vi.fn(async () => ({ customers: list, archived: new Set<string>() }));
    expect(await customerNameProblem("ACME Ltd", list[0], read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(await customerNameProblem("Bolt Co", list[0], read)).toContain("already have a customer called Bolt Co");
  });
  it("saves nothing when the check couldn't be made", async () => {
    expect(await customerNameProblem("New Co", undefined, async () => { throw new Error("offline"); })).toBe(NAME_CHECK_FAILED);
  });
  it("is asked at all three places that add a customer, before the save", () => {
    for (const file of ["app/(dashboard)/customers/page.tsx", "components/customer-select.tsx", "components/rfq/customer-match.tsx"]) {
      const text = source(file);
      const check = text.indexOf("await customerNameProblem(");
      expect(check, file).toBeGreaterThan(-1);
      expect(text.indexOf("await saveCustomer(", check), file).toBeGreaterThan(check);
      expect(text.slice(check).match(/await saveCustomer\(/g), file).toHaveLength(1);
      expect(text.slice(0, check), file).not.toContain("await saveCustomer(");
    }
  });
});

describe("saved records with one name", () => {
  it("are grouped; names found only on documents and records with no id are not", () => {
    const groups = duplicateGroups([customer("1", "Acme"), customer("2", "acme "), { ...customer("", "Acme"), id: undefined, notSaved: true }, customer("3", "Bolt")]);
    expect([...groups].map(([key, group]) => [key, group.map((c) => c.id)])).toEqual([["acme", ["1", "2"]]]);
    expect([duplicateWords(2), duplicateWords(3)]).toEqual(["Two records have this name", "3 records have this name"]);
  });
  it("the kept record is chosen for the person only when just one is active", () => {
    const group = [customer("1", "Acme"), customer("2", "Acme")];
    expect(defaultKeep(group, new Set())).toBeNull();
    expect(defaultKeep(group, new Set(["2"]))).toBe("1");
    expect(defaultKeep(group, new Set(["1", "2"]))).toBeNull();
  });
});

describe("the join call", () => {
  const client = (answer: Awaited<ReturnType<JoinClient["rpc"]>>) => ({ rpc: vi.fn(async () => answer) });
  it("sends the kept record, the other and the reason, and returns the new name", async () => {
    const c = client({ data: { renamed_to: "Acme (joined)" }, error: null });
    expect(await joinCustomers(c, "1", "2", " typed twice ")).toEqual({ ok: true, renamedTo: "Acme (joined)" });
    expect(c.rpc).toHaveBeenCalledWith("join_duplicate_customer", { p_keep: "1", p_duplicate: "2", p_reason: "typed twice" });
  });
  it("needs a reason; shows the database's refusal; says when it can't tell", async () => {
    const never = client({ data: null, error: null });
    expect(await joinCustomers(never, "1", "2", " a ")).toEqual({ ok: false, error: joinReasonProblem("a") });
    expect(never.rpc).not.toHaveBeenCalled();
    expect(joinReasonProblem("x".repeat(301))).not.toBeNull();
    const sent = "The other record is on delivery notes already sent, which can't be changed. Keep that record instead.";
    expect(await joinCustomers(client({ data: null, error: { code: "22023", message: sent } }), "1", "2", "typed twice")).toEqual({ ok: false, error: sent });
    expect(await joinCustomers(client({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }), "1", "2", "typed twice")).toEqual({ ok: false, error: JOIN_NEEDS_UPDATE });
    expect(await joinCustomers(client({ data: null, error: { code: "", message: "TypeError: Failed to fetch" } }), "1", "2", "typed twice")).toEqual({ ok: false, error: JOIN_UNCONFIRMED });
    expect(await joinCustomers({ rpc: async () => { throw new Error("gone"); } }, "1", "2", "typed twice")).toEqual({ ok: false, error: JOIN_UNCONFIRMED });
    expect(await joinCustomers(client({ data: null, error: null }), "1", "2", "typed twice")).toEqual({ ok: false, error: JOIN_UNCONFIRMED });
  });
});

describe("is the function in the database", () => {
  it("asks with nothing in it; only the function's own refusal is a yes; a yes is remembered", async () => {
    const start = Date.now();
    let later = 0;
    vi.spyOn(Date, "now").mockImplementation(() => start + later);
    for (const error of [{ code: "PGRST202" }, { code: "42883" }, { code: "" }, { code: "PGRST301" }, null]) {
      rpc.mockResolvedValueOnce({ data: null, error });
      expect(await databaseHasFunction("join_duplicate_customer")).toBe(false);
      later += FUNCTION_MISSING_FOR_MS; // a definite "missing" is believed for this long (the tests below)
    }
    rpc.mockRejectedValueOnce(new Error("offline"));
    expect(await databaseHasFunction("join_duplicate_customer")).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(6);
    expect(rpc).toHaveBeenLastCalledWith("join_duplicate_customer", { p_keep: null, p_duplicate: null, p_reason: null });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501" } });
    expect(await Promise.all([databaseHasFunction("join_duplicate_customer"), databaseHasFunction("join_duplicate_customer")])).toEqual([true, true]);
    expect(await databaseHasFunction("join_duplicate_customer")).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(7);
    resetDatabaseFeatureCache();
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023" } });
    expect(await databaseHasFunction("unlink_inbound_email")).toBe(true);
    expect(rpc).toHaveBeenLastCalledWith("unlink_inbound_email", { p_email: null, p_kind: null, p_target: null });
  });
  it.each(["PGRST202", "42883"])("a definite missing answer (%s) is not asked again for a few minutes, for that function only; then the update is noticed", async (code) => {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const ask = () => databaseHasFunction("join_duplicate_customer");
    rpc.mockResolvedValue({ data: null, error: { code } });
    for (let i = 0; i < 10; i += 1) expect(await ask()).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(await databaseHasFunction("unlink_inbound_email")).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(2);
    rpc.mockResolvedValue({ data: null, error: { code: "22023" } });
    clock.mockReturnValue(start + FUNCTION_MISSING_FOR_MS - 1);
    expect(await ask()).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(start + FUNCTION_MISSING_FOR_MS);
    expect(await ask()).toBe(true);
    expect(FUNCTION_MISSING_FOR_MS).toBeLessThanOrEqual(10 * 60_000);
  });
  it.each([["no connection", { code: "" }], ["a timeout", { code: "57014" }], ["a session that ended", { code: "PGRST301" }], ["a server error", { code: "XX000" }], ["no answer", null], ["a call that threw", "throw"]])("%s is never remembered as missing: the next ask goes to the database", async (_, error) => {
    if (error === "throw") rpc.mockRejectedValueOnce(new Error("offline")); else rpc.mockResolvedValueOnce({ data: null, error });
    expect(await databaseHasFunction("join_duplicate_customer")).toBe(false);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023" } });
    expect(await databaseHasFunction("join_duplicate_customer")).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});

describe("the dialog", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();
  const onJoined = vi.fn();
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    onClose.mockReset(); onJoined.mockReset();
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
  const draw = (group: SavedCustomer[], archived: string[] = []) => act(async () => root.render(createElement(JoinCustomersDialog, { group, archived: new Set(archived), onClose, onJoined })));
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name)!;
  const radios = () => [...document.querySelectorAll<HTMLInputElement>("input[name=join_keep]")];
  const click = (el: HTMLElement, detail = 1) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); });
  const set = (el: HTMLElement, proto: object, value: string, event: string) => act(async () => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el.dispatchEvent(new Event(event, { bubbles: true })); });
  const reason = (value: string) => set(document.querySelector("textarea[name=join_reason]")!, HTMLTextAreaElement.prototype, value, "input");
  const emailNote = () => document.querySelector("[data-testid=join-email-note]")?.textContent;
  const two = [customer("1", "Acme Ltd", { email: "a@acme.example", phone: "01224" }), customer("2", "Acme Ltd", { email: "b@acme.example" })];

  it("shows both records; nothing can be joined until one is chosen and a reason is given; a second click does nothing", async () => {
    await draw(two);
    expect(document.body.textContent).toContain("Join two records for Acme Ltd?");
    expect(document.querySelectorAll("[data-testid=join-record]")).toHaveLength(2);
    expect(document.body.textContent).toContain("a@acme.example");
    expect(document.body.textContent).toContain("Its email address is taken off it.");
    expect(emailNote()).toBeUndefined(); // which address depends on the record that is kept
    expect(document.activeElement).toBe(button("Cancel"));
    await reason("typed in twice");
    expect(button("Join records").disabled).toBe(true);
    await click(radios()[0]);
    expect(emailNote()).toContain("b@acme.example comes off the other record.");
    await click(radios()[1]);
    expect(emailNote()).toBe("a@acme.example comes off the other record. The one you keep stays on b@acme.example, so new emails from a@acme.example won't be matched to Acme Ltd: someone will have to choose the customer for each new RFQ from it. If you still need that address, write it down now and add it to the notes of the record you keep after joining.");
    expect(button("Join records").disabled).toBe(false);
    await reason("a");
    expect(button("Join records").disabled).toBe(true);
    await reason("typed in twice");
    await click(button("Join records"), 2);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { renamed_to: "Acme Ltd (joined)" }, error: null });
    await click(button("Join records"));
    expect(rpc).toHaveBeenCalledWith("join_duplicate_customer", { p_keep: "2", p_duplicate: "1", p_reason: "typed in twice" });
    expect(toasts.success).toHaveBeenCalledWith("Acme Ltd joined. The other record is archived as 'Acme Ltd (joined)'.");
    expect(onJoined).toHaveBeenCalledTimes(1);
  });
  it("a refusal stays in the dialog and the page is not read again", async () => {
    await draw(two, ["2"]);
    expect(radios().map((r) => [r.checked, r.disabled])).toEqual([[true, false], [false, true]]);
    await reason("typed in twice");
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "The other record is used by the customer portal. Keep that record instead." } });
    await click(button("Join records"));
    expect(document.querySelector("[role=alert]")?.textContent).toBe("The other record is used by the customer portal. Keep that record instead.");
    expect(onJoined).not.toHaveBeenCalled();
    expect(button("Join records").disabled).toBe(false);
  });
  it("with three records, asks which one goes in now", async () => {
    await draw([...two, customer("3", "ACME LTD")], ["3"]);
    await reason("typed in twice");
    await click(radios()[0]);
    expect(button("Join records").disabled).toBe(true);
    expect(emailNote()).toBeUndefined();
    await set(document.querySelector("select[name=join_duplicate]")!, HTMLSelectElement.prototype, "3", "change");
    rpc.mockResolvedValueOnce({ data: { renamed_to: "ACME LTD (joined)" }, error: null });
    await click(button("Join records"));
    expect(rpc).toHaveBeenCalledWith("join_duplicate_customer", { p_keep: "1", p_duplicate: "3", p_reason: "typed in twice" });
  });
  it("says where the other record's address goes: carried over, already there, or on no record", () => {
    const [acme, other] = [customer("1", " Acme Ltd "), customer("2", "Acme Ltd", { email: " Buyer@acme.example " })];
    expect(joinEmailNote(acme, customer("2", "Acme Ltd"))).toBeNull();
    expect(joinEmailNote(acme, other)).toBe("Buyer@acme.example comes off the other record and goes on the one you keep, so new emails from it can still be matched to Acme Ltd.");
    expect(joinEmailNote({ ...acme, email: "buyer@ACME.example" }, other)).toBe("Buyer@acme.example is on both. It comes off the other record and stays on the one you keep, so new emails from it can still be matched to Acme Ltd.");
    expect(joinEmailNote({ ...acme, email: "accounts@acme.example" }, other)).toContain("new emails from Buyer@acme.example won't be matched to Acme Ltd");
  });
  it("tells the office to ask an admin", async () => {
    await act(async () => root.render(createElement(DuplicateNameNote, { count: 2, canJoin: false })));
    expect(host.textContent).toBe("Two records have this name. Ask an admin to join them");
    await act(async () => root.render(createElement(DuplicateNameNote, { count: 2, canJoin: true })));
    expect(host.textContent).toBe("Two records have this name");
  });
});

describe("the page and the history", () => {
  it("shows the line and the button only once the database can join; the button to an admin of the company, on a record in use", () => {
    const page = source("app/(dashboard)/customers/page.tsx");
    expect(page).toContain('useDatabaseHasFunction("join_duplicate_customer", duplicates.size > 0 && !DEMO_MODE)');
    expect(page).toContain('const canJoin = joinReady && activeRole === "admin" && !session?.support && !session?.read_only;');
    expect(page).toContain('(joinReady && !customer.notSaved && phaseFor(customer) !== "archived" ?');
  });
  it("words the history plainly", () => {
    const entry = { id: "1", created_at: "2026-10-19T10:00:00Z", actor_name: null, action: "JOIN_CUSTOMERS", entity_table: "customers", entity_id: "1", changes: null, snapshot: {}, metadata: { reason: "typed twice", renamed_to: "Acme (joined)" } };
    expect(describeEntry(entry, {})).toEqual({ title: "Duplicate customer joined", details: ["Reason: typed twice", "Other record now called Acme (joined)"] });
  });
});
