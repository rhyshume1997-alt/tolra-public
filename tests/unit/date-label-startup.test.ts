// Numeric dates must avoid label setup. Named months and weekdays retain the runtime's exact en-GB text.
import { expect, it, vi } from "vitest";

it("builds calendar labels on demand with one formatter for each requested style", async () => {
  const made = vi.spyOn(Intl, "DateTimeFormat");
  try {
    const { fmtDate, fmtDateText, fmtWeekdayDay, fmtMonth } = await import("@/lib/dates");
    const labels = () => made.mock.calls.filter(([, options]) => options?.timeZone === "UTC");
    expect(fmtDate("2026-10-21", "dmy-number")).toBe("21/10/2026");
    expect(labels()).toHaveLength(0);
    expect(fmtDate("2026-10-21", "dmy-short")).toBe("21 Oct 2026");
    expect(fmtDate("2026-11-02", "dmy-short")).toBe("2 Nov 2026");
    expect(labels()).toHaveLength(1);
    expect(fmtDateText("2026-10-21", { weekday: "long" }, "dmy-full")).toBe("Wednesday 21 October");
    expect(fmtMonth("2026-03-01")).toBe("March 2026");
    expect(fmtWeekdayDay("2026-03-01")).toBe("Sun 1");
    expect(fmtWeekdayDay("2026-03-07")).toBe("Sat 7");
    expect(labels()).toHaveLength(4);
  } finally {
    made.mockRestore();
  }
});
