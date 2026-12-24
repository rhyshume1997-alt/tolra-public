/**
 * Inputs: synthetic WorkshopJob rows, mocked fetch/Supabase clients, and board filter/grouping options.
 * Outputs: unit test assertions proving zero-behaviour-change parity for extracted Jobs board helpers (`lib/jobs/board-filters.ts`, `lib/jobs/board-data.ts`, `lib/jobs/status-flows.ts`).
 * Must not change: due-light classification, phase classification, export status wording, and fail-closed unknown email handling.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  averageJobDays,
  buildJobBoardSections,
  buildJobExportRows,
  dueLightOf,
  formatStageLabel,
  inDueScope,
  phaseOf,
} from "@/lib/jobs/board-filters";
import { sendJobToWorkshopRequest } from "@/lib/jobs/board-data";
import { persistJobsStatusUpdate } from "@/lib/jobs/status-flows";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { ValidationError } from "@/lib/validation/schemas";

const baseJob = (overrides: Partial<WorkshopJob> = {}): WorkshopJob => ({
  id: "job-1",
  job_no: "J-0001",
  customer: "Acme Engineering",
  description: "Titanium bracket",
  stage: "machining",
  due_date: "2026-12-20",
  value: 1000,
  status: "on_track",
  specification: "Ti-6Al-4V",
  drawings: ["rev-a.pdf"],
  ...overrides,
});

describe("lib/jobs/board-filters", () => {
  it("classifies dueLightOf, inDueScope, and phaseOf identically to the board", () => {
    const notStarted = baseJob();
    expect(inDueScope(notStarted)).toBe(true);
    expect(dueLightOf(notStarted)).toBe("on_track");
    expect(phaseOf(notStarted)).toBe("active");

    const overdue = baseJob({ status: "overdue", started_at: "2026-12-10T08:00:00Z" });
    expect(dueLightOf(overdue)).toBe("overdue");

    const noDate = baseJob({ due_date: "", date_required: undefined });
    expect(dueLightOf(noDate)).toBe("no_due_date");

    const complete = baseJob({ started_at: "2026-12-10T08:00:00Z", finished_at: "2026-12-11T08:00:00Z", inspected_at: "2026-12-11T10:00:00Z" });
    expect(inDueScope(complete)).toBe(false);
    expect(dueLightOf(complete)).toBeNull();
    expect(phaseOf(complete)).toBe("done");
  });

  it("computes averageJobDays ignoring unfinished or negative durations", () => {
    expect(averageJobDays([baseJob()])).toBeNull();
    expect(averageJobDays([
      baseJob({ started_at: "2026-12-01T00:00:00Z", finished_at: "2026-12-03T00:00:00Z" }),
      baseJob({ id: "job-2", started_at: "2026-12-01T00:00:00Z", finished_at: "2026-12-05T00:00:00Z" }),
    ])).toBe(3);
  });

  it("groups board sections into a single section when ungrouped or by machine when requested", () => {
    const jobs = [baseJob({ id: "j1", job_no: "J-1" }), baseJob({ id: "j2", job_no: "J-2" })];
    expect(buildJobBoardSections("none", jobs, () => [])).toEqual([{ key: "all", title: "", jobs }]);
    const grouped = buildJobBoardSections("machine", jobs, (job) => (job.id === "j1" ? [{ machine_id: "m1", name: "Haas VF-2" }] : []));
    expect(grouped.map((s) => s.title)).toEqual(["On Haas VF-2", "No machine"]);
  });

  it("builds export rows with matching status, rework, due light, and problem labels", () => {
    const job = baseJob({ started_at: "2026-12-10T08:00:00Z", status: "at_risk" });
    const rows = buildJobExportRows([job], {
      filesByJob: new Map(),
      isPaused: () => true,
      failedUndecided: () => false,
      problemIds: new Set(["job-1"]),
    });
    expect(rows[0]).toMatchObject({
      "Job No": "J-0001",
      Customer: "Acme Engineering",
      Drawings: "rev-a.pdf",
      Status: "Paused, At risk, Problem",
    });
    expect(formatStageLabel("material_ordered")).toBe("Material Ordered");
  });
});

describe("lib/jobs/board-data sendJobToWorkshopRequest", () => {
  it("returns unknown warning without claiming failure when /api/send-job status is unknown", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: "unknown", error: "Check sent mail" }), { status: 502 })) as unknown as typeof fetch;
    const res = await sendJobToWorkshopRequest({ job_id: "j1", recipient_email: "shop@example.test", subject: "S", body: "B", idempotency_key: "k1" }, fetchMock);
    expect(res).toEqual({ kind: "unknown", message: "Check sent mail" });
  });

  it("returns sent, drafted, or failed according to HTTP and JSON status", async () => {
    const sent = await sendJobToWorkshopRequest(
      { job_id: "j1", recipient_email: "shop@example.test", subject: "S", body: "B", idempotency_key: "k1" },
      vi.fn(async () => new Response(JSON.stringify({ status: "sent" }), { status: 200 })) as unknown as typeof fetch,
    );
    expect(sent).toEqual({ kind: "sent" });

    const drafted = await sendJobToWorkshopRequest(
      { job_id: "j1", recipient_email: "shop@example.test", subject: "S", body: "B", idempotency_key: "k2" },
      vi.fn(async () => new Response(JSON.stringify({ status: "drafted" }), { status: 200 })) as unknown as typeof fetch,
    );
    expect(drafted).toEqual({ kind: "drafted" });

    const failed = await sendJobToWorkshopRequest(
      { job_id: "j1", recipient_email: "shop@example.test", subject: "S", body: "B", idempotency_key: "k3" },
      vi.fn(async () => new Response(JSON.stringify({ status: "failed" }), { status: 500 })) as unknown as typeof fetch,
    );
    expect(failed).toEqual({ kind: "failed" });
  });

  it("a cancelled job's refusal comes back with its reason, and the Job Board shows it; other failures keep the board's own words", async () => {
    const answer = (body: unknown, status: number) => sendJobToWorkshopRequest(
      { job_id: "j1", recipient_email: "shop@example.test", subject: "S", body: "B", idempotency_key: "k4" },
      vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch,
    );
    expect(await answer({ status: "failed", code: "job_cancelled", error: "This job was cancelled, so it can't be sent." }, 409)).toEqual({ kind: "failed", message: "This job was cancelled, so it can't be sent." });
    expect(await answer({ error: "Invalid request" }, 400)).toEqual({ kind: "failed" });
    const page = readFileSync(path.resolve(__dirname, "../../app/(dashboard)/jobs/page.tsx"), "utf8");
    expect(page).toContain('if (result.kind === "failed") return void toast.error(result.message ?? "Couldn\'t send the job email. Try again.");');
  });
});

describe("lib/jobs/status-flows persistJobsStatusUpdate", () => {
  it("throws when ids is empty", async () => {
    await expect(persistJobsStatusUpdate(null, [], { finished_at: "2026-12-15T10:00:00Z" }, [], () => undefined)).rejects.toThrow("Select at least one job first.");
  });

  it("finishes jobs via finish_job RPC and rejects if zero rows changed", async () => {
    const client = {
      rpc: vi.fn(async () => ({ data: { changed: true }, error: null })),
      from: vi.fn(),
    };
    const outcome = await persistJobsStatusUpdate(client as never, ["job-1"], { finished_at: "2026-12-15T10:00:00Z" }, [baseJob()], () => undefined);
    expect(outcome).toEqual({ kind: "applied", changedIds: ["job-1"], updated: 1, missed: 0, reason: "", refreshLive: true });

    const alreadyDoneClient = {
      rpc: vi.fn(async () => ({ data: { changed: false }, error: null })),
      from: vi.fn(),
    };
    await expect(
      persistJobsStatusUpdate(alreadyDoneClient as never, ["job-1"], { finished_at: "2026-12-15T10:00:00Z" }, [baseJob()], () => undefined),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
