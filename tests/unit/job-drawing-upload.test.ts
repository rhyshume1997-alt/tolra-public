/**
 * Inputs: mocked DrawingUploadClient, synthetic PDF/invalid files, and simulated job_files / bump_drawing_revision / storage failures.
 * Outputs: unit test assertions proving compensating storage cleanup and 0-row delete verification (CR-002 / Release 159).
 * Must not change: registered path prefix `${orgId}/${jobId}/drawings/...` and DrawingCleanupError reporting when storage removal is not confirmed.
 */
import { describe, expect, it, vi } from "vitest";

import {
  DrawingCleanupError,
  type DrawingRecord,
  type DrawingUploadClient,
  JOB_DRAWINGS_BUCKET,
  uploadDrawingWithClient,
  uploadNewRevisionWithClient,
} from "@/lib/jobs/drawing-upload";
import { validateDrawing } from "@/lib/job-worksheet";

const pdfFile = (name = "part-rev-a.pdf") => new File([new Uint8Array([1, 2, 3])], name, { type: "application/pdf" });

function mockClient(opts: {
  uploadError?: { message: string } | null;
  insertResult?: { data: { id?: string } | null; error: { code?: string; message?: string } | null };
  rpcResult?: { data: unknown; error: { code?: string; message?: string } | null };
  removeResult?: { data: unknown[] | null; error: { message?: string } | null } | "throw";
}) {
  const uploaded: string[] = [];
  const removed: string[][] = [];
  const client: DrawingUploadClient = {
    storage: {
      from(bucket: string) {
        expect(bucket).toBe(JOB_DRAWINGS_BUCKET);
        return {
          async upload(path: string) {
            uploaded.push(path);
            return { error: opts.uploadError ?? null };
          },
          async remove(paths: string[]) {
            removed.push(paths);
            if (opts.removeResult === "throw") throw new Error("network down");
            return opts.removeResult ?? { data: [{ name: paths[0] }], error: null };
          },
        };
      },
    },
    from() {
      return {
        insert() {
          return {
            select() {
              return {
                async single() {
                  return opts.insertResult ?? { data: { id: "file-1" }, error: null };
                },
              };
            },
          };
        },
      };
    },
    async rpc() {
      return opts.rpcResult ?? { data: "file-2", error: null };
    },
  };
  return { client, uploaded, removed };
}

describe("uploadDrawingWithClient (CR-002 orphan cleanup)", () => {
  it("uploads into drawings/ folder and returns registered metadata on success", async () => {
    const { client, uploaded, removed } = mockClient({});
    const result = await uploadDrawingWithClient(client, "org-1", "job-1", pdfFile(), validateDrawing, () => "uuid-1");
    expect(result).toEqual({
      id: "file-1",
      name: "part-rev-a.pdf",
      path: "org-1/job-1/drawings/uuid-1-part-rev-a.pdf",
      bucket: JOB_DRAWINGS_BUCKET,
      revision: null,
      earlier: [],
    });
    expect(uploaded).toEqual(["org-1/job-1/drawings/uuid-1-part-rev-a.pdf"]);
    expect(removed).toEqual([]);
  });

  it("rejects invalid file before uploading anything", async () => {
    const { client, uploaded } = mockClient({});
    const bad = new File(["hi"], "notes.txt", { type: "text/plain" });
    await expect(uploadDrawingWithClient(client, "org-1", "job-1", bad, validateDrawing)).rejects.toThrow(/PDF, PNG, JPEG or WebP/);
    expect(uploaded).toEqual([]);
  });

  it("removes the uploaded file and rethrows the DB error when job_files insert fails and delete is confirmed", async () => {
    const dbErr = { code: "42501", message: "row-level security policy" };
    const { client, removed } = mockClient({
      insertResult: { data: null, error: dbErr },
      removeResult: { data: [{ name: "org-1/job-1/drawings/uuid-2-part-rev-a.pdf" }], error: null },
    });
    await expect(uploadDrawingWithClient(client, "org-1", "job-1", pdfFile(), validateDrawing, () => "uuid-2")).rejects.toBe(dbErr);
    expect(removed).toEqual([["org-1/job-1/drawings/uuid-2-part-rev-a.pdf"]]);
  });

  it("throws DrawingCleanupError and logs path when storage delete silently removes 0 rows (Release 159)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { client, removed } = mockClient({
      insertResult: { data: null, error: { code: "23505", message: "duplicate" } },
      removeResult: { data: [], error: null },
    });
    const err = await uploadDrawingWithClient(client, "org-1", "job-1", pdfFile(), validateDrawing, () => "uuid-3").catch((e) => e);
    expect(err).toBeInstanceOf(DrawingCleanupError);
    expect((err as DrawingCleanupError).cleanupFailed).toBe(true);
    expect((err as DrawingCleanupError).storagePath).toBe("org-1/job-1/drawings/uuid-3-part-rev-a.pdf");
    expect(removed).toEqual([["org-1/job-1/drawings/uuid-3-part-rev-a.pdf"]]);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining("job_files insert"), "org-1/job-1/drawings/uuid-3-part-rev-a.pdf");
    spy.mockRestore();
  });

  it("throws DrawingCleanupError when storage remove errors or throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { client } = mockClient({
      insertResult: { data: null, error: null },
      removeResult: "throw",
    });
    await expect(uploadDrawingWithClient(client, "org-1", "job-1", pdfFile(), validateDrawing, () => "uuid-4")).rejects.toBeInstanceOf(DrawingCleanupError);
    spy.mockRestore();
  });
});

