/**
 * Inputs: Supabase-shaped storage/database client, organization/job IDs, validated drawing File, and optional revision metadata.
 * Outputs: registered DrawingFile metadata, or compensating storage cleanup / DrawingCleanupError when registration fails.
 * Must not change: registered path prefix `${orgId}/${jobId}/drawings/...` (stays out of loose-drawing folder), file validation, and 0-row Storage delete verification (Release 159).
 */

export type DrawingRecord = {
  id?: string;
  name: string;
  path: string;
  bucket: string;
  revision?: string | null;
  earlier?: string[];
};

export const JOB_DRAWINGS_BUCKET = "job-drawings";

/** Raised when registering an uploaded drawing or revision failed and compensating storage removal could not confirm deletion. */
export class DrawingCleanupError extends Error {
  readonly cleanupFailed = true as const;
  readonly storagePath: string;
  constructor(storagePath: string) {
    super("The drawing could not be registered, and the uploaded file could not be removed from storage automatically. Ask an admin to check job-drawings storage.");
    this.name = "DrawingCleanupError";
    this.storagePath = storagePath;
  }
}

export type DrawingUploadClient = {
  storage: {
    from(bucket: string): {
      upload(path: string, file: File, options?: { contentType?: string }): Promise<{ error: { message?: string } | null }>;
      remove(paths: string[]): Promise<{ data: unknown[] | null; error: { message?: string } | null }>;
    };
  };
  from(table: "job_files"): {
    insert(row: Record<string, unknown>): {
      select(columns: string): {
        single(): PromiseLike<{ data: { id?: string } | null; error: { code?: string; message?: string; hint?: string } | null }>;
      };
    };
  };
  rpc(
    fn: "bump_drawing_revision",
    args: { p_file: string; p_revision: string; p_file_name: string; p_storage_path: string },
  ): PromiseLike<{ data: unknown; error: { code?: string; message?: string; hint?: string } | null }>;
};

export function sanitizeDrawingName(fileName: string): string {
  return fileName.replace(/[^\w.\- ()]/g, "_");
}

/** Registered uploads live below the folder used to discover loose legacy drawings. */
export function buildDrawingPath(orgId: string, jobId: string, safeName: string, id: () => string = () => crypto.randomUUID()): string {
  return `${orgId}/${jobId}/drawings/${id()}-${safeName}`;
}

async function removeUnregisteredDrawing(
  bucket: ReturnType<DrawingUploadClient["storage"]["from"]>,
  path: string,
  context: string,
): Promise<boolean> {
  try {
    const removed = await bucket.remove([path]);
    const confirmed = !removed.error && Array.isArray(removed.data) && removed.data.length > 0;
    if (!confirmed && typeof console !== "undefined") {
      console.error(`[job-worksheet] failed to remove unregistered drawing upload (${context})`, path);
    }
    return confirmed;
  } catch {
    if (typeof console !== "undefined") {
      console.error(`[job-worksheet] failed to remove unregistered drawing upload (${context})`, path);
    }
    return false;
  }
}

/**
 * Uploads a job drawing to `job-drawings/${orgId}/${jobId}/drawings/...` and registers its `job_files` row.
 * If database registration fails or returns no id, attempts compensating storage removal and verifies at least
 * one object was removed (catching silent 0-row RLS DELETE refusals such as Release 159).
 */
export async function uploadDrawingWithClient(
  client: DrawingUploadClient,
  orgId: string,
  jobId: string,
  file: File,
  validate: (file: File) => string | null,
  makeId: () => string = () => crypto.randomUUID(),
): Promise<DrawingRecord> {
  const problem = validate(file);
  if (problem) throw new Error(problem);
  const name = sanitizeDrawingName(file.name);
  const path = buildDrawingPath(orgId, jobId, name, makeId);
  const bucket = client.storage.from(JOB_DRAWINGS_BUCKET);
  const { error } = await bucket.upload(path, file, { contentType: file.type });
  if (error) throw error;
  const { data, error: rowError } = await client.from("job_files").insert({
    organization_id: orgId,
    job_id: jobId,
    kind: "drawing",
    ref: name.replace(/\.[^.]*$/, "") || name,
    file_name: name,
    storage_bucket: JOB_DRAWINGS_BUCKET,
    storage_path: path,
  }).select("id").single();
  if (rowError || !data?.id) {
    const cleaned = await removeUnregisteredDrawing(bucket, path, "job_files insert");
    if (!cleaned) throw new DrawingCleanupError(path);
    throw rowError ?? new Error("Drawing registration returned no record.");
  }
  return { id: data.id, name, path, bucket: JOB_DRAWINGS_BUCKET, revision: null, earlier: [] };
}

/**
 * Uploads a newer revision of an existing drawing and registers it via `bump_drawing_revision`.
 * If the RPC fails or returns no id, attempts compensating storage removal with 0-row verification.
 */
export async function uploadNewRevisionWithClient(
  client: DrawingUploadClient,
  orgId: string,
  drawing: Pick<DrawingRecord, "id" | "revision" | "earlier">,
  jobId: string,
  file: File,
  revision: string,
  validate: (file: File) => string | null,
  makeId: () => string = () => crypto.randomUUID(),
): Promise<DrawingRecord> {
  if (!drawing.id) throw new Error("This drawing has no revision record yet. Open the worksheet again and retry.");
  const trimmedRevision = revision.trim();
  if (!trimmedRevision) throw new Error("Give the new revision first.");
  const problem = validate(file);
  if (problem) throw new Error(problem);
  const name = sanitizeDrawingName(file.name);
  const path = buildDrawingPath(orgId, jobId, name, makeId);
  const bucket = client.storage.from(JOB_DRAWINGS_BUCKET);
  const { error } = await bucket.upload(path, file, { contentType: file.type });
  if (error) throw error;
  const { data, error: rpcError } = await client.rpc("bump_drawing_revision", {
    p_file: drawing.id,
    p_revision: trimmedRevision,
    p_file_name: name,
    p_storage_path: path,
  });
  if (rpcError || typeof data !== "string" || !data) {
    const cleaned = await removeUnregisteredDrawing(bucket, path, "bump_drawing_revision");
    if (!cleaned) throw new DrawingCleanupError(path);
    throw rpcError ?? new Error("Drawing revision registration returned no record.");
  }
  return {
    id: data,
    name,
    path,
    bucket: JOB_DRAWINGS_BUCKET,
    revision: trimmedRevision,
    earlier: [...(drawing.earlier ?? []), drawing.revision || "no label"],
  };
}
