/**
 * Several invoices of one customer in one e-mail: the send box's side. Every PDF is posted in one request, on the Send click only; a second e-mail
 * holding an invoice that may already have gone is asked about first; and the box lists every PDF that goes. Mocks only: nothing is sent.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SendEmailForm, type SendEmailRequest, rememberSend, sendFromBox, unsettledSend } from "@/components/email/send-email-button";
import { openDocumentSend } from "@/lib/email/document-send";
import { resetEmailProviderConnected } from "@/lib/email/provider-connected";

const blob = (text: string) => new Blob([`%PDF-1.4 ${text}`]);
const entry = (n: number, make: () => Promise<Blob> = async () => blob(`${n}`)) => ({ recordId: `id-${n}`, pdf: { filename: `invoice-INV-${n}.pdf`, build: make } });
const several = (over: Partial<SendEmailRequest> = {}): SendEmailRequest => ({ kind: "invoice", templateKey: "invoice", to: "acc@customer.test", vars: {}, ...entry(1), also: [entry(2), entry(3)], ...over });
const fields = { to: "acc@customer.test", subject: "Invoices", body: "Hello", attach: true };
const accepted = () => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ status: "sent" }), { status: 200 }));

describe("Send posts every invoice in one request", () => {
  it("the first as before, the others in more_invoices, each with its own PDF", async () => {
    const fetcher = accepted();
    const onSent = vi.fn();
    expect(await sendFromBox(several({ onSent }), fields, "key-00000001", fetcher as unknown as typeof fetch)).toEqual({ kind: "sent" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ kind: "invoice", record_id: "id-1", attachment: { filename: "invoice-INV-1.pdf" } });
    expect(body.more_invoices.map((more: { record_id: string; attachment: { filename: string } }) => [more.record_id, more.attachment.filename])).toEqual([["id-2", "invoice-INV-2.pdf"], ["id-3", "invoice-INV-3.pdf"]]);
    expect(atob(body.more_invoices[1].attachment.content_base64)).toBe("%PDF-1.4 3");
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it("the PDFs go whatever the attach tick was: an e-mail that lists invoices never goes without them", async () => {
    const fetcher = accepted();
    await sendFromBox(several(), { ...fields, attach: false }, "key-00000002", fetcher as unknown as typeof fetch);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).more_invoices).toHaveLength(2);
  });

  it("one PDF that can't be made, or too much to fit, posts nothing", async () => {
    const fetcher = accepted();
    const onSent = vi.fn();
    const broken = several({ onSent, also: [entry(2), entry(3, async () => { throw new Error("PDF failed"); })] });
    expect(await sendFromBox(broken, fields, "key-00000003", fetcher as unknown as typeof fetch)).toEqual({ kind: "error", message: "PDF failed" });
    const heavy = several({ onSent, also: [entry(2, async () => new Blob([new Uint8Array(3 * 1024 * 1024)]))] });
    expect(await sendFromBox(heavy, fields, "key-00000004", fetcher as unknown as typeof fetch)).toMatchObject({ kind: "error", message: expect.stringMatching(/one email can hold 3 MB, so nothing was sent/) });
    expect(fetcher).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
  });

  it("one invoice is posted exactly as before", async () => {
    const fetcher = accepted();
    await sendFromBox(several({ also: undefined }), fields, "key-00000005", fetcher as unknown as typeof fetch);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).not.toHaveProperty("more_invoices");
  });
});

describe("an e-mail that may already have gone is asked about before any of its invoices goes again", () => {
  const set = (...numbers: number[]) => ({ kind: "invoice" as const, ...entry(numbers[0]), also: numbers.slice(1).map((n) => entry(n)) });

  it("the same invoices, in any order, are the same send; one of them alone still warns", () => {
    rememberSend(set(11, 12), "key-a", { kind: "uncertain", message: "" });
    expect(unsettledSend(set(12, 11))).toEqual({ key: "key-a", uncertain: true });
    expect(unsettledSend({ kind: "invoice", recordId: "id-12" })).toMatchObject({ uncertain: true });
    expect(unsettledSend(set(12, 13))).toMatchObject({ uncertain: true });
    expect(unsettledSend({ kind: "invoice", recordId: "id-13" })).toBeNull();
    expect(unsettledSend({ kind: "quote", recordId: "id-12" })).toBeNull();
    rememberSend(set(11, 12), "key-a", { kind: "sent" });
    expect(unsettledSend({ kind: "invoice", recordId: "id-12" })).toBeNull();
  });

  it("an invoice that may have gone on its own warns when it is one of several", () => {
    rememberSend({ kind: "invoice", recordId: "id-21" }, "key-b", { kind: "uncertain", message: "" });
    expect(unsettledSend(set(20, 21))).toMatchObject({ uncertain: true });
    rememberSend({ kind: "invoice", recordId: "id-21" }, "key-b", { kind: "sent" });
    expect(unsettledSend(set(20, 21))).toBeNull();
  });

  it("a refused send keeps its key for the same invoices only: other invoices are another e-mail", () => {
    rememberSend(set(31, 32), "key-c", { kind: "error", message: "Mailbox blocked" });
    expect(unsettledSend(set(31, 32))).toEqual({ key: "key-c", uncertain: false });
    expect(unsettledSend(set(31, 33))).toBeNull();
    expect(unsettledSend({ kind: "invoice", recordId: "id-31" })).toBeNull();
  });
});

describe("what the person sees and where it goes without a provider", () => {
  const form = (over: Record<string, unknown>) => renderToStaticMarkup(createElement(SendEmailForm, { to: "a@b.test", subject: "S", body: "B", attach: true, canAttach: false, sending: false, outcome: null, onTo: () => {}, onSubject: () => {}, onBody: () => {}, onAttach: () => {}, onSend: () => {}, onClose: () => {}, mailto: "mailto:", ...over } as Parameters<typeof SendEmailForm>[0]));

  it("the box lists every PDF, with no tick to leave them out", () => {
    const html = form({ allAttached: ["invoice-INV-1.pdf", "invoice-INV-2.pdf"] });
    expect(html).toContain("2 PDFs attached");
    expect(html).toContain("<li>invoice-INV-2.pdf</li>");
    expect(html).not.toContain('type="checkbox"');
    expect(form({ canAttach: true, pdfName: "invoice-INV-1.pdf" })).toContain('type="checkbox"');
  });

  it("no provider: the person's own mail app opens with the same wording, and nothing is posted", async () => {
    resetEmailProviderConnected();
    const mailApp = vi.fn(async () => {});
    const openBox = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ connected: false }), { status: 200 })));
    const { recordId, ...request } = several({ initial: { subject: "Invoices INV-1 and INV-2 from JR", body: "Total: £180.00" } });
    await openDocumentSend({ request: { ...request, recordId }, oneClick: false, demo: false, mailApp, openBox, closeBox: () => {} });
    expect(mailApp).toHaveBeenCalledWith("Invoices INV-1 and INV-2 from JR", "Total: £180.00");
    expect(openBox).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    resetEmailProviderConnected();
  });
});
