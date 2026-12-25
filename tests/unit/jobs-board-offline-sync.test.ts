// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Jobs): work queued on this device that is sent while the Job Board's read, begun at the tap, is on its way. The real sync
 * pass, queue, early read and board list, on a small in-memory server.
 * Must not be changed: a read begun before a queued change was answered is never shown as current, whether the board opens after the pass or in the
 * middle of it; entries that touch no job cost the board nothing; every entry is still sent once, in order, and one with no answer stays queued.
 */
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  jobs: [] as Record<string, unknown>[],
  /** How often the board's jobs were asked for. */
  jobsReads: 0,
  /** The queued work as the server got it, in order. */
  sent: [] as string[],
  /** This job's Finish waits on the server until let go. */
  holdFinishOf: "",
  letFinishGo: null as null | (() => void),
  noSignal: false,
}));

vi.mock("@/lib/supabase", () => {
  const DOWN = { data: null, error: { message: "TypeError: Failed to fetch", code: "" } };
  const from = () => {
    let range: [number, number] = [0, 0];
    const chain: unknown = new Proxy({}, {
      get(_target, key) {
        if (key === "then") {
          // The server answers when it is asked: what changes later is not in this answer.
          h.jobsReads += 1;
          const rows = h.jobs.slice(range[0], range[1] + 1).map((row) => ({ ...row }));
          const answer = Promise.resolve({ data: rows, error: null });
          return answer.then.bind(answer);
        }
        if (key === "range") return (first: number, last: number) => { range = [first, last]; return chain; };
        return () => chain;
      },
    });
    return chain;
  };
  const rpc = async (name: string, args: Row = {}) => {
    if (name === "my_session") return { data: { user_id: "sam", organization_id: "org-a", role: "operator" }, error: null };
    h.sent.push(`${name} ${String(args.p_job ?? args.p_action ?? "")}`.trim());
    if (h.noSignal) return DOWN;
    if (name === "finish_job") {
      if (h.holdFinishOf === args.p_job) await new Promise<void>((resolve) => { h.letFinishGo = resolve; });
      const row = h.jobs.find((job) => job.id === args.p_job)!;
      const changed = !row.finished_at; // a finish already recorded is kept
      if (changed) row.finished_at = args.p_finished_at;
      return { data: { changed, finished_at: row.finished_at }, error: null };
    }
    if (name === "start_machine_run") {
      const row = h.jobs.find((job) => job.id === args.p_job)!;
      row.started_at = args.p_started_at;
      return { data: { started_at: row.started_at, runs: (args.p_machines as string[]).map((id) => ({ machine_id: id })), bench_run: { id: "bench-1" } }, error: null };
    }
    return { data: { state: "uploaded" }, error: null };
  };
  const user = { id: "sam" };
  return { isSupabaseConfigured: true, supabase: { from, rpc, auth: { getUser: async () => ({ data: { user }, error: null }), getSession: async () => ({ data: { session: { user } }, error: null }) }, storage: { from: () => ({}) } } };
});

import { invalidateConfirmedUser } from "@/lib/confirmed-user";
import { earlyReadsFor, loadPageRead, startEarlyRead } from "@/lib/early-read";
import { readJobsBoardCache, writeJobsBoardCache } from "@/lib/jobs/board-cache";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { useBoardJobs } from "@/lib/jobs/use-board-jobs";
import { forgetKeptLists } from "@/lib/kept-lists";
import { confirmOfflineAccess } from "@/lib/offline/access";
import { conflictEntries, enqueue, type OutboxOp, pendingEntries, type PhotoOp, replayOutbox, START_MACHINE_HELD } from "@/lib/offline/outbox";
import { setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend, setSupportSession } from "@/lib/offline/store";
import { recoverStart, syncNow } from "@/lib/offline/sync";

const scope = { userId: "sam", orgId: "org-a" };
const at = "2026-12-20T10:00:00.000Z";
const finish = (id: string): OutboxOp => ({ kind: "finish", jobId: id, jobNo: id, at, clientOpId: `finish-${id}` });
const clock: OutboxOp = { kind: "clock", v: 1, action: "in", at, clientOpId: "clock-1", device: null, jobNo: "Daily job sheet" };
const labour: OutboxOp = { kind: "labour", v: 1, action: "start", jobRef: "job-1", jobNo: "job-1", at, clientOpId: "labour-1" };
const photo: PhotoOp = { kind: "photo", photoId: "photo-1", jobId: "job-1", jobNo: "job-1", note: null, capturedAt: at, byteSize: 3, blobKey: "org-a|photo-1" };

let root: Root | null = null;
let shown = { jobs: [] as WorkshopJob[], current: false };
const settle = async (turns = 20) => { await act(async () => { for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); }); };

