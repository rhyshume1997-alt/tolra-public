// @vitest-environment jsdom
/**
 * The review box of the multi-email queue (components/email/bulk-send-queue-dialog), rendered: nothing is posted before "Send N emails", each post
 * carries one customer's own PDFs, and the states, retry, cancel and close guard as a person sees them. fetch is a mock: nothing is sent.
 */
import { createElement } from "react";
import { act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null }));

import { type BulkSendRequest, BulkSendQueueDialog } from "@/components/email/bulk-send-queue-dialog";

type Body = { kind: string; record_id: string; to: string[]; subject: string; idempotency_key: string; attachment: { filename: string; content_base64: string }; more_invoices?: Array<{ record_id: string; attachment: { filename: string } }> };
let posts: Body[] = [];
let answer: (body: Body, count: number) => Promise<Response> | Response;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const accepted = () => json({ status: "sent", provider: "microsoft", sent_from: "accounts@acme.example" });
let root: Root | null = null;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  posts = [];
  answer = accepted;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("/api/email/send");
    const body = JSON.parse(String(init?.body)) as Body;
    posts.push(body);
    return answer(body, posts.length);
  }));
});
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const settle = async () => { for (let turn = 0; turn < 8; turn++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
let batch = 0;
/** Ids differ in each test: "may have been sent" is remembered for as long as the page is open. */
function request(over: Partial<BulkSendRequest<string>> = {}): BulkSendRequest<string> {
  batch += 1;
  const make = (n: number, partyName: string, leftOut: string | null = null) => ({
    id: `${batch}-${n}`, reference: `INV-${n}`, partyName, amount: 100, leftOut, record: `INV-${n}`,
    pdf: { filename: `invoice-INV-${n}.pdf`, build: async () => ({ size: 12, arrayBuffer: async () => new TextEncoder().encode(`%PDF-1.4 ${n}`).buffer }) as unknown as Blob },
  });
  return {
    kind: "invoice", party: "customer",
    documents: [make(1, "Alpha Ltd"), make(2, "Beta Ltd"), make(3, "Alpha Ltd"), make(4, "Gamma Ltd"), make(5, "Beta Ltd", "It is still a draft. Issue it first.")],
    loadParties: async () => [{ id: "a", name: "Alpha Ltd", email: "pay@alpha.acme.example" }, { id: "b", name: "Beta Ltd", email: "pay@beta.acme.example" }, { id: "g", name: "Gamma Ltd", email: "" }],
    compose: (records) => ({ subject: `Invoices ${records.join(", ")}`, body: "Please find attached" }),
    recordSent: async (ids) => ({ confirmed: ids }),
    ...over,
  };
}
const onClose = vi.fn();
async function open(input: BulkSendRequest<string>) {
  onClose.mockClear();
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(BulkSendQueueDialog<string>, { request: input, onClose })));
  await settle();
}
const button = (label: string | RegExp) => [...document.querySelectorAll("button")].find((entry) => (typeof label === "string" ? entry.textContent === label : label.test(entry.textContent ?? "")));
const press = async (label: string | RegExp, times = 1) => { const target = button(label)!; expect(target, String(label)).toBeTruthy(); await act(async () => { for (let n = 0; n < times; n++) target.click(); }); await settle(); };
const cards = () => [...document.querySelectorAll('[data-testid="bulk-email"]')];
const statuses = () => cards().map((card) => card.getAttribute("data-status"));
async function type(label: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}

