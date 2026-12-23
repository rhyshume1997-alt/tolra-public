/**
 * The rules for the ticked quotes together (lib/quotes/quote-bundle): which can be e-mailed or marked as sent, why the others can't, and the first
 * wording of an e-mail with several. Made-up quotes only.
 */
import { describe, expect, it } from "vitest";

import { quotePdfName } from "@/components/quotes/quote-email-queue";
import { fileNameMatches } from "@/lib/email/attachment-check";
import { MAX_QUOTES_TO_MARK, customersToEmail, datesToFix, leftOutText, pickForEmail, pickToMark, quoteLeftOut, quoteNotMarked, quotesEmailText } from "@/lib/quotes/quote-bundle";
import type { QuoteRow } from "@/lib/quotes/quote-model";
import type { QuoteStatus } from "@/lib/quote-status";

const TODAY = "2026-12-23";
const quote = (n: number, over: Partial<QuoteRow> = {}) => ({ id: `q${n}`, ref: `QUO-${n}`, customer: "Alpha Ltd", value: 100 * n, rawStatus: "draft" as QuoteStatus, validUntil: "2027-01-31", terms: "", date: `2026-12-0${n % 9 + 1}`, ...over }) as QuoteRow;
const refs = (rows: QuoteRow[]) => rows.map((row) => row.ref);

describe("which quotes can be e-mailed together", () => {
  it("a draft, a sent and an accepted one can; the ones Send refuses can't, with why", () => {
    for (const rawStatus of ["draft", "sent", "accepted"] as const) expect(quoteLeftOut(quote(1, { rawStatus }), TODAY), rawStatus).toBeNull();
    expect(quoteLeftOut(quote(1, { rawStatus: "superseded" }), TODAY)).toContain("replaced by a newer version");
    expect(quoteLeftOut(quote(1, { rawStatus: "rejected" }), TODAY)).toContain("rejected by the customer");
    expect(quoteLeftOut(quote(1, { value: 0 }), TODAY)).toContain("QUO-1 is £0.00");
    expect(quoteLeftOut(quote(1, { validUntil: "2026-12-22" }), TODAY)).toBe("It is only valid until 22/12/2026, which has passed. Edit the quote and set a new date first.");
  });

  it("an expired one is left for its own Send, which asks about the date; its last day still counts, and an accepted one never expires", () => {
    expect(quoteLeftOut(quote(1, { rawStatus: "sent", validUntil: "2026-12-22" }), TODAY)).toContain("It expired on 22/12/2026. Send it on its own");
    expect(quoteLeftOut(quote(1, { rawStatus: "sent", validUntil: TODAY }), TODAY)).toBeNull();
    expect(quoteLeftOut(quote(1, { rawStatus: "accepted", validUntil: "2020-01-01" }), TODAY)).toBeNull();
  });

  it("one customer's go together, oldest first, and the ones left out are named once", () => {
    const pick = pickForEmail([quote(3), quote(1), quote(2, { customer: " alpha ltd ", value: 0 }), quote(4, { customer: "Beta Ltd", rawStatus: "rejected" })], TODAY);
    expect(pick.ok && refs(pick.quotes)).toEqual(["QUO-1", "QUO-3"]);
    expect(pick.ok && leftOutText(pick.leftOut)).toBe("Left out. QUO-2 is £0.00, so it can't be sent. Add prices to its lines first. QUO-4 was rejected by the customer, so it can't be sent again. Make a new quote instead.");
  });

  it("two customers never share an e-mail; one that can't go doesn't count as a customer", () => {
    const two = [quote(1), quote(2, { customer: "Beta Ltd" })];
    expect(customersToEmail(two, TODAY)).toBe(2);
    expect(pickForEmail(two, TODAY)).toMatchObject({ ok: false, reason: expect.stringContaining("2 different customers") });
    expect(customersToEmail([quote(1), quote(2, { customer: "Beta Ltd", rawStatus: "superseded" })], TODAY)).toBe(1);
  });

  it("nothing ticked, nothing that can go, and more than one e-mail holds are said", () => {
    expect(pickForEmail([], TODAY)).toEqual({ ok: false, reason: "Tick at least one quote first" });
    expect(pickForEmail([quote(1, { rawStatus: "rejected" })], TODAY)).toMatchObject({ ok: false, reason: expect.stringContaining("None of the ticked quotes can be emailed. Left out. QUO-1 was rejected") });
    expect(pickForEmail(Array.from({ length: 21 }, (_, n) => quote(n + 1)), TODAY)).toMatchObject({ ok: false, reason: expect.stringContaining("Untick 1, then send it in a second email.") });
  });

  it("a PDF is named after its quote, a newer version's too, so the send route accepts it", () => {
    expect(quotePdfName({ ref: "QUO-1 v2" })).toBe("quote-QUO-1-v2.pdf");
    expect(fileNameMatches(quotePdfName({ ref: "QUO-1 v2" }), ["QUO-1 v2"])).toBe(true);
  });
});

