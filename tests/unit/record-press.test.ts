/**
 * BOUNDARY (module 7, Shell): the reads begun at the press that opens a record (lib/record-press.ts).
 * Inputs: presses, a moving clock, the page's company, being offline, sign-out. Output: pass / fail only.
 * Proves: they are handed over only for the pressed record, in the same company and shortly after the press; anything else gives null.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const may = vi.hoisted(() => ({ read: true }));
vi.mock("@/lib/early-read", () => ({ mayReadNow: () => may.read }));

import { forgetKeptLists } from "@/lib/kept-lists";
import { setPageCompany } from "@/lib/page-company";
import { PRESS_MS, recordPress } from "@/lib/record-press";

let clock = 0;
const start = vi.fn(() => "reads");
const make = () => recordPress<string>(() => clock);
beforeEach(() => { clock = 1_000; may.read = true; start.mockClear(); setPageCompany("org-a"); });
afterEach(() => { vi.useRealTimers(); });

describe("a record's reads, begun at the press", () => {
  it("are there for the record that was pressed, and for no other", () => {
    const press = make();
    press.press("one", start);
    expect(start).toHaveBeenCalledTimes(1);
    expect(press.reads("two")).toBeNull();
    expect(press.reads("one")).toBe("reads");
  });

  it("are those of the newest press only", () => {
    const press = make();
    press.press("one", start);
    press.press("two", start);
    expect(press.reads("one")).toBeNull();
    expect(press.reads("two")).toBe("reads");
  });

  it("are too old after a moment, and are then let go of", () => {
    vi.useFakeTimers();
    const press = make();
    press.press("one", start);
    clock += PRESS_MS;
    expect(press.reads("one")).toBeNull();
    clock -= PRESS_MS;
    vi.advanceTimersByTime(PRESS_MS);
    expect(press.reads("one")).toBeNull();
  });

  it("are not started when nothing may be read now, or no company is known", () => {
    const press = make();
    may.read = false;
    press.press("one", start);
    may.read = true;
    setPageCompany(null);
    press.press("one", start);
    expect(start).not.toHaveBeenCalled();
    expect(press.reads("one")).toBeNull();
  });

  it("are not handed over in another company, once reading has stopped, or after a sign-out", () => {
    const press = make();
    press.press("one", start);
    setPageCompany("org-b");
    expect(press.reads("one")).toBeNull();
    setPageCompany("org-a");
    press.press("one", start);
    may.read = false;
    expect(press.reads("one")).toBeNull();
    may.read = true;
    press.press("one", start);
    forgetKeptLists();
    expect(press.reads("one")).toBeNull();
  });
});