describe("the review", () => {
  it("shows every e-mail with its recipient, subject, PDFs and total, what is left out and why, and posts nothing", async () => {
    await open(request());
    expect(cards()).toHaveLength(3);
    const alpha = cards()[0];
    expect([...alpha.querySelectorAll("input[inputmode=email]")].map((input) => (input as HTMLInputElement).value)).toEqual(["pay@alpha.acme.example"]);
    for (const words of ["invoice-INV-1.pdf", "invoice-INV-3.pdf", "Total £200.00", "Ready to send"]) expect(alpha.textContent).toContain(words);
    expect(alpha.textContent).not.toContain("INV-2");
    expect(cards()[2].textContent).toContain("Will be skipped");
    expect(document.querySelector('[data-testid="bulk-left-out"]')?.textContent).toContain("INV-5, Beta Ltd: It is still a draft.");
    expect(button("Send 2 emails")).toBeTruthy();
    // The Send button is after every e-mail.
    expect(cards()[2].compareDocumentPosition(button("Send 2 emails")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(posts).toHaveLength(0);
  });

  it("a typed address is explained; it is saved only with the button, or on the Customers page when it can't be saved here", async () => {
    const saveEmail = vi.fn(async (party: { id?: string; name: string; email: string }, email: string) => ({ ...party, email }));
    await open(request({ saveEmail }));
    await type("To, Gamma Ltd", "new@gamma.acme.example");
    expect(cards()[2].textContent).toContain("isn't on file for Gamma Ltd");
    expect(button("Send 2 emails")).toBeTruthy();
    expect(saveEmail).not.toHaveBeenCalled();
    await press("Save to Gamma Ltd and include");
    expect(saveEmail).toHaveBeenCalledTimes(1);
    expect(button("Send 3 emails")).toBeTruthy();
    expect(posts).toHaveLength(0);
    await act(async () => root?.unmount());
    await open(request());
    await type("To, Gamma Ltd", "new@gamma.acme.example");
    expect(button(/^Save to/)).toBeUndefined();
    expect(cards()[2].textContent).toContain("save it on the Customers page");
  });
});

describe("Send N emails", () => {
  it("a double click posts each e-mail once, each with one customer's own PDFs, and reports what was recorded", async () => {
    const onRecorded = vi.fn();
    const input = request({ onRecorded });
    await open(input);
    await press("Send 2 emails", 2);
    expect(posts.map((body) => [body.to, body.attachment.filename, (body.more_invoices ?? []).map((more) => more.attachment.filename)])).toEqual([
      [["pay@alpha.acme.example"], "invoice-INV-1.pdf", ["invoice-INV-3.pdf"]], [["pay@beta.acme.example"], "invoice-INV-2.pdf", []],
    ]);
    expect(atob(posts[1].attachment.content_base64)).toBe("%PDF-1.4 2");
    expect(posts[0].idempotency_key).not.toBe(posts[1].idempotency_key);
    expect(statuses()).toEqual(["sent", "sent", "skipped"]);
    expect(onRecorded.mock.calls.map(([ids]) => ids)).toEqual([[input.documents[0].id, input.documents[2].id], [input.documents[1].id]]);
    expect(button(/^Send/)).toBeUndefined();
  });

  it("a refusal is Failed and Retry sends only that one, with the same key", async () => {
    answer = (_body, count) => (count === 1 ? json({ status: "failed", error: "The e-mail service refused this e-mail.", code: "provider_error" }, 502) : accepted());
    await open(request());
    await press("Send 2 emails");
    expect(statuses()).toEqual(["failed", "sent", "skipped"]);
    await press("Retry failed (1)");
    expect(posts).toHaveLength(3);
    expect(posts[2].idempotency_key).toBe(posts[0].idempotency_key);
    expect(statuses()).toEqual(["sent", "sent", "skipped"]);
  });

  it("a lost answer says it may have gone, isn't recorded, and Check again uses the same key; a draft isn't shown as sent", async () => {
    const recordSent = vi.fn(async (ids: string[]) => ({ confirmed: ids }));
    answer = (_body, count) => { if (count === 1) throw new TypeError("network"); return count === 2 ? json({ status: "drafted" }) : accepted(); };
    await open(request({ recordSent }));
    await press("Send 2 emails");
    expect(statuses()).toEqual(["unclear", "drafted", "skipped"]);
    expect(cards()[0].textContent).toContain("this email may have gone");
    expect(cards()[1].textContent).toContain("Draft for Approvals, not sent");
    expect(recordSent).not.toHaveBeenCalled();
    expect(button(/^Retry failed/)).toBeUndefined();
    await press("Check again");
    expect(posts[2].idempotency_key).toBe(posts[0].idempotency_key);
    expect(statuses()[0]).toBe("sent");
    expect(recordSent).toHaveBeenCalledTimes(1);
  });

  it("an e-mail that may have gone is left out when the box is opened again, and ticking it asks first", async () => {
    answer = () => { throw new TypeError("network"); };
    const input = request();
    await open(input);
    await press("Send 2 emails");
    await act(async () => root?.unmount());
    await open({ ...input });
    expect(button("Send 0 emails")?.disabled).toBe(true);
    expect(cards()[0].textContent).toContain("may already have gone");
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await act(async () => cards()[0].querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    expect(ask).toHaveBeenCalledTimes(1);
    expect(button("Send 0 emails")).toBeTruthy();
  });

  it("signed out, or no provider, stops the rest and says why", async () => {
    for (const [status, body, words] of [[401, { error: "Unauthorized" }, "session has ended"], [503, { status: "failed", error: "x", code: "no_provider" }, "no way to send email"]] as const) {
      posts = [];
      answer = () => json(body, status);
      await open(request());
      await press("Send 2 emails");
      expect(posts).toHaveLength(1);
      expect(statuses()).toEqual(["failed", "cancelled", "skipped"]);
      expect(document.body.textContent).toContain(words);
      await act(async () => root?.unmount());
    }
  });

  it("names the documents that couldn't be recorded", async () => {
    await open(request({ recordSent: async (ids) => ({ confirmed: ids.slice(1) }) }));
    await press("Send 2 emails");
    expect(statuses()).toEqual(["sent", "sent", "skipped"]);
    expect(document.body.textContent).toContain("couldn't mark them as sent: INV-1, INV-2.");
  });

  it("an e-mail that went but wasn't recorded starts unticked in the next review; one that is recorded later doesn't", async () => {
    let refuse = true;
    const input = request({ recordSent: async (ids) => ({ confirmed: refuse ? ids.slice(1) : ids }) });
    await open(input);
    await press("Send 2 emails");
    await act(async () => root?.unmount());
    await open({ ...input });
    // Alpha has one of its two unrecorded, Beta its only one.
    expect(button("Send 0 emails")?.disabled).toBe(true);
    for (const card of cards().slice(0, 2)) expect(card.textContent).toContain("may already have gone");
    // INV-3 was recorded, so on its own it isn't in doubt.
    await act(async () => root?.unmount());
    await open({ ...input, documents: [input.documents[2]] });
    expect(button("Send 1 email")).toBeTruthy();
    expect(document.body.textContent).not.toContain("may already have gone");
    // Sent again on purpose and recorded this time: settled.
    await act(async () => root?.unmount());
    refuse = false;
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await open({ ...input, documents: [input.documents[0]] });
    await act(async () => cards()[0].querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    await press("Send 1 email");
    expect(statuses()).toEqual(["sent"]);
    await act(async () => root?.unmount());
    await open({ ...input, documents: [input.documents[0]] });
    expect(button("Send 1 email")).toBeTruthy();
  });

  it("a recording that throws is remembered too", async () => {
    const input = request({ recordSent: async () => { throw new Error("offline"); } });
    await open(input);
    await press("Send 2 emails");
    await act(async () => root?.unmount());
    await open({ ...input });
    expect(button("Send 0 emails")).toBeTruthy();
  });

  it("saving an address on an e-mail that may already have gone asks first, and saves nothing on No", async () => {
    answer = () => { throw new TypeError("network"); };
    const saveEmail = vi.fn(async (party: { id?: string; name: string; email: string }, email: string) => ({ ...party, email }));
    const input = request({ saveEmail });
    await open(input);
    await press("Send 2 emails");
    await act(async () => root?.unmount());
    await open({ ...input });
    await type("To, Beta Ltd", "new@beta.acme.example");
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await press("Save to Beta Ltd and include");
    expect(ask).toHaveBeenCalledWith(expect.stringContaining("Have you checked Sent Items?"));
    expect(saveEmail).not.toHaveBeenCalled();
    expect(button("Send 0 emails")).toBeTruthy();
    ask.mockReturnValue(true);
    await press("Save to Beta Ltd and include");
    expect(saveEmail).toHaveBeenCalledTimes(1);
    expect(button("Send 1 email")).toBeTruthy();
  });

  it("more than 50 documents are refused before any PDF is made or record read", async () => {
    const input = request();
    const build = vi.fn(input.documents[0].pdf.build);
    const loadParties = vi.fn(input.loadParties);
    const many = (count: number) => Array.from({ length: count }, (_, n) => ({ ...input.documents[0], id: `${batch}-many-${n}`, reference: `INV-${n}`, pdf: { filename: `invoice-INV-${n}.pdf`, build } }));
    await open({ ...input, loadParties, documents: many(51) });
    expect(document.body.textContent).toContain("You can email 50 documents in one go and this would be 51. Untick 1");
    expect(build).not.toHaveBeenCalled();
    expect(loadParties).not.toHaveBeenCalled();
    await act(async () => root?.unmount());
    await open({ ...input, loadParties, documents: many(50) });
    expect(build).toHaveBeenCalledTimes(50);
  });

  it("while sending: closing asks, leaving the page warns, and cancel lets the current one finish", async () => {
    let finish!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => { finish = resolve; });
    await open(request());
    await press("Send 2 emails");
    expect(statuses()).toEqual(["sending", "queued", "skipped"]);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await press("Close");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await press("Cancel remaining");
    await act(async () => finish(accepted()));
    await settle();
    expect(statuses()).toEqual(["sent", "cancelled", "skipped"]);
    expect(posts).toHaveLength(1);
    await press(/^Close$/);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaving the screen while sending stops the ones that are left", async () => {
    let finish!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => { finish = resolve; });
    await open(request());
    await press("Send 2 emails");
    await act(async () => root?.unmount());
    root = null;
    finish(accepted());
    await settle();
    expect(posts).toHaveLength(1);
  });
});