describe("which quotes can be marked as sent", () => {
  it("only drafts that Send would let go", () => {
    expect(quoteNotMarked(quote(1), TODAY)).toBeNull();
    expect(quoteNotMarked(quote(1, { validUntil: "" }), TODAY)).toBeNull();
    for (const over of [{ rawStatus: "sent" }, { rawStatus: "accepted" }, { rawStatus: "rejected" }, { rawStatus: "superseded" }, { value: 0 }, { validUntil: "2026-12-22" }] as Partial<QuoteRow>[]) expect(quoteNotMarked(quote(1, over), TODAY), JSON.stringify(over)).toBeTruthy();
  });

  it("any number of customers, the rest named; none, or too many, are refused", () => {
    const pick = pickToMark([quote(2), quote(1, { customer: "Beta Ltd" }), quote(3, { rawStatus: "sent" })], TODAY);
    expect(pick.ok && refs(pick.quotes)).toEqual(["QUO-1", "QUO-2"]);
    expect(pick.ok && leftOutText(pick.leftOut)).toBe("Left out. QUO-3: It is already marked as sent.");
    expect(pickToMark([quote(3, { rawStatus: "accepted" })], TODAY)).toMatchObject({ ok: false, reason: expect.stringContaining("already accepted") });
    expect(pickToMark(Array.from({ length: MAX_QUOTES_TO_MARK + 2 }, (_, n) => quote(n + 1)), TODAY)).toMatchObject({ ok: false, reason: expect.stringContaining("Untick 2") });
  });

  it("the date a draft without one gets: its own terms first, then the company's", () => {
    const quotes = [quote(1, { validUntil: "" }), quote(2, { validUntil: "", terms: "Valid for 7 days" }), quote(3), quote(4, { rawStatus: "sent", validUntil: "" })];
    expect(datesToFix(quotes, "Valid for 14 days", TODAY)).toBe("QUO-1 until 06/01/2027 and QUO-2 until 30/12/2026");
    expect(datesToFix([quote(3)], "Valid for 14 days", TODAY)).toBeNull();
  });
});

describe("the wording for several", () => {
  it("names each quote with its price and last day, and never adds them up", () => {
    const { subject, body } = quotesEmailText([quote(1), quote(2, { validUntil: "" })], "Practice Shop");
    expect(subject).toBe("Quotes QUO-1 and QUO-2 from Practice Shop");
    expect(body).toContain("Hi Alpha Ltd\n\nPlease find attached 2 quotes\n\nQUO-1: £100.00, valid until 31/01/2027\nQUO-2: £200.00\n\n");
    expect(body).not.toContain("300.00");
    expect(quotesEmailText(Array.from({ length: 20 }, (_, n) => quote(n + 100)), "Practice Shop").subject).toBe("20 quotes from Practice Shop");
  });
});
