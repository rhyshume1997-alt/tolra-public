/**
 * PR 5: Clarify > Send from Tolra (lib/rfq-clarification.ts sendRfqClarificationInApp). The message goes as a reply on the RFQ's own
 * e-mail through /api/mail/reply only after the person clicks Send; then an outstanding RFQ moves to Awaiting clarification. Nothing is
 * moved when the send fails, and a status that can't be moved after a send is reported, never hidden.
 */
import { describe, expect, it, vi } from "vitest";

import { ClarifyOutcomeUnknown, inAppClarificationToast, loadReplyRecipients, parseRecipients, sendRfqClarificationInApp } from "@/lib/rfq-clarification";

const INBOUND = "7b0f4a3c-1d2e-4c5b-8f6a-123456789abc";
const reply = (status: number, body: unknown) => vi.fn(async (url: string, init: RequestInit) => {
  void url; void init;
  return new Response(JSON.stringify(body), { status });
});
const statusDb = (result: { data: unknown[] | null; error: unknown }) => {
  const calls: unknown[][] = [];
  const db = {
    from: (table: "rfqs") => ({
      update: (values: { status: string }) => ({
        eq: (column: string, value: string) => ({
          in: (inColumn: string, values2: string[]) => ({
            select: async (columns: string) => { calls.push([table, values, column, value, inColumn, values2, columns]); return result; },
          }),
        }),
      }),
    }),
  };
  return { db, calls };
};

describe("Clarify > Send from Tolra", () => {
  it("replies on the RFQ's e-mail with the person's text, then moves a New or Ready RFQ to Awaiting clarification", async () => {
    const fetch = reply(200, { status: "accepted", history_id: "h1" });
    const { db, calls } = statusDb({ data: [{ id: "r1" }], error: null });
    const out = await sendRfqClarificationInApp({ fetch, db }, { inboundEmailId: INBOUND, rfqId: "r1", body: "Which revision?", outstanding: true });
    expect(out).toEqual({ moved: true, statusFailed: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe("/api/mail/reply");
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ inboundEmailId: INBOUND, comment: "Which revision?" });
    expect(calls).toEqual([["rfqs", { status: "clarification" }, "id", "r1", "status", ["new", "ready"], "id"]]);
    expect(inAppClarificationToast(out)).toBe("Sent. The RFQ is now awaiting clarification.");
  });

  it("an unknown outcome throws the typed error (the dialog then hides the mail app) and moves nothing (ChatGPT on #769)", async () => {
    const { db, calls } = statusDb({ data: [{ id: "r1" }], error: null });
    const unknown = sendRfqClarificationInApp({ fetch: reply(502, { status: "unknown", error: "Outcome unknown — check Sent Items before retrying" }), db }, { inboundEmailId: INBOUND, rfqId: "r1", body: "x", outstanding: true });
    await expect(unknown).rejects.toBeInstanceOf(ClarifyOutcomeUnknown);
    await expect(sendRfqClarificationInApp({ fetch: reply(409, { status: "unknown", error: "Already sent or outcome unknown" }), db }, { inboundEmailId: INBOUND, rfqId: "r1", body: "x", outstanding: true })).rejects.toBeInstanceOf(ClarifyOutcomeUnknown);
    // A plain refusal is an ordinary error: the mail app stays available.
    const refused = sendRfqClarificationInApp({ fetch: reply(403, { error: "Recipient not allowed" }), db }, { inboundEmailId: INBOUND, rfqId: "r1", body: "x", outstanding: true });
    await expect(refused).rejects.toThrow("Recipient not allowed");
    await expect(refused).rejects.not.toBeInstanceOf(ClarifyOutcomeUnknown);
    expect(calls).toEqual([]);
  });

  it("a quoted RFQ, or one already awaiting, is not moved", async () => {
    const { db, calls } = statusDb({ data: [], error: null });
    expect(await sendRfqClarificationInApp({ fetch: reply(200, { status: "accepted" }), db }, { inboundEmailId: INBOUND, rfqId: "r1", body: "x", outstanding: false })).toEqual({ moved: false, statusFailed: false });
    expect(calls).toEqual([]);
    expect(await sendRfqClarificationInApp({ fetch: reply(200, { status: "accepted" }), db }, { inboundEmailId: INBOUND, rfqId: "r1", body: "x", outstanding: true })).toEqual({ moved: false, statusFailed: false });
  });

  it("a refused or uncertain send throws the server's words and moves nothing (office before p188 is told to use the mail app)", async () => {
    const { db, calls } = statusDb({ data: [{ id: "r1" }], error: null });
    await expect(sendRfqClarificationInApp({ fetch: reply(403, { error: "Only an admin can send from Tolra until the database update is applied. Use your mail app." }), db }, { inboundEmailId: INBOUND, rfqId: "r1", body: "x", outstanding: true }))
      .rejects.toThrow(/Use your mail app/);
    await expect(sendRfqClarificationInApp({ fetch: reply(502, { status: "unknown", error: "Outcome unknown — check Sent Items before retrying" }), db }, { inboundEmailId: INBOUND, rfqId: "r1", body: "x", outstanding: true }))
      .rejects.toThrow(/check Sent Items/);
    expect(calls).toEqual([]);
  });

  it("if the status can't be moved after the e-mail went, it says so (the e-mail is not sent again)", async () => {
    const fetch = reply(200, { status: "accepted" });
    const { db } = statusDb({ data: null, error: { code: "42501" } });
    const out = await sendRfqClarificationInApp({ fetch, db }, { inboundEmailId: INBOUND, rfqId: "r1", body: "x", outstanding: true });
    expect(out).toEqual({ moved: false, statusFailed: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(inAppClarificationToast(out)).toMatch(/couldn't be changed/);
  });
});

// Codex review #769: the dialog shows the real recipients, editable, and Send sends only those.
describe("the To box", () => {
  it("reads who the reply goes to from the server", async () => {
    const fetch = reply(200, { to: ["orders@acme.example"], subject: "Re: RFQ" });
    expect(await loadReplyRecipients(fetch, INBOUND)).toEqual({ to: ["orders@acme.example"], subject: "Re: RFQ" });
    expect(fetch.mock.calls[0][0]).toBe(`/api/mail/reply?inboundEmailId=${INBOUND}`);
    expect(fetch.mock.calls[0][1].method).toBe("GET");
    await expect(loadReplyRecipients(reply(403, { error: "Forbidden" }), INBOUND)).rejects.toThrow(/Forbidden/);
  });

  it("parses what the person typed, and refuses anything that isn't an address", () => {
    expect(parseRecipients("Orders@Acme.example; jo@acme.example,  orders@acme.example")).toEqual(["orders@acme.example", "jo@acme.example"]);
    expect(parseRecipients("")).toBeNull();
    expect(parseRecipients("orders@acme.example, not-an-address")).toBeNull();
    expect(parseRecipients("Jo <jo@acme.example>")).toBeNull();
  });

  it("Send posts exactly the shown recipients and the Subject box", async () => {
    const fetch = reply(200, { status: "accepted" });
    await sendRfqClarificationInApp({ fetch, db: null }, { inboundEmailId: INBOUND, rfqId: "r1", body: "Which revision?", outstanding: false, to: ["jo@acme.example"], subject: " Clarification on your RFQ " });
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ inboundEmailId: INBOUND, comment: "Which revision?", to: ["jo@acme.example"], subject: "Clarification on your RFQ" });
  });
});
