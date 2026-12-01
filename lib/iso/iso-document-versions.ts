/**
 * BOUNDARY (module 9, ISO templates; owner-approved exception to "no saved documents / no SQL", 26 Nov). Reads and writes the append-only ISO
 * document versions through the database proposal p175 (table iso_document_versions, functions save_iso_document and approve_iso_document).
 * Inputs: a document id, text, a change note, an approver name. Outputs: typed results; nothing here throws.
 * Must not change: it never updates or deletes a row (a save is the function's new version; approval is the function's single transition);
 * company, person and the person's display name are decided by the database from the session, never sent from here; reads are SELECTs under
 * the signed-in admin's own session (row-level security: that company only) and are also filtered to the session company; a read result is
 * one of three statuses: "ok", "not_applied" (ONLY the migration-missing errors: Postgres 42P01, PostgREST PGRST205 or the iso_document_versions
 * schema-cache message; the callers then fall back to the read-only generated drafts) or "error" (every other failure: database, RLS/permission,
 * timeout, parse, cap reached, wrong company). The callers FAIL CLOSED on "error": incomplete warning, every export off, never the generated drafts. Nothing is audited here: the database functions write the audit rows (no document text in them).
 */
import { ISO_DOCUMENTS } from "@/lib/iso/document-list";
import { isoErrorText, parseBody, whichVersionPrints, type IsoBody, type IsoVersion, type IsoVersionMeta } from "@/lib/iso/editable-document";
import { ISO_LOAD_LIMIT_MS, settleWithin } from "@/lib/iso/load-iso-evidence-safe";
import { supabase } from "@/lib/supabase";
import { getCurrentOrganizationId } from "@/lib/supabase-business";

export const ISO_VERSION_META_COLUMNS = "id, doc_id, version, status, change_note, restored_from, created_by, created_by_name, created_at, approved_by_name, approved_at";
/** More than nine documents times any realistic number of saves; reached means the list is cut short and is reported as unavailable rather than guessed. */
export const ISO_VERSION_READ_CAP = 2000;

export type IsoReadStatus = "ok" | "not_applied" | "error";
export type VersionsResult = { ok: true; status: "ok"; versions: IsoVersionMeta[] } | { ok: false; status: "not_applied" | "error" };
export type VersionResult = { ok: true; status: "ok"; version: IsoVersion } | { ok: false; status: "error" };
export type PrintVersions = Map<string, { kind: "approved" | "draft"; version: IsoVersion }>;
export type PrintVersionsResult = { ok: true; status: "ok"; byDoc: PrintVersions } | { ok: false; status: "error" };

/** True only for "the iso_document_versions migration is not applied yet": Postgres 42P01 (undefined_table), PostgREST PGRST205 (table not in schema cache),
 *  or the schema-cache / does-not-exist message that names iso_document_versions. Permission (42501), timeout, parse and every other error are NOT this. */
export function isMigrationNotApplied(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: unknown; message?: unknown };
  const code = typeof e.code === "string" ? e.code : "";
  if (code === "42P01" || code === "PGRST205") return true;
  const message = typeof e.message === "string" ? e.message : "";
  return /iso_document_versions/i.test(message) && /(schema cache|does not exist)/i.test(message);
}

const ERR = { ok: false, status: "error" } as const;
const NOT_APPLIED = { ok: false, status: "not_applied" } as const;
export type WriteResult = { ok: true; version: number } | { ok: false; message: string };

const NINE = new Set(ISO_DOCUMENTS.map((d) => d.id));

function asMeta(row: Record<string, unknown>): IsoVersionMeta | null {
  if (typeof row.id !== "string" || typeof row.doc_id !== "string" || !NINE.has(row.doc_id) || typeof row.version !== "number") return null;
  if (row.status !== "draft" && row.status !== "approved") return null;
  return {
    id: row.id, doc_id: row.doc_id, version: row.version, status: row.status,
    change_note: typeof row.change_note === "string" ? row.change_note : null,
    restored_from: typeof row.restored_from === "number" ? row.restored_from : null,
    created_by: String(row.created_by ?? ""), created_by_name: String(row.created_by_name ?? ""), created_at: String(row.created_at ?? ""),
    approved_by_name: typeof row.approved_by_name === "string" ? row.approved_by_name : null,
    approved_at: typeof row.approved_at === "string" ? row.approved_at : null,
  };
}

/** Every saved version of the nine documents for this company, without the text. Status "not_applied" only for the migration-missing errors; any other failure is "error".
 *  expectedOrg (when given) must equal the session company or the read is an "error". */