describe("uploadNewRevisionWithClient (CR-002 orphan cleanup)", () => {
  const existing: DrawingRecord = {
    id: "file-1",
    name: "part-rev-a.pdf",
    path: "org-1/job-1/drawings/uuid-0-part-rev-a.pdf",
    bucket: JOB_DRAWINGS_BUCKET,
    revision: "A",
    earlier: [],
  };

  it("uploads revision and returns updated DrawingRecord on success", async () => {
    const { client, removed } = mockClient({ rpcResult: { data: "file-2", error: null } });
    const result = await uploadNewRevisionWithClient(client, "org-1", existing, "job-1", pdfFile("part-rev-b.pdf"), "B", validateDrawing, () => "uuid-5");
    expect(result).toEqual({
      id: "file-2",
      name: "part-rev-b.pdf",
      path: "org-1/job-1/drawings/uuid-5-part-rev-b.pdf",
      bucket: JOB_DRAWINGS_BUCKET,
      revision: "B",
      earlier: ["A"],
    });
    expect(removed).toEqual([]);
  });

  it("removes the uploaded file and rethrows RPC error when bump_drawing_revision fails and delete succeeds", async () => {
    const rpcErr = { code: "42501", message: "not allowed" };
    const { client, removed } = mockClient({
      rpcResult: { data: null, error: rpcErr },
      removeResult: { data: [{ name: "org-1/job-1/drawings/uuid-6-part-rev-b.pdf" }], error: null },
    });
    await expect(
      uploadNewRevisionWithClient(client, "org-1", existing, "job-1", pdfFile("part-rev-b.pdf"), "B", validateDrawing, () => "uuid-6"),
    ).rejects.toBe(rpcErr);
    expect(removed).toEqual([["org-1/job-1/drawings/uuid-6-part-rev-b.pdf"]]);
  });

  it("throws DrawingCleanupError when bump_drawing_revision fails and storage delete returns 0 rows", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { client } = mockClient({
      rpcResult: { data: null, error: { code: "55000", message: "already superseded" } },
      removeResult: { data: [], error: null },
    });
    const err = await uploadNewRevisionWithClient(client, "org-1", existing, "job-1", pdfFile("part-rev-b.pdf"), "B", validateDrawing, () => "uuid-7").catch((e) => e);
    expect(err).toBeInstanceOf(DrawingCleanupError);
    expect((err as DrawingCleanupError).storagePath).toBe("org-1/job-1/drawings/uuid-7-part-rev-b.pdf");
    spy.mockRestore();
  });
});
