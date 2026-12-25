/**
 * BOUNDARY (module 7, Dashboard speed): verifies tenant isolation and TTL of lib/dashboard-cache.ts
 * and confirms the loaders in lib/dashboard run independent queries in parallel rather than sequential waves.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import {
  clearDashboardCache,
  DASHBOARD_CACHE_TTL_MS,
  readDashboardCache,
  writeDashboardCache,
} from "@/lib/dashboard-cache";

describe("dashboard tenant-scoped SWR cache", () => {
  beforeEach(() => {
    clearDashboardCache();
  });

  it("isolates cached snapshots strictly by organization_id and scope", () => {
    writeDashboardCache("org-a", "admin", { openJobs: 7 }, 1_000);
    writeDashboardCache("org-b", "admin", { openJobs: 22 }, 1_000);
    writeDashboardCache("org-a", "office", { openJobs: 3 }, 1_000);

    expect(readDashboardCache("org-a", "admin", DASHBOARD_CACHE_TTL_MS, 2_000)).toEqual({ openJobs: 7 });
    expect(readDashboardCache("org-b", "admin", DASHBOARD_CACHE_TTL_MS, 2_000)).toEqual({ openJobs: 22 });
    expect(readDashboardCache("org-a", "office", DASHBOARD_CACHE_TTL_MS, 2_000)).toEqual({ openJobs: 3 });
    expect(readDashboardCache("org-c", "admin", DASHBOARD_CACHE_TTL_MS, 2_000)).toBeNull();
  });

  it("never reads or writes when organization_id or scope is missing", () => {
    writeDashboardCache(null, "admin", { openJobs: 1 }, 1_000);
    writeDashboardCache(undefined, "admin", { openJobs: 1 }, 1_000);
    writeDashboardCache("", "admin", { openJobs: 1 }, 1_000);
    writeDashboardCache("org-a", "", { openJobs: 1 }, 1_000);

    expect(readDashboardCache(null, "admin", DASHBOARD_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readDashboardCache(undefined, "admin", DASHBOARD_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readDashboardCache("", "admin", DASHBOARD_CACHE_TTL_MS, 1_500)).toBeNull();
    expect(readDashboardCache("org-a", "", DASHBOARD_CACHE_TTL_MS, 1_500)).toBeNull();
  });

  it("expires stale entries past TTL and supports per-org clear", () => {
    writeDashboardCache("org-a", "admin", { openJobs: 5 }, 1_000);
    writeDashboardCache("org-b", "admin", { openJobs: 9 }, 1_000);

    expect(readDashboardCache("org-a", "admin", 60_000, 61_000)).toEqual({ openJobs: 5 });
    expect(readDashboardCache("org-a", "admin", 60_000, 61_001)).toBeNull();

    writeDashboardCache("org-a", "admin", { openJobs: 6 }, 70_000);
    clearDashboardCache("org-a");
    expect(readDashboardCache("org-a", "admin", 60_000, 71_000)).toBeNull();
    expect(readDashboardCache("org-b", "admin", 60_000, 10_000)).toEqual({ openJobs: 9 });
  });
});

describe("dashboard query loaders avoid sequential waterfalls", () => {
  const read = (file: string) => readFileSync(path.resolve(__dirname, "../../lib/dashboard", file), "utf8");

  it("each part of the admin dashboard asks for all its reads in one awaited Promise.all, and planned hours come with the finished jobs", () => {
    const src = read("load-overview.ts");
    const loaders = src.split(/^export async function /m).slice(1);
    expect(loaders.map((fn) => fn.slice(0, fn.indexOf("(")))).toEqual(["loadToday", "loadMoney", "loadWork", "loadFinished", "loadMachines"]);
    for (const fn of loaders) {
      // A helper declared after a loader is not part of it.
      const body = fn.slice(0, fn.indexOf("\n}\n"));
      expect((body.match(/await /g) ?? []).length, body.slice(0, 30)).toBe(1);
      expect(body).toContain("await Promise.all([");
    }
    expect(read("dashboard-reads.ts")).toContain("job_machines(job_id, estimated_hours)");
    expect(src).not.toContain('"job_machines"');
  });

  it("loadWorkshopData fetches myJobs in the same Promise.all as the other workshop queries", () => {
    const fn = read("load-workshop.ts");
    expect((fn.match(/await Promise\.all\(/g) ?? []).length).toBe(1);
    expect((fn.match(/await /g) ?? []).length).toBe(1);
  });

  it("useLoaded keys cached reads and writes by orgId", () => {
    const fn = read("use-loaded.ts");
    expect(fn).toContain("readDashboardCache<T>(orgId, cacheScope)");
    expect(fn).toContain("writeDashboardCache(orgId, cacheScope, data)");
  });
});
