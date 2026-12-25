// Module 2 worksheet interface: loaded job rows and drawing uploads -> worksheet display/edit state and registered file paths. Drawing listings require metadata and storage reads; failed registrations run compensating storage cleanup. Database and Storage guards remain authoritative.
import { fmtDateTime } from "@/lib/dates";
import { flowStatusOf } from "@/lib/job-flow";
import { DEMO_MODE } from "@/lib/demo";
import {
  DrawingCleanupError,
  type DrawingUploadClient,
  JOB_DRAWINGS_BUCKET,
  uploadDrawingWithClient,
  uploadNewRevisionWithClient,
} from "@/lib/jobs/drawing-upload";
import type { JobOpening } from "@/lib/jobs/job-opening";
import { quoteNumberForJob } from "@/lib/numbering";
import { loadOfflineSnapshot, offlineSaver, queueOffline, reportOffline, saveOfflineSnapshot } from "@/lib/offline/scope";
import { isNetworkError, stripJobMoney } from "@/lib/offline/store";
import { currentPageCompany } from "@/lib/page-company";
import { supabase } from "@/lib/supabase";

export const DRAWINGS_BUCKET = JOB_DRAWINGS_BUCKET;
/** What `listDrawings` reads of a drawing's record. */
export const DRAWING_COLUMNS = "id, ref, revision, file_name, storage_bucket, storage_path, superseded_at, created_at";
export { DrawingCleanupError };

export const DEMO_MACHINES = ["Haas VF-2", "Mazak Quick Turn", "DMG Mori NLX 2500", "Doosan DNM 4500", "Bridgeport Series 1", "Colchester Mascot 1600"];

export const CHECKLIST_ITEMS = [
  { key: "sizes_checked", label: "Sizes Checked" },
  { key: "threads_check", label: "Threads Check" },
  { key: "parts_deburred", label: "Parts Deburred" },
  { key: "parts_marked", label: "Parts Marked" },
  { key: "parts_clean", label: "Parts Clean" },
  { key: "parts_counted", label: "Parts Counted" },
] as const;

export type ChecklistKey = (typeof CHECKLIST_ITEMS)[number]["key"];
export type Checklist = Partial<Record<ChecklistKey, boolean>>;

export type JobWorksheet = {
  job_no: string;
  customer: string;
  description: string;
  customer_po: string;
  date_received: string;
  date_required: string;
  quote_ref: string;
  dimension_report_no: string;
  material_cert_no: string;
  heat_cast_no: string;
  job_time_quoted_hr: string;
  job_time_taken_hr: string;
  drawing_no: string;
  quantity_required: string;
  material_required: string;
  material_ordered: boolean;
  material_ordered_at: string;
  material_ordered_notes: string;
  material_supplier: string;
  machine_1: string;
  program_1: string;
  machine_2: string;
  program_2: string;
  machine_3: string;
  program_3: string;
  setup_time_hr: string;
  run_time_hr: string;
  improvement_comments: string;
  overrun_reasons: string;
  checklist: Checklist;
  checked_by: string;
  signed_off_by: string;
  signed_off_at: string;
};

export type WorksheetJobInfo = {
  id: string;
  job_no: string;
  customer: string;
  description: string;
  due_date?: string;
  drawings?: string[];
  /** Optional prefill used by demo data and as a fallback when the job row has no value yet. */
  customer_po?: string;
  date_received?: string;
  date_required?: string;
  quote_ref?: string;
  quantity_required?: number | string;
  drawing_no?: string;
};

/** Display check only, based on the worksheet's own loaded row, never a parent page's potentially stale status. */
export function worksheetEditCheck(role: string | null | undefined, row: Record<string, unknown> | undefined): { canEdit: boolean; completeReadOnly: boolean } {
  if (role === "admin" || role === "office") return { canEdit: true, completeReadOnly: false };
  if (role !== "workshop" || !row) return { canEdit: false, completeReadOnly: false };
  if (!(row.stage === null || typeof row.stage === "string") || !(row.inspected_at === null || typeof row.inspected_at === "string")) return { canEdit: false, completeReadOnly: false };
  const complete = flowStatusOf({ stage: row.stage, inspected_at: row.inspected_at }) === "complete";
  return { canEdit: !complete, completeReadOnly: complete };
}

