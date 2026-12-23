/**
 * BOUNDARY (module 2, Job Board performance): verifies tenant isolation and TTL in lib/jobs/board-cache.ts
 * and confirms jobs/page.tsx launches secondary board queries concurrently with jobs and wires SWR caching.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import {
  clearJobsBoardCache,
  JOBS_BOARD_CACHE_TTL_MS,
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

describe("Job Board page launches secondary reads concurrently and caches by orgId", () => {
  const src = readFileSync(path.resolve(__dirname, "../../app/(dashboard)/jobs/page.tsx"), "utf8");

  it("wires readJobsBoardCache and writeJobsBoardCache and starts machine/file/live queries before awaiting jobs", () => {
    expect(src).toContain("readJobsBoardCache<WorkshopJob>(orgId)");
    expect(src).toContain("writeJobsBoardCache(orgId, nextJobs)");
    const loadIdx = src.indexOf("async function loadJobs()");
    const machinesIdx = src.indexOf("void loadJobMachines()", loadIdx);
    const jobsFetchIdx = src.indexOf('supabase!.from("jobs").select("*")', loadIdx);
    expect(machinesIdx).toBeGreaterThan(loadIdx);
    expect(machinesIdx).toBeLessThan(jobsFetchIdx);
  });
});
