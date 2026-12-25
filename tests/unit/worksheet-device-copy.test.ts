/**
 * BOUNDARY (module 2, Jobs): a job sheet that shows is already on the device (lib/job-worksheet.ts loadWorksheet, lib/offline).
 * Inputs: the job's row as the server gives it, and a device storage that is quick, slow or never answers.
 * Outputs: proof that the sheet waits for its copy, for COPY_WAIT_MS at most, and that the copy holds no money.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ isSupabaseConfigured: true, supabase: {} }));
import { COPY_WAIT_MS, loadWorksheet } from "@/lib/job-worksheet";
import { loadOfflineSnapshot, setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend } from "@/lib/offline/store";

const job = { id: "job-1", job_no: "J-1", customer: "Example Ltd" } as Parameters<typeof loadWorksheet>[0];
const reading = () => Promise.resolve({ data: { id: "job-1", job_no: "J-1", heat_cast_no: "H1", worksheet_version: 3, total: 100 }, error: null });

/** The device's storage, with every write held up by `wait`. */
function storage(wait: () => Promise<void>) {
  const quick = memoryBackend(new Map());
  setOfflineBackend({ ...quick, set: async (key: string, value: unknown) => { await wait(); await quick.set(key, value); } });
  setOfflineScope({ userId: "u", orgId: "o" });
}
afterEach(() => { setOfflineScope(null); setOfflineBackend(null); vi.useRealTimers(); });

describe("a sheet that shows is on the device", () => {
  it("waits for its copy, which holds no money", async () => {
    storage(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(await loadWorksheet(job, reading())).toMatchObject({ version: 3, worksheet: { heat_cast_no: "H1" } });
    const copy = (await loadOfflineSnapshot<Record<string, unknown>>("job:job-1"))?.data;
    expect(copy).toMatchObject({ heat_cast_no: "H1" });
    expect(copy).not.toHaveProperty("total");
  });

  it("opens all the same when the storage never answers", async () => {
    vi.useFakeTimers();
    storage(() => new Promise(() => undefined));
    const opened = vi.fn();
    void loadWorksheet(job, reading()).then(opened);
    await vi.advanceTimersByTimeAsync(COPY_WAIT_MS - 1);
    expect(opened).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ version: 3 }));
  });
});
