/**
 * BOUNDARY: unit tests for the quote follow-up strip (lib/quote-followup.ts, components/quotes/quote-followup-strip.tsx). Exact 7-day
 * boundaries for "awaiting reply" and "expiring", excluded statuses (draft, accepted, rejected, expired, superseded), missing sentAt /
 * validUntil handling, pence totals (a quote in both lists counted once), and the strip rendering nothing when there is nothing to chase.
 * Pure; no client, no queries.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const user = vi.hoisted(() => ({ activeRole: "office" as string, hiddenSections: [] as string[] }));
vi.mock("@/lib/use-user", () => ({ useUser: () => user }));

import { QuoteFollowupStrip, QuoteFollowupView } from "@/components/quotes/quote-followup-strip";
import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { type FollowUpQuote, quoteFollowUp } from "@/lib/quote-followup";
import { effectiveQuoteStatus, type QuoteStatus } from "@/lib/quote-status";

const TODAY = "2026-12-04";
const day = (offset: number) => new Date(Date.UTC(2026, 11, 4 + offset)).toISOString().slice(0, 10);
let n = 0;
/** A quote as the page maps it: `status` is effectiveQuoteStatus of the stored status, as in the real row mapper. */
const quote = (over: Partial<FollowUpQuote> & { stored?: QuoteStatus } = {}): FollowUpQuote => {
  const rawStatus = over.stored ?? over.rawStatus ?? "sent";
  const validUntil = over.validUntil ?? day(30);
  return { id: `q${++n}`, ref: `QUO-${n}`, customer: "Acme", value: 100, rawStatus, status: effectiveQuoteStatus(rawStatus, validUntil, TODAY), validUntil, sentAt: `${day(-1)}T10:00:00Z`, date: `${day(-2)}T09:00:00Z`, ...over };
};

describe("staleSent (awaiting reply > 7 days)", () => {
  it.each([[6, false], [7, true], [8, true], [30, true]])("sent %s days ago -> %s", (ago, listed) => {
    const result = quoteFollowUp([quote({ sentAt: `${day(-ago)}T12:00:00Z` })], TODAY);
    expect(result.staleSent.length === 1).toBe(listed);
    if (listed) expect(result.staleSent[0].days).toBe(ago);
  });

  it("uses the UK calendar date of sentAt (23:30 UTC in summer is the next day in London)", () => {
    // 2026-11-26T23:30Z is 26 Nov in London (GMT in winter): 8 days. A BST example: sent 2026-07-01T23:30Z is 2 Jul in London.
    expect(quoteFollowUp([quote({ sentAt: "2026-11-26T23:30:00Z" })], TODAY).staleSent[0].days).toBe(8);
    expect(quoteFollowUp([quote({ sentAt: "2026-07-01T23:30:00Z", validUntil: "2026-07-20", status: "sent" })], "2026-07-09").staleSent[0].days).toBe(7);
  });

  it("falls back to the created date when sentAt is missing, and skips a quote with neither", () => {
    expect(quoteFollowUp([quote({ sentAt: undefined, date: `${day(-9)}T09:00:00Z` })], TODAY).staleSent[0].days).toBe(9);
    expect(quoteFollowUp([quote({ sentAt: undefined, date: undefined })], TODAY).staleSent).toEqual([]);
    expect(quoteFollowUp([quote({ sentAt: "garbage", date: undefined })], TODAY).staleSent).toEqual([]);
  });
});

describe("expiringSoon (valid until within 7 days)", () => {
  it.each([[-1, false], [0, true], [1, true], [7, true], [8, false]])("valid until today%+d -> %s", (offset, listed) => {
    const result = quoteFollowUp([quote({ validUntil: day(offset) })], TODAY);
    expect(result.expiringSoon.length === 1).toBe(listed);
    if (listed) expect(result.expiringSoon[0].days).toBe(offset);
  });

  it("skips a quote with no valid-until date", () => {
    expect(quoteFollowUp([quote({ validUntil: "" })], TODAY).expiringSoon).toEqual([]);
  });
});