/**
 * A drawing on the job. `id` is its job_files row (migration 034; none for a file uploaded before that), `bucket` where the file
 * lives (a drawing carried from the quote is a reference to the quote's file), `revision` its latest revision label and
 * `earlier` the labels of the revisions it replaced.
 */
export type DrawingFile = { name: string; path?: string; id?: string; bucket?: string; revision?: string | null; earlier?: string[]; /** The superseded revisions of this drawing, newest first, each still openable. */ previous?: PreviousRevision[] };
export type PreviousRevision = { id: string; name: string; path: string; bucket: string; revision: string | null; replacedAt: string | null };

const TEXT_FIELDS = [
  "customer_po", "date_received", "date_required", "quote_ref", "dimension_report_no", "material_cert_no", "heat_cast_no", "drawing_no",
  "material_required", "material_ordered_at", "material_ordered_notes", "material_supplier", "machine_1", "program_1", "machine_2", "program_2",
  "machine_3", "program_3", "improvement_comments", "overrun_reasons", "checked_by", "signed_off_by", "signed_off_at",
] as const;
const NUMBER_FIELDS = ["job_time_quoted_hr", "job_time_taken_hr", "quantity_required", "setup_time_hr", "run_time_hr"] as const;

/**
 * What a printed sign-off box may say (audit R5). Only a sign-off with its time is a sign-off: a name left in the box
 * after the sign-off was cleared (the checklist changed) prints as "not signed off", never as signed.
 */
export function signOffState(ws: Pick<JobWorksheet, "signed_off_by" | "signed_off_at">): { status: "signed"; name: string; at: string } | { status: "unsigned"; name: string } | { status: "blank" } {
  const name = ws.signed_off_by.trim();
  if (ws.signed_off_at) return { status: "signed", name, at: fmtDateTime(ws.signed_off_at) };
  return name ? { status: "unsigned", name } : { status: "blank" };
}

