/**
 * BOUNDARY (shared lib): a list asks for the date and the amount of every record it holds, so toDateInput (lib/dates.ts) and gbp
 * (lib/money.ts) make their formatter once.
 * Inputs: the two functions, against a formatter made anew for every value (what they did before).
 * Outputs: the same text for every value, and no formatter made per call.
 * Must not change: the text. These two write the dates and amounts on every page, document and export.
 */
import { describe, expect, it, vi } from "vitest";

import { toDateInput } from "@/lib/dates";
import { gbp } from "@/lib/money";

const madeAnew = {
  date: (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(value),
  pounds: (value: number, digits = 2) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value),
};

describe("toDateInput", () => {
  it("gives the UK day for every hour round both clock changes, a leap day and the turn of the year", () => {
    const starts = ["2026-03-28T00:30:00Z", "2026-10-24T00:30:00Z", "2028-02-28T12:15:00Z", "2026-12-31T00:05:00Z", "1999-12-31T00:05:00Z"];
    for (const start of starts) {
      for (let hour = 0; hour < 60; hour += 1) {
        const at = new Date(Date.parse(start) + hour * 3_600_000);
        expect(toDateInput(at)).toBe(madeAnew.date(at));
        expect(toDateInput(at.toISOString())).toBe(madeAnew.date(at));
      }
    }
    expect(toDateInput("2026-07-01T23:30:00Z")).toBe("2026-07-02"); // summer time: already the next day in the UK
    expect(toDateInput("2026-12-23")).toBe("2026-12-23");
  });

  it("nothing, and what isn't a date, are still empty", () => {
    for (const value of [undefined, null, "", "not a date", new Date(Number.NaN)]) expect(toDateInput(value)).toBe("");
  });

  it("makes no formatter per date", () => {
    const made = vi.spyOn(Intl, "DateTimeFormat");
    for (let day = 0; day < 1_500; day += 1) toDateInput(new Date(Date.UTC(2020, 0, 1 + day)));
    expect(made).not.toHaveBeenCalled();
    made.mockRestore();
  });
});

describe("gbp", () => {
  it("gives the same text for every kind of amount, with and without pence, in any order", () => {
    const amounts = [0, -0, 0.005, 0.125, 1.005, 12.5, -3.5, 999.999, 1_234.56, -1_234_567.891, 1e9, Number.NaN];
    for (const digits of [2, 0, 3, 2, 0]) for (const amount of amounts) expect(gbp(amount, digits)).toBe(madeAnew.pounds(amount, digits));
    expect(gbp(1_234.5)).toBe("£1,234.50");
    expect(gbp(1_234.5, 0)).toBe(madeAnew.pounds(1_234.5, 0));
  });

  it("makes one formatter for each number of decimals, not one per amount", () => {
    gbp(1);
    gbp(1, 0);
    const made = vi.spyOn(Intl, "NumberFormat");
    for (let pence = 0; pence < 1_500; pence += 1) { gbp(pence / 100); gbp(pence, 0); }
    expect(made).not.toHaveBeenCalled();
    made.mockRestore();
  });
});
