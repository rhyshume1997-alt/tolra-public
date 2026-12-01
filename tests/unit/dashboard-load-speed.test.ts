/**
 * BOUNDARY (module 7, Dashboard speed): verifies tenant isolation and TTL of lib/dashboard-cache.ts
 * and confirms loadAdminData / loadWorkshopData run independent queries in parallel rather than sequential waves.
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
  const src = readFileSync(path.resolve(__dirname, "../../app/(dashboard)/dashboard/page.tsx"), "utf8");

  it("loadAdminData runs all independent waves in a single awaited Promise.all and chains job_machines off finishedJobRows", () => {
    const fn = src.slice(src.indexOf("async function loadAdminData("), src.indexOf("async function loadWorkshopData("));
    expect((fn.match(/await Promise\.all\(/g) ?? []).length).toBe(1);
    expect(fn).not.toContain("await qIn(");
    expect(fn).toContain("finishedJobRowsPromise.then(");
  });

  it("loadWorkshopData fetches myJobs in the same Promise.all as the other workshop queries", () => {
    const fn = src.slice(src.indexOf("async function loadWorkshopData("), src.indexOf("type Loaded<T>"));
    expect((fn.match(/await Promise\.all\(/g) ?? []).length).toBe(1);
    expect(fn).not.toContain("const mineRes = await q(");
  });

  it("useLoaded keys cached reads and writes by orgId", () => {
    const fn = src.slice(src.indexOf("function useLoaded<T>("), src.indexOf("const num = "));
    expect(fn).toContain("readDashboardCache<T>(orgId, cacheScope)");
    expect(fn).toContain("writeDashboardCache(orgId, cacheScope, data)");
  });
});
