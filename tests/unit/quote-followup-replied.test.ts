import { describe, expect, it } from "vitest";

import { repliedQuoteIds } from "@/lib/quotes/replied";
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
