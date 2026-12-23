/**
 * BOUNDARY (module 2, Job Board performance): verifies tenant isolation, TTL and the order of reads and changes in lib/jobs/board-cache.ts.
 * What the board itself shows (kept cards, reads side by side) is tested on the real page in jobs-board-refresh.test.ts.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  beginJobsBoardRead,
  clearJobsBoardCache,
  JOBS_BOARD_CACHE_TTL_MS,
  noteJobsBoardChange,
  readJobsBoardCache,
  writeJobsBoardCache,
} from "@/lib/jobs/board-cache";

type SampleJob = { id: string; jobNo: string };
const sampleJob = (id: string): SampleJob => ({ id, jobNo: `J-${id}` });

describe("Job Board tenant-scoped SWR cache (lib/jobs/board-cache.ts)", () => {
  beforeEach(() => {
    clearJobsBoardCache();
  });

  it("isolates cached jobs strictly by organization_id and expires past TTL", () => {
    writeJobsBoardCache("org-a", [sampleJob("1")], 1_000);
    writeJobsBoardCache("org-b", [sampleJob("2")], 1_000);

    expect(readJobsBoardCache<SampleJob>("org-a", JOBS_BOARD_CACHE_TTL_MS, 2_000)?.[0]?.id).toBe("1");
    expect(readJobsBoardCache<SampleJob>("org-b", JOBS_BOARD_CACHE_TTL_MS, 2_000)?.[0]?.id).toBe("2");
    expect(readJobsBoardCache<SampleJob>("org-c", JOBS_BOARD_CACHE_TTL_MS, 2_000)).toBeNull();
    expect(readJobsBoardCache<SampleJob>("org-a", 60_000, 61_001)).toBeNull();
  });

  it("never reads or writes when organization_id is missing", () => {
    writeJobsBoardCache(null, [sampleJob("1")], 1_000);
    writeJobsBoardCache(undefined, [sampleJob("1")], 1_000);
    writeJobsBoardCache("", [sampleJob("1")], 1_000);
    expect(readJobsBoardCache<SampleJob>(null, JOBS_BOARD_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readJobsBoardCache<SampleJob>(undefined, JOBS_BOARD_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readJobsBoardCache<SampleJob>("", JOBS_BOARD_CACHE_TTL_MS, 1_500)).toBeNull();
  });
});

describe("Job Board reads and changes, in order (lib/jobs/board-cache.ts)", () => {
  beforeEach(() => {
    clearJobsBoardCache();
  });

  it("a change to a job drops that company's kept board, and no other company's", () => {
    writeJobsBoardCache("org-a", [sampleJob("1")], 1_000);
    writeJobsBoardCache("org-b", [sampleJob("2")], 1_000);
    noteJobsBoardChange("org-a");
    expect(readJobsBoardCache<SampleJob>("org-a", JOBS_BOARD_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readJobsBoardCache<SampleJob>("org-b", JOBS_BOARD_CACHE_TTL_MS, 1_500)?.[0]?.id).toBe("2");
  });

  it("a read that started before a change can't be used; one that started after it can", () => {
    const before = beginJobsBoardRead("org-a");
    const other = beginJobsBoardRead("org-b");
    noteJobsBoardChange("org-a");
    const after = beginJobsBoardRead("org-a");
    expect(before.land()).toBe(false);
    expect(after.land()).toBe(true);
    expect(other.land()).toBe(true);
  });

  it("an older read that answers after a newer one can't be used", () => {
    const older = beginJobsBoardRead("org-a");
    const newer = beginJobsBoardRead("org-a");
    expect(newer.land()).toBe(true);
    expect(older.land()).toBe(false);
  });

  it("an older read that answers first may be used, and the newer one after it", () => {
    const older = beginJobsBoardRead("org-a");
    const newer = beginJobsBoardRead("org-a");
    expect(older.land()).toBe(true);
    expect(newer.land()).toBe(true);
  });
});
