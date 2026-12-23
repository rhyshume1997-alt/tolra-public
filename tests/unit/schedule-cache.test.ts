/**
 * BOUNDARY (module 2, Machine Schedule): lib/schedule-cache.ts on its own: who gets the kept schedule back, for how long, what drops it, and which
 * reads are too old to use.
 * Must not be changed: a case is not loosened to get a change through.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SCHEDULE_CACHE_TTL_MS, type ScheduleRows, beginScheduleRead, clearScheduleCache, readScheduleCache, scheduleChange, writeScheduleCache } from "@/lib/schedule-cache";

const schedule = (name: string): ScheduleRows => ({ machines: [{ id: name, name, type: "", hoursPerDay: 8, workingDays: [1], active: true }], bookings: [], jobs: [] });
const NOW = 1_800_000_000_000;

beforeEach(() => clearScheduleCache());
afterEach(() => vi.restoreAllMocks());

describe("whose schedule it is", () => {
  it("is given back to the same person in the same company, and to nobody else", () => {
    const mine = schedule("mine");
    writeScheduleCache("org-a", "sam", mine, NOW);
    expect(readScheduleCache("org-a", "sam", NOW)).toBe(mine);
    expect(readScheduleCache("org-b", "sam", NOW)).toBeNull();
    expect(readScheduleCache("org-a", "jo", NOW)).toBeNull();
    // Each keeps their own.
    writeScheduleCache("org-b", "sam", schedule("other"), NOW);
    expect(readScheduleCache("org-a", "sam", NOW)).toBe(mine);
  });

  it.each([[null, "sam"], ["org-a", null], [undefined, undefined], ["", "sam"], ["org-a", ""]])("company %s and person %s: nothing is kept or given", (orgId, userId) => {
    writeScheduleCache(orgId, userId, schedule("nobody"), NOW);
    expect(readScheduleCache(orgId, userId, NOW)).toBeNull();
    expect(readScheduleCache("org-a", "sam", NOW)).toBeNull();
  });
});

describe("how long and how many", () => {
  it("is kept for 30 minutes from when it was read, and not a moment longer", () => {
    expect(SCHEDULE_CACHE_TTL_MS).toBe(30 * 60 * 1000);
    writeScheduleCache("org-a", "sam", schedule("mine"), NOW);
    expect(readScheduleCache("org-a", "sam", NOW + SCHEDULE_CACHE_TTL_MS)).not.toBeNull();
    expect(readScheduleCache("org-a", "sam", NOW + SCHEDULE_CACHE_TTL_MS + 1)).toBeNull();
    // Gone for good, not only hidden.
    expect(readScheduleCache("org-a", "sam", NOW)).toBeNull();
  });

  it("is not kept longer because the computer's clock was put back", () => {
    writeScheduleCache("org-a", "sam", schedule("mine"), NOW);
    expect(readScheduleCache("org-a", "sam", NOW - 1)).toBeNull();
  });

  it("uses the clock when no time is given", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    writeScheduleCache("org-a", "sam", schedule("mine"));
    expect(readScheduleCache("org-a", "sam")).not.toBeNull();
    clock.mockReturnValue(NOW + SCHEDULE_CACHE_TTL_MS + 1);
    expect(readScheduleCache("org-a", "sam")).toBeNull();
  });

  it("holds four at most: the one written longest ago goes", () => {
    for (const org of ["1", "2", "3", "4"]) writeScheduleCache(org, "sam", schedule(org), NOW);
    writeScheduleCache("1", "sam", schedule("1 again"), NOW);
    writeScheduleCache("5", "sam", schedule("5"), NOW);
    expect(["1", "2", "3", "4", "5"].filter((org) => readScheduleCache(org, "sam", NOW))).toEqual(["1", "3", "4", "5"]);
    expect(readScheduleCache("1", "sam", NOW)?.machines[0].name).toBe("1 again");
  });

  it("is never written to the disk", () => {
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { setItem, getItem: () => null });
    vi.stubGlobal("sessionStorage", { setItem, getItem: () => null });
    writeScheduleCache("org-a", "sam", schedule("mine"), NOW);
    expect(setItem).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("a change", () => {
  it("drops what is kept, for everyone in this tab, and makes a read already on its way too old", () => {
    writeScheduleCache("org-a", "sam", schedule("a"), NOW);
    writeScheduleCache("org-b", "jo", schedule("b"), NOW);
    const before = beginScheduleRead();
    clearScheduleCache();
    expect([readScheduleCache("org-a", "sam", NOW), readScheduleCache("org-b", "jo", NOW)]).toEqual([null, null]);
    expect(before.land()).toBe(false);
    expect(beginScheduleRead().land()).toBe(true);
  });

  it("two reads at once with no change between them may both be used", () => {
    const [first, second] = [beginScheduleRead(), beginScheduleRead()];
    expect([second.land(), first.land()]).toEqual([true, true]);
  });

  it("drops it when the save is sent and again when it is answered: a read made in between is too old as well", async () => {
    writeScheduleCache("org-a", "sam", schedule("old"), NOW);
    let answer: (text: string) => void = () => undefined;
    const saving = scheduleChange(() => new Promise<string>((resolve) => { answer = resolve; }));
    expect(readScheduleCache("org-a", "sam", NOW)).toBeNull();
    const between = beginScheduleRead();
    writeScheduleCache("org-a", "sam", schedule("read before the change was made"), NOW);
    answer("saved");
    await expect(saving).resolves.toBe("saved");
    expect(readScheduleCache("org-a", "sam", NOW)).toBeNull();
    expect(between.land()).toBe(false);
  });

  it("drops it too when the save fails (it can have been made although the answer was lost), and the error is passed on", async () => {
    writeScheduleCache("org-a", "sam", schedule("old"), NOW);
    const between = beginScheduleRead();
    await expect(scheduleChange(async () => { throw new Error("Failed to fetch"); })).rejects.toThrow("Failed to fetch");
    expect(readScheduleCache("org-a", "sam", NOW)).toBeNull();
    expect(between.land()).toBe(false);
  });
});
