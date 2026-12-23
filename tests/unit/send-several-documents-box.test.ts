// @vitest-environment jsdom
/**
 * Several quotes, delivery notes, sales orders or purchase orders in one e-mail: the browser's side. The send box and the review queue post them in the
 * field of their own kind, only on the person's click; every document of a sent e-mail is recorded, an unclear one is asked about again, and the
 * supplier's address is never saved from here. fetch is a mock: nothing is sent.
 */
import { act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null }));

import { type BulkSendRequest, BulkSendQueueDialog } from "@/components/email/bulk-send-queue-dialog";
import { type SendEmailRequest, sendFromBox } from "@/components/email/send-email-button";

const KINDS = [["quote", "more_quotes", "customer"], ["delivery_note", "more_delivery_notes", "customer"], ["sales_order", "more_sales_orders", "customer"], ["purchase_order", "more_purchase_orders", "supplier"]] as const;
const FIELDS = KINDS.map(([, field]) => field);
type Body = Record<string, unknown> & { record_id: string; to: string[]; attachment: { filename: string } };
let posts: Body[] = [];
let answer: () => Response;
let root: Root | null = null;
let batch = 0;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  batch += 1;
  posts = [];
  answer = () => new Response(JSON.stringify({ status: "sent", provider: "microsoft" }), { status: 200 });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => { posts.push(JSON.parse(String(init?.body)) as Body); return answer(); }));
});
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const build = (size = 12) => async () => ({ size, arrayBuffer: async () => new TextEncoder().encode("%PDF-1.4").buffer }) as unknown as Blob;
const settle = async () => { for (let turn = 0; turn < 8; turn++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
const button = (label: string | RegExp) => [...document.querySelectorAll("button")].find((entry) => (typeof label === "string" ? entry.textContent === label : label.test(entry.textContent ?? "")));
const press = async (label: string) => { expect(button(label), label).toBeTruthy(); await act(async () => button(label)!.click()); await settle(); };
async function open(request: BulkSendRequest<string>) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(BulkSendQueueDialog<string>, { request, onClose: () => {} })));
  await settle();
}

describe.each(KINDS)("%s", (kind, field, party) => {
  const file = kind.replace("_", "-");
  const docId = (n: number) => `${kind}-${batch}-${n}`;
  const queue = (over: Partial<BulkSendRequest<string>> = {}): BulkSendRequest<string> => ({
    kind, party,
    documents: ([[1, "Alpha Ltd"], [2, "Beta Ltd"], [3, "Alpha Ltd"]] as const).map(([n, partyName]) => ({ id: docId(n), reference: `D-${n}`, partyName, record: `D-${n}`, pdf: { filename: `${file}-D-${n}.pdf`, build: build() } })),
    loadParties: async () => [{ id: "a", name: "Alpha Ltd", email: "a@acme.example" }, { id: "b", name: "Beta Ltd", email: "" }],
    compose: (records) => ({ subject: records.join(", "), body: "Attached" }),
    recordSent: async (ids) => ({ confirmed: ids }),
    ...over,
  });
  const box = (over: Partial<SendEmailRequest> = {}): SendEmailRequest => {
    const entry = (n: number) => ({ recordId: docId(n), pdf: { filename: `${file}-D-${n}.pdf`, build: build() } });
    return { kind, templateKey: "quote", vars: {}, to: "a@acme.example", ...entry(1), also: [entry(2)], ...over };
  };
  const fields = { to: "a@acme.example", subject: "S", body: "B", attach: true };

  it("the queue posts nothing until Send, then one e-mail for the party with the others in the kind's own field; each is recorded", async () => {
    const recordSent = vi.fn(async (ids: string[]) => ({ confirmed: ids }));
    const onRecorded = vi.fn();
    await open(queue({ recordSent, onRecorded }));
    expect(posts).toEqual([]);
    expect(recordSent).not.toHaveBeenCalled();
    await press("Send 1 email");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ kind, record_id: docId(1), to: ["a@acme.example"], attachment: { filename: `${file}-D-1.pdf` }, [field]: [{ record_id: docId(3), attachment: { filename: `${file}-D-3.pdf` } }] });
    for (const other of [...FIELDS.filter((name) => name !== field), "more_invoices"]) expect(posts[0]).not.toHaveProperty(other);
    expect(recordSent.mock.calls.map(([ids]) => ids)).toEqual([[docId(1), docId(3)]]);
    expect(onRecorded.mock.calls.map(([ids]) => ids)).toEqual([[docId(1), docId(3)]]);
  });

  it("after an unclear answer nothing is recorded, and the next review leaves it out until the person confirms", async () => {
    answer = () => new Response(JSON.stringify({ status: "failed", error: "?", held: true }), { status: 502 });
    const recordSent = vi.fn(async (ids: string[]) => ({ confirmed: ids }));
    await open(queue({ recordSent }));
    await press("Send 1 email");
    expect(recordSent).not.toHaveBeenCalled();
    await act(async () => root?.unmount());
    await open(queue());
    expect(button("Send 0 emails")?.disabled).toBe(true);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const tick = document.querySelector<HTMLInputElement>('input[aria-label="Include the email to Alpha Ltd"]')!;
    await act(async () => tick.click());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(button("Send 0 emails")).toBeTruthy();
    confirm.mockReturnValue(true);
    await act(async () => tick.click());
    expect(button("Send 1 email")).toBeTruthy();
    expect(posts).toHaveLength(1);
  });

  it("the address can be saved from here for a customer, never for a supplier", async () => {
    const saveEmail = vi.fn(async (record: { id?: string; name: string; email: string }, email: string) => ({ ...record, email }));
    await open(queue({ saveEmail }));
    const input = document.querySelector<HTMLInputElement>('input[aria-label="To, Beta Ltd"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "b@acme.example"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    if (party === "customer") expect(button("Save to Beta Ltd and include")).toBeTruthy();
    else {
      expect(button(/^Save to/)).toBeUndefined();
      expect(document.body.textContent).toContain("save it on the Suppliers page");
    }
    expect(saveEmail).not.toHaveBeenCalled();
  });

  it("the send box posts the same field; too big, or with a cert pack, posts nothing", async () => {
    expect(await sendFromBox(box(), fields, "key-00000001")).toMatchObject({ kind: "sent" });
    expect(posts[0][field]).toMatchObject([{ record_id: docId(2) }]);
    const heavy = box({ also: [{ recordId: docId(2), pdf: { filename: `${file}-D-2.pdf`, build: build(3 * 1024 * 1024) } }] });
    expect(await sendFromBox(heavy, fields, "key-00000002")).toMatchObject({ kind: "error", message: expect.stringContaining(`Untick some of the ${kind.replace("_", " ")}s`) });
    expect(await sendFromBox(box({ pack: { label: "Pack", pdfs: [], jobCerts: true } }), fields, "key-00000003")).toMatchObject({ kind: "error", message: expect.stringMatching(/one delivery note at a time/) });
    expect(posts).toHaveLength(1);
  });
});

it("credit notes still go one to an e-mail", async () => {
  const pdf = { filename: "credit-note-CN-1.pdf", build: build() };
  expect(await sendFromBox({ kind: "credit_note", recordId: "c-1", templateKey: "invoice", vars: {}, to: "a@acme.example", pdf, also: [{ recordId: "c-2", pdf }] }, { to: "a@acme.example", subject: "S", body: "B", attach: true }, "key-00000004")).toMatchObject({ kind: "error" });
  expect(posts).toEqual([]);
});