export function emptyWorksheet(info?: Partial<WorksheetJobInfo>): JobWorksheet {
  return {
    job_no: info?.job_no || "", customer: info?.customer || "", description: info?.description || "",
    customer_po: info?.customer_po || "", date_received: info?.date_received || "", date_required: info?.date_required || "",
    // Jobs carry their quote's number (J-0123 <-> QUO-0123), so the quote number can be worked out when it was not stored.
    quote_ref: info?.quote_ref || quoteNumberForJob(info?.job_no) || "", dimension_report_no: "", material_cert_no: "", heat_cast_no: "",
    job_time_quoted_hr: "", job_time_taken_hr: "", drawing_no: info?.drawing_no || "",
    quantity_required: info?.quantity_required == null ? "" : String(info.quantity_required), material_required: "", material_ordered: false,
    material_ordered_at: "", material_ordered_notes: "", material_supplier: "", machine_1: "", program_1: "", machine_2: "", program_2: "",
    machine_3: "", program_3: "", setup_time_hr: "", run_time_hr: "", improvement_comments: "", overrun_reasons: "", checklist: {},
    checked_by: "", signed_off_by: "", signed_off_at: "",
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function worksheetFromRow(row: Record<string, any>, info?: Partial<WorksheetJobInfo>): JobWorksheet {
  const ws = emptyWorksheet({
    job_no: row.job_no || row.reference || info?.job_no,
    customer: row.customer || row.customer_name || info?.customer || (row.is_internal ? "Internal" : undefined),
    description: row.description ?? info?.description,
  });
  const prefill = emptyWorksheet(info);
  for (const key of TEXT_FIELDS) ws[key] = row[key] == null ? prefill[key] : String(row[key]);
  for (const key of NUMBER_FIELDS) ws[key] = row[key] == null ? prefill[key] : String(row[key]);
  // An internal job (migration 042) never came from a quote: no quote number is guessed from its J number.
  if (!ws.quote_ref && !row.is_internal) ws.quote_ref = quoteNumberForJob(ws.job_no) || "";
  ws.date_required = ws.date_required || (/^\d{4}-\d{2}-\d{2}/.test(String(row.due_date || "")) ? String(row.due_date).slice(0, 10) : "");
  ws.material_ordered = Boolean(row.material_ordered);
  ws.checklist = row.checklist && typeof row.checklist === "object" ? row.checklist : {};
  return ws;
}

/** Columns written back to the jobs table (job_no and customer are not edited here). */
export function worksheetToPatch(ws: JobWorksheet) {
  const patch: Record<string, unknown> = { description: ws.description, material_ordered: ws.material_ordered, checklist: ws.checklist };
  for (const key of TEXT_FIELDS) patch[key] = ws[key].trim() === "" ? null : ws[key];
  for (const key of NUMBER_FIELDS) patch[key] = ws[key].trim() === "" || Number.isNaN(Number(ws[key])) ? null : Number(ws[key]);
  return patch;
}

export function isOverrun(ws: Pick<JobWorksheet, "job_time_quoted_hr" | "job_time_taken_hr">) {
  const quoted = parseFloat(ws.job_time_quoted_hr);
  const taken = parseFloat(ws.job_time_taken_hr);
  return Number.isFinite(quoted) && Number.isFinite(taken) && taken > quoted;
}

export type LoadWorksheetResult =
  | { worksheet: JobWorksheet; demo: boolean; version: number | null; row?: Record<string, unknown>; error?: undefined; offline?: boolean; syncedAt?: string }
  | { error: string; worksheet?: undefined; demo?: undefined };

/** The longest a sheet waits for its own copy to be on the device. */
export const COPY_WAIT_MS = 250;

/**
 * A sheet that shows is on the device too, so it opens again if the signal goes the next moment. The copy is written beside the reads the sheet
 * waits for anyway; storage that is slow or never answers holds the sheet up for COPY_WAIT_MS at most.
 */
async function onDevice(saving: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([saving, new Promise<void>((resolve) => { timer = setTimeout(resolve, COPY_WAIT_MS); })]);
  clearTimeout(timer);
}

/**
 * Never returns a blank worksheet for a real job: saving a blank sheet would
 * wipe the stored data. A load failure comes back as { error } instead.
 * `reading`: the read of the job's row that is on its way for this opening (lib/jobs/job-opening), when there is one.
 */
export async function loadWorksheet(info: WorksheetJobInfo, reading?: PromiseLike<{ data: Record<string, unknown> | null; error: unknown }>): Promise<LoadWorksheetResult> {
  if (!supabase) return { worksheet: emptyWorksheet(info), demo: true, version: null };
  const saveCopy = offlineSaver();
  const { data, error } = await (reading ?? supabase.from("jobs").select("*").eq("id", info.id).single());
  if (error || !data) {
    console.error(error);
    // Can't reach the server: use this device's copy from the last successful load (lib/offline), if any.
    if (isNetworkError(error)) {
      const copy = await loadOfflineSnapshot<Record<string, unknown>>(`job:${info.id}`);
      if (copy) {
        reportOffline(true, copy.syncedAt);
        return { worksheet: worksheetFromRow(copy.data, info), demo: false, version: Number(copy.data.worksheet_version ?? 0), row: copy.data, offline: true, syncedAt: copy.syncedAt };
      }
    }
    return { error: "Couldn't load this worksheet. Retry." };
  }
  await onDevice(saveCopy(`job:${info.id}`, stripJobMoney(data)));
  return { worksheet: worksheetFromRow(data, info), demo: false, version: Number(data.worksheet_version ?? 0), row: data };
}

/**
 * Offline save: the worksheet goes into the outbox with the version it was based on, and this device's copy shows
 * it straight away. It is sent when the connection is back; if someone else saved in between, both are kept.
 */
async function queueWorksheetOffline(id: string, ws: JobWorksheet, version: number) {
  const queued = await queueOffline({ kind: "worksheet", jobId: id, jobNo: ws.job_no, worksheet: ws as unknown as Record<string, unknown>, baseVersion: version });
  if (!queued) return false;
  const copy = await loadOfflineSnapshot<Record<string, unknown>>(`job:${id}`);
  if (copy) void saveOfflineSnapshot(`job:${id}`, { ...copy.data, ...worksheetToPatch(ws) });
  reportOffline(true, copy?.syncedAt);
  return true;
}

/** Someone else saved this worksheet after it was loaded here (audit D7). The local edits are kept by the caller. */
export class WorksheetConflictError extends Error {
  constructor() {
    super("Someone else saved this worksheet after you opened it. Your changes are still here: copy anything you need, then reload to see theirs.");
    this.name = "WorksheetConflictError";
  }
}

/** The job no longer exists here, or this person can no longer edit it (audit A12). */
export class WorksheetMissingError extends Error {
  constructor() {
    super("This job can't be saved: it no longer exists or you no longer have access to it. Your changes are still here.");
    this.name = "WorksheetMissingError";
  }
}

/**
 * Saves only if the worksheet is still at the version that was loaded, and only reports success when exactly one
 * row was written; returns the saved row and its new version. Zero rows is a conflict (row still there, newer
 * version) or missing/denied, never "saved".
 */
export async function saveWorksheet(id: string, ws: JobWorksheet, version: number | null, { queueWhenOffline = true } = {}) {
  if (!supabase) {
    if (DEMO_MODE) return { demo: true as const, version: null, row: null };
    throw new Error("Supabase is not configured.");
  }
  if (version === null) throw new WorksheetMissingError();
  const { data, error } = await supabase.from("jobs").update(worksheetToPatch(ws)).eq("id", id).eq("worksheet_version", version).select("*");
  if (error) {
    if (queueWhenOffline && isNetworkError(error) && (await queueWorksheetOffline(id, ws, version))) return { demo: false as const, version, row: null, queued: true as const };
    throw error;
  }
  if (data?.length === 1) return { demo: false as const, version: Number(data[0].worksheet_version ?? version + 1), row: data[0] as Record<string, unknown> };
  const { data: current } = await supabase.from("jobs").select("id, worksheet_version").eq("id", id).maybeSingle();
  // Still there at a newer version: someone else saved. Same version but nothing written: not allowed to edit it.
  if (current && Number(current.worksheet_version) !== version) throw new WorksheetConflictError();
  throw new WorksheetMissingError();
}

export type MachineNamesResult =
  | { status: "loaded"; names: string[] }
  | { status: "unavailable" };

export type MachineNameReader = {
  from(table: "machines"): {
    select(columns: "*"): PromiseLike<{ data: Record<string, unknown>[] | null; error: unknown }>;
  };
};

/**
 * Inputs: optional Supabase reader for the machines table.
 * Outputs: explicit loaded machine names list or `{ status: "unavailable" }` so retrieval failures never look like an empty machine list.
 * Boundary: Module 2 (Workshop & Jobs) only; preserves loadMachineNames() for existing callers.
 */
export async function loadMachineNamesResult(
  client: MachineNameReader | null = supabase as unknown as MachineNameReader | null,
  demoMode: boolean = DEMO_MODE,
): Promise<MachineNamesResult> {
  try {
    if (!client) {
      return demoMode ? { status: "loaded", names: DEMO_MACHINES } : { status: "unavailable" };
    }
    const { data, error } = await client.from("machines").select("*");
    if (error) return { status: "unavailable" };
    const names = (data || []).map((row) => String(row.name || row.machine_name || row.machine || "")).filter(Boolean);
    return { status: "loaded", names: names.length || !demoMode ? names : DEMO_MACHINES };
  } catch {
    return demoMode ? { status: "loaded", names: DEMO_MACHINES } : { status: "unavailable" };
  }
}

export async function loadMachineNames(): Promise<string[]> {
  const result = await loadMachineNamesResult();
  return result.status === "loaded" ? result.names : [];
}

async function loadOrganizationId(): Promise<string | null> {
  if (!supabase) return null;
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return null;
  // The company of this sign-in session, as the database sees it (not the profile's copy).
  const { data } = await supabase.rpc("current_user_organization_id");
  return typeof data === "string" ? data : null;
}

/**
 * The job's drawings: the rows in job_files (current revision of each, the labels of the ones it replaced) plus any file in the
 * job's own folder that has no row yet (uploaded before migration 034). Returns null if metadata or storage is unavailable.
 * `opening`: the reads this opening of the job already makes. The job's own row then names the company its folder is under, and must be this page's:
 * a folder listed for the page's company beside that read is used only when the row names the same one.
 */
export async function listDrawings(jobId: string, opening?: (Pick<JobOpening, "row"> & Partial<Pick<JobOpening, "drawingRows" | "drawingFolder">>) | null): Promise<DrawingFile[] | null> {
  try {
    if (!supabase) return null;
    const readRows = () => supabase!.from("job_files").select(DRAWING_COLUMNS).eq("job_id", jobId).eq("kind", "drawing").order("created_at").order("id");
    const filesRead = Promise.resolve((opening?.drawingRows?.() as ReturnType<typeof readRows> | undefined) ?? readRows());
    const folderRead = opening?.drawingFolder?.() ?? null;
    const owner = (await opening?.row())?.data?.organization_id;
    const orgId = typeof owner === "string" && owner === currentPageCompany() ? owner : await loadOrganizationId();
    if (!orgId) return null;
    const folder = `${orgId}/${jobId}`;
    const [{ data: rows, error: rowsError }, { data, error }] = await Promise.all([
      filesRead,
      Promise.resolve(folderRead).then((read) => (read?.company === orgId ? read.listed : supabase!.storage.from(DRAWINGS_BUCKET).list(folder))),
    ]);
    if (rowsError || error) return null;
    const registered = new Set<string>();
    const current: DrawingFile[] = [];
    const earlier = new Map<string, string[]>();
    const previous = new Map<string, PreviousRevision[]>();
    for (const row of rows ?? []) {
      registered.add(`${row.storage_bucket}/${row.storage_path}`);
      if (row.superseded_at) {
        earlier.set(row.ref, [...(earlier.get(row.ref) ?? []), row.revision || "no label"]);
        previous.set(row.ref, [{ id: row.id, name: row.file_name, path: row.storage_path, bucket: row.storage_bucket, revision: row.revision ?? null, replacedAt: row.superseded_at ?? null }, ...(previous.get(row.ref) ?? [])]);
      } else {
        current.push({ id: row.id, name: row.file_name, path: row.storage_path, bucket: row.storage_bucket, revision: row.revision, earlier: [] });
      }
    }
    for (const drawing of current) {
      const ref = (rows ?? []).find((row) => row.id === drawing.id)?.ref ?? "";
      drawing.earlier = earlier.get(ref) ?? [];
      drawing.previous = previous.get(ref) ?? [];
    }
    // Folders (inspection photos, certs) come back as entries without an id; only files are drawings.
    const loose = (data || [])
      .filter((file) => file.id && file.name !== ".emptyFolderPlaceholder" && !registered.has(`${DRAWINGS_BUCKET}/${folder}/${file.name}`))
      .map((file): DrawingFile => ({ name: file.name.replace(/^\d{13}-/, ""), path: `${folder}/${file.name}`, bucket: DRAWINGS_BUCKET }));
    return [...current, ...loose];
  } catch {
    return null;
  }
}

export const MAX_DRAWING_BYTES = 20 * 1024 * 1024;
const DRAWING_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"];

/** Client-side check before upload (the bucket enforces the same limits in migration 006). Returns an error message or null. */
export function validateDrawing(file: File): string | null {
  if (!DRAWING_TYPES.includes(file.type)) return `${file.name}: only PDF, PNG, JPEG or WebP files are allowed.`;
  if (file.size > MAX_DRAWING_BYTES) return `${file.name}: files must be 20MB or smaller.`;
  return null;
}

export async function uploadDrawing(jobId: string, file: File): Promise<DrawingFile> {
  const problem = validateDrawing(file);
  if (problem) throw new Error(problem);
  const orgId = await loadOrganizationId();
  if (!supabase || !orgId) throw new Error("Storage is not available.");
  return uploadDrawingWithClient(supabase as unknown as DrawingUploadClient, orgId, jobId, file, validateDrawing);
}

/** The job's worksheet version now. A drawing revision raises it (migration 034), so the open worksheet takes the new one. */
export async function currentWorksheetVersion(jobId: string): Promise<number | null> {
  if (!supabase) return null;
  const { data } = await supabase.from("jobs").select("worksheet_version").eq("id", jobId).maybeSingle();
  return data ? Number(data.worksheet_version) : null;
}

/**
 * What the job's inspection requires before a pass (migration 034): its certificates attached, its checklist ticked; and (082) whether
 * it is traceable (its material cert no. and heat/cast no. before a pass). Admin and office.
 */
export async function setInspectionRequirements(jobId: string, patch: { certs_required?: boolean; checklist_required?: boolean; traceable?: boolean }): Promise<void> {
  if (!supabase) throw new Error("Storage is not available.");
  const { data, error } = await supabase.from("jobs").update(patch).eq("id", jobId).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("That couldn't be saved: only admin and office staff change what an inspection requires.");
}

/** The traceability numbers a pass on a traceable job needs (082) that the worksheet doesn't have yet, as people name them. */
export function missingTraceability(ws: Pick<JobWorksheet, "material_cert_no" | "heat_cast_no">): string[] {
  return [!ws.material_cert_no?.trim() ? "Material Cert #" : "", !ws.heat_cast_no?.trim() ? "Heat / Cast #" : ""].filter(Boolean);
}

/** Sets a drawing's first revision label (an admin approves it). A label already set is never changed: the next revision is a new file. */
export async function setDrawingRevision(id: string, revision: string): Promise<void> {
  if (!supabase) throw new Error("Storage is not available.");
  const label = revision.trim();
  if (!label) throw new Error("Give the revision.");
  if (label.length > 20) throw new Error("A revision is at most 20 characters.");
  const { data, error } = await supabase.from("job_files").update({ revision: label }).eq("id", id).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("That drawing couldn't be updated: it has been replaced, or you can't change it.");
}

/** Uploads a newer revision of a drawing and makes it the current one (bump_drawing_revision); the old file stays listed as replaced. */
export async function uploadNewRevision(drawing: DrawingFile, jobId: string, file: File, revision: string): Promise<DrawingFile> {
  if (!drawing.id) throw new Error("This drawing has no revision record yet. Open the worksheet again and retry.");
  if (!revision.trim()) throw new Error("Give the new revision first.");
  const problem = validateDrawing(file);
  if (problem) throw new Error(problem);
  const orgId = await loadOrganizationId();
  if (!supabase || !orgId) throw new Error("Storage is not available.");
  return uploadNewRevisionWithClient(supabase as unknown as DrawingUploadClient, orgId, drawing, jobId, file, revision, validateDrawing);
}

/** Signed link that downloads the file (not rendered inline) under its original name. */
export async function drawingUrl(path: string, name: string, bucket: string = DRAWINGS_BUCKET): Promise<string> {
  if (!supabase) throw new Error("Storage is not available.");
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 300, { download: name });
  if (error || !data) throw error ?? new Error("Could not create download link.");
  return data.signedUrl;
}
