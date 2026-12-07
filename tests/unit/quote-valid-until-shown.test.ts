/**
 * PR 16 (Track B): a draft quote with no valid-until date shows (and prints) today + the company's validity days, and the date is
 * saved on the quote only when it is sent (the "draft -> sent" update), never when the send box opens. Pins lib/quote-status
 * shownValidUntil and the quotes page's use of it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { shownValidUntil } from "@/lib/quote-status";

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

describe("quotes page: shown on the draft, fixed at send", () => {
  it("the list, the card and the details show the date through ShownValidUntil", () => {
    expect(page.match(/<ShownValidUntil quote=\{/g)).toHaveLength(3);
    expect(readFileSync("components/quotes/shown-valid-until.tsx", "utf8")).toContain("(if sent today)");
  });
  it("the PDF prints the same date", () => {
    expect(page).toContain("shownValidUntil(quote.rawStatus, quote.validUntil, toDateInput(new Date()), profile.defaultQuoteTerms).date");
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
    const html = (quote: { rawStatus: string; validUntil: string }) => renderToStaticMarkup(createElement(ShownValidUntil, { quote, terms: "Valid for 30 days", empty: "No expiry date" }));
    expect(html({ rawStatus: "draft", validUntil: "" })).toContain("(if sent today)");
    expect(html({ rawStatus: "sent", validUntil: "2027-01-31" })).not.toContain("(if sent today)");
    expect(html({ rawStatus: "sent", validUntil: "" })).toBe("No expiry date");
  });
});
