/**
 * BOUNDARY (module 3, Quotes): which quotes the customer has answered (lib/quotes/replied) and the rule for chasing one. Inputs: made-up
 * quotes and e-mails, and a database that can be slow or fail. Output: pass / fail only. Must not change: any error finds none.
 */
import { describe, expect, it } from "vitest";

import { readQuoteReplies, repliedAmong, repliedQuoteIds } from "@/lib/quotes/replied";
import { quoteFollowupVerdict } from "@/lib/email/quote-followup/rules";
import { FakeDb } from "../support/fake-db";

const quotes = [{ id: "q1", sentAt: "2026-11-30T10:00:00Z" }, { id: "q2", sentAt: "2026-11-30T10:00:00Z" }, { id: "q3", sentAt: "2026-12-05T10:00:00Z" }];

describe("quotes the customer has replied to", () => {
  it("a linked e-mail received after the quote was sent counts; earlier, unlinked, or a bounce does not", async () => {
    const db = new FakeDb({ inbound_emails: [
      { linked_quote_id: "q1", received_at: "2026-12-03T09:00:00Z", kind: "reply" },
      { linked_quote_id: "q3", received_at: "2026-12-01T09:00:00Z", kind: "reply" }, // before it was sent
      { linked_quote_id: "q2", received_at: "2026-12-03T09:00:00Z", kind: "bounce" },
      { linked_quote_id: null, received_at: "2026-12-03T09:00:00Z", kind: "reply" },
    ] });
    expect([...(await repliedQuoteIds(db as never, quotes))]).toEqual(["q1"]);
  });
  it("a failed read finds none, so the strip behaves as before", async () => {
    const db = { from: () => { throw new Error("down"); } };
    expect((await repliedQuoteIds(db as never, quotes)).size).toBe(0);
  });

  /** A database whose two answers are given by hand; `asked` is what has been asked for so far. */
  const slowDb = () => {
    const asked: string[] = [];
    const answers: Record<string, { give: (answer: unknown) => void; fail: (error: Error) => void }> = {};
    const from = (table: string) => {
      const query: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => { asked.push(table); return new Promise((give, fail) => { answers[table] = { give, fail }; }).then(ok, bad); },
      };
      for (const step of ["select", "not", "order", "limit", "eq"]) query[step] = () => query;
      return query;
    };
    return { db: { from } as never, asked, answers };
  };
  const tick = () => new Promise((done) => setTimeout(done, 0));
  const mail = { linked_quote_id: "q1", received_at: "2026-12-03T09:00:00Z", kind: "reply" };
  const link = { record_id: "q2", inbound_emails: { received_at: "2026-12-04T09:00:00Z", kind: null } };

  it("the two reads run side by side: the second is asked before the first has answered, and either may answer first", async () => {
    const { db, asked, answers } = slowDb();
    const replies = readQuoteReplies(db);
    await tick();
    expect(asked).toEqual(["inbound_emails", "inbound_email_record_links"]);
    answers.inbound_email_record_links.give({ data: [link, { record_id: "q3", inbound_emails: [{ received_at: "2026-12-06T09:00:00Z", kind: "reply" }] }, { record_id: "q9", inbound_emails: null }], error: null });
    answers.inbound_emails.give({ data: [mail], error: null });
    expect([...repliedAmong(await replies, quotes)]).toEqual(["q1", "q2", "q3"]);
  });

  it("without the links table only the e-mails' own links count; without the e-mails, or when a read breaks off, none is found", async () => {
    const missing = { data: null, error: { code: "42P01", message: "no such table" } };
    const answered = async (emails: unknown, links: unknown) => {
      const { db, answers } = slowDb();
      const found = repliedQuoteIds(db, quotes);
      await tick();
      for (const [table, answer] of [["inbound_emails", emails], ["inbound_email_record_links", links]] as const) if (answer instanceof Error) answers[table].fail(answer); else answers[table].give(answer);
      return [...(await found)];
    };
    expect(await answered({ data: [mail], error: null }, { data: [link], error: null })).toEqual(["q1", "q2"]);
    expect(await answered({ data: [mail], error: null }, missing)).toEqual(["q1"]);
    expect(await answered(missing, { data: [link], error: null })).toEqual([]);
    expect(await answered({ data: [mail], error: null }, new Error("offline"))).toEqual([]);
    expect(await answered(new Error("offline"), { data: [link], error: null })).toEqual([]);
  });

  it("nothing is asked when no quote has been sent", async () => {
    const { db, asked } = slowDb();
    expect((await repliedQuoteIds(db, [{ id: "q1" }, { id: "q2", sentAt: "not a date" }, { sentAt: "2026-11-30T10:00:00Z" }])).size).toBe(0);
    expect(asked).toEqual([]);
  });
});

describe("quote follow-up rule", () => {
  const base = { today: "2026-12-09", afterDays: 7, undelivered: false, repliedAfterSent: false, alreadyDrafted: false };
  const q = { status: "sent", valid_until: "2027-01-31", sent_at: "2026-11-30T10:00:00Z" };
  it("ok after 7 days; every stop reason is refused", () => {
    expect(quoteFollowupVerdict(q, base)).toBe("ok");
    expect(quoteFollowupVerdict({ ...q, status: "accepted" }, base)).toBe("decided");
    expect(quoteFollowupVerdict({ ...q, status: "rejected" }, base)).toBe("decided");
    expect(quoteFollowupVerdict({ ...q, valid_until: "2026-12-05" }, base)).toBe("expired");
    expect(quoteFollowupVerdict(q, { ...base, undelivered: true })).toBe("undelivered");
    expect(quoteFollowupVerdict(q, { ...base, repliedAfterSent: true })).toBe("replied");
    expect(quoteFollowupVerdict(q, { ...base, alreadyDrafted: true })).toBe("already_drafted");
    expect(quoteFollowupVerdict({ ...q, sent_at: "2026-12-05T10:00:00Z" }, base)).toBe("not_due");
    expect(quoteFollowupVerdict({ ...q, status: "draft" }, base)).toBe("not_sent");
  });
});