/** The menu's tap on Jobs: the read is asked for and answered; the board is not open yet. */
const tapJobs = async () => {
  earlyReadsFor({ owner: "org-a:sam", orgId: "org-a", userId: "sam", role: "operator" });
  await loadPageRead("/jobs");
  window.history.replaceState(null, "", "/dashboard");
  startEarlyRead("/jobs");
  window.history.replaceState(null, "", "/jobs");
  await settle();
};
function Board() {
  const { jobs, loading, refreshing, loadJobs } = useBoardJobs("org-a", "org-a:sam");
  shown = { jobs, current: !loading && !refreshing };
  useEffect(() => loadJobs({ again: false, alongside: () => undefined, offline: () => undefined }), [loadJobs]);
  return null;
}
const openBoard = async () => {
  root = createRoot(document.createElement("div"));
  await act(async () => { root!.render(createElement(Board)); });
  await settle();
};
/** What the board shows as the server's: which jobs are finished. */
const finished = () => { expect(shown.current).toBe(true); return shown.jobs.filter((job) => job.finished_at).map((job) => job.id); };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h, { jobs: ["job-1", "job-2"].map((id) => ({ id, job_no: id, customer: "Acme", stage: "machining", started_at: "2026-12-10T09:00:00Z", finished_at: null })), jobsReads: 0, sent: [], holdFinishOf: "", letFinishGo: null, noSignal: false });
  shown = { jobs: [], current: false };
  invalidateConfirmedUser(); confirmOfflineAccess(scope.userId); setSupportSession(false);
  setOfflineBackend(memoryBackend(new Map()));
  setOfflineScope(scope);
  forgetKeptLists();
});
afterEach(async () => {
  h.letFinishGo?.(); // a pass left waiting would hold the queue for the next test
  await settle();
  await act(async () => { root?.unmount(); });
  root = null;
  setOfflineScope(null);
  setOfflineBackend(null);
});

describe("queued work sent between the tap on Jobs and the board opening", () => {
  it("the board opens after the pass: it asks again and shows the job as it is now", async () => {
    await enqueue(scope, finish("job-1"));
    await tapJobs();
    expect(await syncNow()).toMatchObject({ applied: 1, remaining: 0 });
    expect(h.jobsReads).toBe(1);
    await openBoard();
    expect(h.jobsReads).toBe(2);
    expect(finished()).toEqual(["job-1"]);
    expect(h.sent).toEqual(["finish_job job-1"]);
  });

  it("the board opens in the middle of the pass, after the first change was answered and while the next is on its way: the same", async () => {
    await enqueue(scope, finish("job-1"));
    await enqueue(scope, finish("job-2"));
    h.holdFinishOf = "job-2";
    await tapJobs();
    const pass = syncNow();
    await vi.waitFor(() => expect(h.letFinishGo).not.toBeNull());
    await openBoard();
    expect(h.jobsReads).toBe(2);
    expect(finished()).toEqual(["job-1"]);
    h.letFinishGo!();
    expect(await pass).toMatchObject({ applied: 2, remaining: 0 });
    expect(h.sent).toEqual(["finish_job job-1", "finish_job job-2"]);
  });

  it("a Finish the server did not take, because someone else finished the job first, counts too: the board shows theirs", async () => {
    await enqueue(scope, finish("job-1"));
    await tapJobs();
    h.jobs[0].finished_at = "2026-12-20T09:30:00.000Z";
    expect(await syncNow()).toMatchObject({ applied: 0, conflicts: 1, remaining: 0 });
    await openBoard();
    expect(h.jobsReads).toBe(2);
    expect(shown.jobs.find((job) => job.id === "job-1")?.finished_at).toBe("2026-12-20T09:30:00.000Z");
    expect(h.sent).toEqual(["finish_job job-1"]);
  });

  it("a held Start sent again from the notice counts too", async () => {
    const start: OutboxOp = { kind: "run_start", v: 2, jobRef: "job-1", jobNo: "job-1", at, clientOpId: "start-1", machines: ["mill"], bench: false, pausedAck: [] };
    await enqueue(scope, start);
    await replayOutbox(scope, async () => ({ status: "conflict", code: START_MACHINE_HELD, opened: false, reason: "taken" }));
    const [held] = await conflictEntries(scope);
    await tapJobs();
    expect(await recoverStart(scope, held, { kind: "retry" })).toMatchObject({ status: "applied" });
    await openBoard();
    expect(h.jobsReads).toBe(2);
    expect(shown.jobs.find((job) => job.id === "job-1")?.started_at).toBe(at);
    expect(h.sent).toEqual(["start_machine_run job-1"]);
  });
});

describe("what costs the board nothing", () => {
  it("a clock-in, job time and a photo change no job: the read begun at the tap is used, and the kept copy stays", async () => {
    await enqueue(scope, clock);
    await enqueue(scope, labour);
    await enqueue(scope, photo, new Date(), { [photo.blobKey]: new Blob(["abc"]) });
    writeJobsBoardCache("org-a", [{ id: "job-1" }]);
    await tapJobs();
    expect(await syncNow()).toMatchObject({ applied: 3, remaining: 0 });
    expect(h.sent).toEqual(["record_attendance_event_in_company in", "record_labour_event job-1", "reserve_job_photo job-1", "finalise_job_photo"]);
    expect(readJobsBoardCache("org-a")).toHaveLength(1);
    await openBoard();
    expect(h.jobsReads).toBe(1);
    expect(shown.jobs.map((job) => job.id)).toEqual(["job-1", "job-2"]);
  });

  it("a change that got no answer stays queued, unchanged and in order, and the read is used", async () => {
    await enqueue(scope, finish("job-1"));
    await enqueue(scope, finish("job-2"));
    const queued = await pendingEntries(scope);
    h.noSignal = true;
    await tapJobs();
    expect(await syncNow()).toMatchObject({ applied: 0, remaining: 2 });
    expect(await pendingEntries(scope)).toEqual(queued);
    expect(h.sent).toEqual(["finish_job job-1"]);
    await openBoard();
    expect(h.jobsReads).toBe(1);
  });
});
