/**
 * PR 16 (Track B): a draft quote with no valid-until date shows (and prints) today + the company's validity days, and the date is
 * saved on the quote only when it is sent (the "draft -> sent" update), never when the send box opens. Pins lib/quote-status
 * shownValidUntil and the quotes page's use of it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { dateForSendAsk, sendValidUntil, shownValidUntil, termsValidityDays, withSendDate } from "@/lib/quote-status";

const page = readFileSync("app/(dashboard)/quotes/page.tsx", "utf8");

describe("shownValidUntil", () => {
  it("a quote's own date is shown as it is", () => {
    for (const status of ["draft", "sent", "accepted", "rejected"]) {
      expect(shownValidUntil(status, "2027-01-31", "2026-12-07", "Valid for 14 days")).toEqual({ date: "2027-01-31", provisional: false });
    }
  });
  it("a draft with none shows today + the company's validity days, provisional", () => {
    expect(shownValidUntil("draft", "", "2026-12-07", "Valid for 14 days")).toEqual({ date: "2026-12-21", provisional: true });
    expect(shownValidUntil("draft", null, "2026-12-07", null)).toEqual({ date: "2027-01-06", provisional: true });
    // Across a month end, from whatever day it is looked at.
    expect(shownValidUntil("draft", undefined, "2027-01-20", "Valid for 30 days")).toEqual({ date: "2027-02-19", provisional: true });
  });
  it("a sent or decided quote with no date gets none invented", () => {
    for (const status of ["sent", "accepted", "rejected", "superseded"]) expect(shownValidUntil(status, "", "2026-12-07", null)).toEqual({ date: "", provisional: false });
  });
});

describe("which terms give the date: the quote's own first, then the company's, then 30 days", () => {
  it("termsValidityDays reads 'Valid for N days' from any terms, null when they don't say", () => {
    expect(termsValidityDays("Valid for 14 days. Payment 30 days net.")).toBe(14);
    expect(termsValidityDays("valid 7 day")).toBe(7);
    for (const terms of ["Payment 30 days net", "", null, undefined, "Valid for 0 days", "Valid for 999 days"]) expect(termsValidityDays(terms)).toBeNull();
  });
  it("a draft's date uses its own terms when they state days, else the company's default, else 30", () => {
    expect(shownValidUntil("draft", "", "2026-12-07", "Valid for 30 days", "Valid for 14 days")).toEqual({ date: "2026-12-21", provisional: true });
    expect(shownValidUntil("draft", "", "2026-12-07", "Valid for 10 days", "Payment on receipt")).toEqual({ date: "2026-12-17", provisional: true });
    expect(shownValidUntil("draft", "", "2026-12-07", "Valid for 10 days", "")).toEqual({ date: "2026-12-17", provisional: true });
    expect(shownValidUntil("draft", "", "2026-12-07", null, null)).toEqual({ date: "2027-01-06", provisional: true });
  });
  it("sendValidUntil: a date only for a draft that has none", () => {
    expect(sendValidUntil({ rawStatus: "draft", validUntil: "", terms: "Valid for 14 days" }, "Valid for 30 days", "2026-12-07")).toBe("2026-12-21");
    expect(sendValidUntil({ rawStatus: "draft", validUntil: "2027-02-01" }, "Valid for 30 days", "2026-12-07")).toBeNull();
    expect(sendValidUntil({ rawStatus: "sent", validUntil: "" }, "Valid for 30 days", "2026-12-07")).toBeNull();
  });
});

describe("the date the Send question names", () => {
  const draft = { rawStatus: "draft", validUntil: "", terms: "" };
  it("comes from the company's details as loaded now, not a page copy: a company with 'Valid for 14 days' is not told 30", async () => {
    const told: string[] = [];
    expect(await dateForSendAsk(draft, "2026-12-07", async () => ({ defaultQuoteTerms: "Valid for 14 days" }), (m) => told.push(m))).toBe("2026-12-21");
    expect(told).toEqual([]);
  });
  it("details that can't be loaded: the person is told, and no question is asked (undefined)", async () => {
    const told: string[] = [];
    expect(await dateForSendAsk(draft, "2026-12-07", async () => { throw new Error("offline"); }, (m) => told.push(m))).toBeUndefined();
    expect(told).toHaveLength(1);
  });
  it("a quote that needs no date asks for none (null), without loading anything for it to matter", async () => {
    expect(await dateForSendAsk({ rawStatus: "draft", validUntil: "2027-02-01" }, "2026-12-07", async () => ({ defaultQuoteTerms: "Valid for 14 days" }), () => undefined)).toBeNull();
  });
});

describe("Send refuses a date that is no longer the one the person was shown", () => {
  const draft = { rawStatus: "draft", validUntil: "", terms: "", ref: "QUO-1" };
  it("the same day and terms: the asked date is fixed on the quote", () => {
    expect(withSendDate(draft, "2026-12-21", "Valid for 14 days", "2026-12-07")).toEqual({ ...draft, validUntil: "2026-12-21", fixValidUntil: "2026-12-21" });
  });
  it("the day changed while the box was open: nothing is sent", () => {
    const result = withSendDate(draft, "2026-12-21", "Valid for 14 days", "2026-12-08");
    expect(result).toHaveProperty("error");
    expect(withSendDate(draft, "2026-12-21", "Valid for 30 days", "2026-12-07")).toHaveProperty("error"); // the terms changed
  });
  it("nothing was asked (the quote has its own date, or isn't a draft): the quote goes unchanged", () => {
    const own = { rawStatus: "draft", validUntil: "2027-02-01" };
    expect(withSendDate(own, null, "Valid for 14 days", "2026-12-07")).toBe(own);
    const sent = { rawStatus: "sent", validUntil: "" };
    expect(withSendDate(sent, "2026-12-21", "Valid for 14 days", "2026-12-07")).toBe(sent);
  });
  it("the page uses both: the question's date from dateForSendAsk (fresh company profile), Send's from withSendDate, a refusal throws", () => {
    expect(page).toContain("await dateForSendAsk(quote, toDateInput(new Date()), requireCompanyProfile, toast.error)");
    expect(page).toContain("const dated = withSendDate(quote, validUntil, profile.defaultQuoteTerms, toDateInput(new Date()));");
    expect(page).toContain('if ("error" in dated) throw new ValidationError(dated.error);');
    expect(page).not.toContain("company?.defaultQuoteTerms)) : null");
  });
});

describe("quotes page: shown on the draft, fixed at send", () => {
  it("the list, the card and the details show the date through ShownValidUntil", () => {
    expect(page.match(/<ShownValidUntil quote=\{/g)).toHaveLength(3);
    expect(readFileSync("components/quotes/shown-valid-until.tsx", "utf8")).toContain("(if sent today)");
  });
  it("the PDF prints the same date", () => {
    expect(page).toContain("shownValidUntil(quote.rawStatus, quote.validUntil, toDateInput(new Date()), profile.defaultQuoteTerms, quote.terms).date");
  });
  it("opening the send box saves no date; only the move to Sent does, and only if the quote still has none", () => {
    expect(page).not.toContain("{ valid_until: validUntil }");
    expect(page).toContain("quote = await freshDraft(quote);");
    expect(page).toContain("const fix = quote.rawStatus === \"draft\" && quote.fixValidUntil ? quote.fixValidUntil : null;");
    expect(page).toContain("update({ status: \"sent\", sent_at: nowIso(), ...(fix ? { valid_until: fix } : {}) })");
    expect(page).toContain("fix ? update.is(\"valid_until\", null) : update");
    // The move to Sent runs only from the send box's onSent (after the provider accepted it) or "I've sent it" (no provider).
    // `false`: recorded outside run(), so a sent e-mail is never left unrecorded (PR 4 review fix).
    expect(page).toContain("onSent: () => void confirmQuoteSent(ready, false)");
    expect(page.match(/valid_until: fix/g)).toHaveLength(1);
  });
});

describe("ShownValidUntil", () => {
  it("renders the provisional date with its note, the quote's own date plainly, and the empty text otherwise", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ShownValidUntil } = await import("@/components/quotes/shown-valid-until");
    const html = (quote: { rawStatus: string; validUntil: string; terms?: string }) => renderToStaticMarkup(createElement(ShownValidUntil, { quote, terms: "Valid for 30 days", empty: "No expiry date" }));
    expect(html({ rawStatus: "draft", validUntil: "" })).toContain("(if sent today)");
    expect(html({ rawStatus: "sent", validUntil: "2027-01-31" })).not.toContain("(if sent today)");
    expect(html({ rawStatus: "sent", validUntil: "" })).toBe("No expiry date");
    // The quote's own terms decide the date shown (here 14 days from today, not the company's 30).
    const { fmtDate, toDateInput } = await import("@/lib/dates");
    const { defaultValidUntil } = await import("@/lib/quote-status");
    expect(html({ rawStatus: "draft", validUntil: "", terms: "Valid for 14 days" })).toContain(fmtDate(defaultValidUntil(toDateInput(new Date()), 14)));
  });
});