export async function loadIsoVersionMetas(expectedOrg?: string): Promise<VersionsResult> {
  const db = supabase;
  if (!db) return ERR;
  return settleWithin<VersionsResult>((async () => {
    try {
      const org = await getCurrentOrganizationId();
      if (!org || (expectedOrg !== undefined && org !== expectedOrg)) return ERR;
      const { data, error } = await db.from("iso_document_versions").select(ISO_VERSION_META_COLUMNS).eq("organization_id", org).order("doc_id").order("version", { ascending: false }).limit(ISO_VERSION_READ_CAP);
      if (error) return isMigrationNotApplied(error) ? NOT_APPLIED : ERR;
      if (!Array.isArray(data) || data.length >= ISO_VERSION_READ_CAP) return ERR;
      const versions: IsoVersionMeta[] = [];
      for (const row of data as Record<string, unknown>[]) {
        const m = asMeta(row);
        if (!m) return ERR;
        versions.push(m);
      }
      return { ok: true, status: "ok", versions } as const;
    } catch { return { ok: false, status: "error" } as const; }
  })(), ISO_LOAD_LIMIT_MS, ERR);
}

/** One version with its text. */
export async function loadIsoVersion(docId: string, version: number, expectedOrg?: string): Promise<VersionResult> {
  const db = supabase;
  if (!db || !NINE.has(docId)) return ERR;
  return settleWithin<VersionResult>((async () => {
    try {
      const org = await getCurrentOrganizationId();
      if (!org || (expectedOrg !== undefined && org !== expectedOrg)) return ERR;
      const { data, error } = await db.from("iso_document_versions").select(`${ISO_VERSION_META_COLUMNS}, body`).eq("organization_id", org).eq("doc_id", docId).eq("version", version).maybeSingle();
      const meta = !error && data ? asMeta(data as Record<string, unknown>) : null;
      const body = meta ? parseBody((data as { body?: unknown }).body) : null;
      return meta && body ? ({ ok: true, status: "ok", version: { ...meta, body } } as const) : ERR;
    } catch { return { ok: false, status: "error" } as const; }
  })(), ISO_LOAD_LIMIT_MS, ERR);
}

/** The text of the versions that print (latest approved, else latest saved draft, per document), keyed by document id. A document with none saved is absent. Any failure is status "error" (the versions exist, so a failed read is never "not applied"). */
export async function loadPrintVersions(metas: readonly IsoVersionMeta[], expectedOrg?: string): Promise<PrintVersionsResult> {
  const db = supabase;
  if (!db) return ERR;
  const chosen = ISO_DOCUMENTS.map((d) => ({ id: d.id, choice: whichVersionPrints(metas.filter((m) => m.doc_id === d.id)) })).filter((c) => c.choice.kind !== "generated");
  if (!chosen.length) return { ok: true, status: "ok", byDoc: new Map() };
  return settleWithin<PrintVersionsResult>((async () => {
    try {
      const org = await getCurrentOrganizationId();
      if (!org || (expectedOrg !== undefined && org !== expectedOrg)) return ERR;
      const ids = chosen.map((c) => c.choice.version!.id);
      const { data, error } = await db.from("iso_document_versions").select(`${ISO_VERSION_META_COLUMNS}, body`).eq("organization_id", org).in("id", ids);
      if (error || !Array.isArray(data)) return ERR;
      const byDoc: PrintVersions = new Map();
      for (const c of chosen) {
        const row = (data as Record<string, unknown>[]).find((r) => r.id === c.choice.version!.id);
        const meta = row ? asMeta(row) : null;
        const body = row ? parseBody(row.body) : null;
        if (!meta || !body) return ERR;
        byDoc.set(c.id, { kind: c.choice.kind as "approved" | "draft", version: { ...meta, body } });
      }
      return { ok: true, status: "ok", byDoc } as const;
    } catch { return { ok: false, status: "error" } as const; }
  })(), ISO_LOAD_LIMIT_MS, ERR);
}

type RpcRow = { version?: unknown } | null;

/** Saves `body` as a NEW draft version. baseVersion is the latest version the editor saw (0 when none): a newer one is refused. */
export async function saveIsoVersion(args: { docId: string; body: IsoBody; note: string; baseVersion: number; restoredFrom?: number | null }): Promise<WriteResult> {
  const db = supabase;
  if (!db) return { ok: false, message: "Editing is not available in this mode." };
  try {
    const { data, error } = await db.rpc("save_iso_document", { p_doc_id: args.docId, p_body: args.body, p_change_note: args.note.trim() || null, p_base_version: args.baseVersion, p_restored_from: args.restoredFrom ?? null });
    const version = (data as RpcRow)?.version;
    if (error || typeof version !== "number") return { ok: false, message: isoErrorText(error, "save") };
    return { ok: true, version };
  } catch { return { ok: false, message: isoErrorText(null, "save") }; }
}

/** Marks one draft version Approved with the typed approver name (the database stamps the time and the signed-in person). */
export async function approveIsoVersion(args: { docId: string; version: number; approverName: string }): Promise<WriteResult> {
  const db = supabase;
  if (!db) return { ok: false, message: "Editing is not available in this mode." };
  try {
    const { data, error } = await db.rpc("approve_iso_document", { p_doc_id: args.docId, p_version: args.version, p_approver_name: args.approverName.trim() });
    const version = (data as RpcRow)?.version;
    if (error || typeof version !== "number") return { ok: false, message: isoErrorText(error, "approve") };
    return { ok: true, version };
  } catch { return { ok: false, message: isoErrorText(null, "approve") }; }
}