describe("excluded statuses", () => {
  it.each(["draft", "accepted", "rejected", "superseded"] as QuoteStatus[])("%s is never listed", (stored) => {
    const result = quoteFollowUp([quote({ stored, sentAt: `${day(-20)}T10:00:00Z`, validUntil: day(2) })], TODAY);
    expect(result.staleSent).toEqual([]);
    expect(result.expiringSoon).toEqual([]);
  });

  it("an expired sent quote (valid until yesterday) is never listed", () => {
    const q = quote({ sentAt: `${day(-20)}T10:00:00Z`, validUntil: day(-1) });
    expect(q.status).toBe("expired");
    expect(quoteFollowUp([q], TODAY)).toMatchObject({ staleSent: [], expiringSoon: [], totalCount: 0 });
  });
});

describe("pence totals", () => {
  it("sums in pence and counts a quote in both lists once", () => {
    const both = quote({ value: 0.1, sentAt: `${day(-10)}T10:00:00Z`, validUntil: day(3) });
    const stale = quote({ value: 0.2, sentAt: `${day(-8)}T10:00:00Z` });
    const expiring = quote({ value: 1234.565, validUntil: day(0) });
    const result = quoteFollowUp([both, stale, expiring, quote({ stored: "accepted", value: 999 })], TODAY);
    expect(result.staleValuePence).toBe(30);
    expect(result.expiringValuePence).toBe(123467);
    expect(result.totalCount).toBe(3);
    expect(result.totalValuePence).toBe(123487);
    expect(result.staleSent.map((i) => i.quote.ref)).toEqual([both.ref, stale.ref]);
    expect(result.expiringSoon.map((i) => i.quote.ref)).toEqual([expiring.ref, both.ref]);
  });
});

describe("QuoteFollowupStrip", () => {
  const render = (rows: FollowUpQuote[] | null) => renderToStaticMarkup(createElement(QuoteFollowupStrip, { rows, today: TODAY }));

  it("renders nothing when nothing needs chasing, while loading/failed, or for other roles", () => {
    user.activeRole = "office";
    expect(render([quote()])).toBe("");
    expect(render([])).toBe("");
    expect(render(null)).toBe("");
    const due = [quote({ validUntil: day(2) })];
    expect(render(due)).toContain("Expiring within 7 days: 1");
    for (const role of ["workshop", "viewer", ""]) {
      user.activeRole = role;
      expect(render(due)).toBe("");
    }
    user.activeRole = "admin";
    user.hiddenSections = ["quotes"];
    expect(render(due)).toBe("");
    user.hiddenSections = [];
  });

  it("shows only the pills with quotes, and the chosen pill's list", () => {
    const result = quoteFollowUp([quote({ sentAt: `${day(-9)}T10:00:00Z`, ref: "QUO-OLD" })], TODAY);
    const props = { result, truncated: false, onToggle: () => undefined, onDismiss: () => undefined };
    const closed = renderToStaticMarkup(createElement(QuoteFollowupView, { ...props, open: null }));
    expect(closed).toContain("Awaiting reply 7+ days: 1 · £100.00");
    expect(closed).not.toContain("followup-expiring");
    expect(closed).not.toContain("followup-list");
    const open = renderToStaticMarkup(createElement(QuoteFollowupView, { ...props, open: "stale" }));
    expect(open).toContain("QUO-OLD");
    expect(open).toContain("sent 9 days ago");
    // Truncation still warns when totalRows hit the list cap even after archived quotes were filtered out.
    const withCap = renderToStaticMarkup(createElement(QuoteFollowupStrip, { rows: [quote({ sentAt: `${day(-9)}T10:00:00Z` })], totalRows: MAX_LIST_ROWS, today: TODAY }));
    expect(withCap).toContain("May be incomplete");
  });
});
