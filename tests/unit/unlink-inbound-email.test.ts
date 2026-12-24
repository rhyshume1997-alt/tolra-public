// @vitest-environment jsdom
/**
 * Unlinking an inbox e-mail (module 3, proposal p203): the words, the call and who sees the button. Boundary: fakes only, no database
 * (tests/db/unlink-inbound-email-203.test.ts proves the function). Must not be loosened to get a change through.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ rpc: vi.fn(), quotePo: null as string | null, user: null as null | { activeRole: string; session: { support?: boolean; read_only?: boolean } | null }, updates: 0 }));
vi.mock("@/lib/supabase", () => ({
  supabase: { rpc: fake.rpc, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { customer_po: fake.quotePo, quote_ref: "QUO-0001" }, error: null }) }) }) }) },
}));
vi.mock("@/lib/use-user", () => ({ useMaybeUser: () => fake.user, useUser: () => fake.user }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { UnlinkEmailButton } from "@/components/email/unlink-email-button";
import { EmailLinkPanel, linkEmail, toLinkedEmail } from "@/components/inbound-email-links";
import { describeEntry } from "@/lib/activity";
import { NEEDS_DATABASE_UPDATE, resetDatabaseFeatureCache } from "@/lib/db-features";
import { UNLINK_CHANGED, unlinkInboundEmail, unlinkQuestion, useEmailLinksChanged } from "@/lib/email/unlink-inbound-email";

const target = { kind: "quote" as const, id: "q1", ref: "QUO-0001" };
const PROBE = { p_email: null, p_kind: null, p_target: null };
let host: HTMLDivElement;
let root: Root;
let there = true;
let answer: unknown;
const reread = vi.fn();
const onUnlinked = vi.fn();
function Listener() { useEmailLinksChanged(reread); return null; }

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  resetDatabaseFeatureCache();
  there = true;
  answer = { data: { changed: true }, error: null };
  fake.rpc.mockReset().mockImplementation(async (_name: string, args: { p_email: string | null }) => (args.p_email === null ? { data: null, error: { code: there ? "22023" : "PGRST202" } } : answer));
  fake.quotePo = null;
  fake.user = { activeRole: "office", session: null };
  for (const f of [toasts.success, toasts.error, reread, onUnlinked]) f.mockReset();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });
const draw = (emailPo: string | null = null) => act(async () => root.render(createElement("div", null, createElement(Listener), createElement(UnlinkEmailButton, { emailId: "e1", emailPo, target, onUnlinked }))));
const button = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Unlink");

describe("the question", () => {
  it("says the e-mail stays and nothing is sent, and that the same PO stays on the quote", () => {
    const plain = "Unlink this email from QUO-0001? The email stays in the inbox and nothing is sent.";
    expect(unlinkQuestion("QUO-0001", null, "4471")).toBe(plain);
    expect(unlinkQuestion("QUO-0001", "4471", null)).toBe(plain);
    expect(unlinkQuestion("QUO-0001", "4471", "9000")).toBe(plain);
    expect(unlinkQuestion("QUO-0001", "4471", " 4471 ")).toBe(`${plain}\n\nPO 4471 stays on the quote. Use Change customer PO if that is wrong too.`);
  });
});

describe("the call", () => {
  const call = (result: { data: unknown; error: { code?: string; message?: string } | null }) => unlinkInboundEmail({ rpc: async () => result }, "e1", target);
  it("says what happened", async () => {
    expect(await call({ data: { changed: true }, error: null })).toEqual({ ok: true, message: "Email unlinked from QUO-0001." });
    expect(await call({ data: { changed: false }, error: null })).toEqual({ ok: false, message: UNLINK_CHANGED });
    expect(await call({ data: null, error: { code: "PGRST202", message: "missing" } })).toEqual({ ok: false, message: NEEDS_DATABASE_UPDATE });
    expect((await call({ data: null, error: { code: "XX000", message: "column x" } })).ok).toBe(false);
  });
});

describe("the button", () => {
  it("asks first; No changes nothing", async () => {
    fake.quotePo = "4471";
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await draw("4471");
    await act(async () => button()!.click());
    expect(confirm).toHaveBeenCalledWith(unlinkQuestion("QUO-0001", "4471", "4471"));
    expect(fake.rpc.mock.calls).toEqual([["unlink_inbound_email", PROBE]]);
    expect(reread).not.toHaveBeenCalled();
  });
  it("Yes unlinks this record only, then every list is read again, also after a refusal", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await draw();
    await act(async () => button()!.click());
    expect(fake.rpc).toHaveBeenLastCalledWith("unlink_inbound_email", { p_email: "e1", p_kind: "quote", p_target: "q1" });
    expect(toasts.success).toHaveBeenCalledWith("Email unlinked from QUO-0001.");
    expect([reread.mock.calls.length, onUnlinked.mock.calls.length]).toEqual([1, 1]);
    answer = { data: { changed: false }, error: null };
    await act(async () => button()!.click());
    expect(toasts.error).toHaveBeenCalledWith(UNLINK_CHANGED);
    expect([reread.mock.calls.length, onUnlinked.mock.calls.length]).toEqual([2, 2]);
  });
  it("is hidden without the function, and from anyone but the company's own admin and office (who isn't asked about)", async () => {
    there = false;
    await draw();
    expect(button()).toBeUndefined();
    there = true;
    resetDatabaseFeatureCache(); // a missing answer is believed for a few minutes in one tab: this is a tab opened after the update
    fake.rpc.mockClear();
    for (const user of [null, { activeRole: "workshop", session: null }, { activeRole: "viewer", session: null }, { activeRole: "admin", session: { support: true } }, { activeRole: "admin", session: { read_only: true } }]) {
      fake.user = user;
      await draw();
      expect(button()).toBeUndefined();
    }
    expect(fake.rpc).not.toHaveBeenCalled();
    fake.user = { activeRole: "admin", session: { support: false, read_only: false } };
    await draw();
    expect(button()).toBeDefined();
  });
});

describe("where it shows", () => {
  const row = { id: "e1", kind: "customer_po", from_address: "a@acme.example", received_at: "2026-10-19T10:00:00Z", link_suggestions: [] };
  const panel = (extra: Record<string, unknown>, canLink?: boolean) => act(async () => root.render(createElement(EmailLinkPanel, { email: toLinkedEmail({ ...row, ...extra }), canLink })));
  it("on a linked e-mail, not on a suggested one, and not where linking isn't allowed", async () => {
    await panel({ link_status: "manual", linked_quote_id: "q1" });
    expect(button()).toBeDefined();
    await panel({ link_status: "manual", linked_quote_id: "q1" }, false);
    expect(button()).toBeUndefined();
    await panel({ link_status: "suggested", link_suggestions: [{ kind: "quote", id: "q1", ref: "QUO-0001", po: null }] });
    expect(button()).toBeUndefined();
    expect(host.textContent).toContain("Link to QUO-0001");
  });
  it("linking says so to the other lists too, a refused link doesn't", async () => {
    await act(async () => root.render(createElement(Listener)));
    const email = toLinkedEmail(row);
    fake.rpc.mockResolvedValueOnce({ data: {}, error: null });
    expect(await linkEmail(email, { ...target, po: null })).toBe(true);
    expect(reread).toHaveBeenCalledTimes(1);
    fake.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "not authorised" } });
    expect(await linkEmail(email, { ...target, po: null })).toBe(false);
    expect(reread).toHaveBeenCalledTimes(1);
  });
  it("words the history plainly", () => {
    const entry = { id: "1", created_at: "2026-10-19T10:00:00Z", actor_name: null, action: "UNLINK_INBOUND_EMAIL", entity_table: "inbound_emails", entity_id: "e1", changes: null, snapshot: {}, metadata: { target_ref: "QUO-0001", previous_po_number: "4471" } };
    expect(describeEntry(entry, {})).toEqual({ title: "Email unlinked", details: ["From QUO-0001", "The email had PO 4471"] });
  });
});
