// ISO editable documents: "migration not applied" keeps the generated-draft fallback; every real failure (database, permission/RLS, timeout, parse) is status "error"
// and the pages fail closed (incomplete warning, every export off). #646's iso-export-ready and iso-load-safe protections are pinned in their own tests and here.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { data: unknown; error: unknown } | "hang" | "throw";
const state: { reply: Reply; org: string | null } = { reply: { data: [], error: null }, org: "org-a" };

vi.mock("@/lib/supabase-business", () => ({ getCurrentOrganizationId: async () => state.org }));
vi.mock("@/lib/supabase", () => {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "in", "limit"]) chain[m] = () => chain;
  chain.maybeSingle = () => run();
  chain.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej);
  const run = (): Promise<unknown> => {
    if (state.reply === "hang") return new Promise(() => {});
    if (state.reply === "throw") return Promise.reject(new Error("network"));
    return Promise.resolve(state.reply);
  };
  return { supabase: { from: () => chain, rpc: () => run() } };
});

import { isoReadIsComplete, isoVersionsReadAllowsExport } from "@/lib/iso/iso-export-ready";
import { isMigrationNotApplied, loadIsoVersion, loadIsoVersionMetas, loadPrintVersions } from "@/lib/iso/iso-document-versions";
import { ISO_COMPANY_CHANGED_MESSAGE, verifyCompanyBeforeWrite } from "@/lib/iso/iso-write-guard";
import { failedIsoEvidence } from "@/lib/iso/load-iso-evidence-safe";

const goodRow = { id: "v1", doc_id: "records-index", version: 1, status: "draft", change_note: null, restored_from: null, created_by: "u", created_by_name: "N", created_at: "2026-11-01", approved_by_name: null, approved_at: null };
const DOC = "records-index";

beforeEach(() => { state.reply = { data: [], error: null }; state.org = "org-a"; vi.useRealTimers(); });

describe("isMigrationNotApplied", () => {
  it("is true only for the migration-missing errors", () => {
    expect(isMigrationNotApplied({ code: "42P01", message: 'relation "public.iso_document_versions" does not exist' })).toBe(true);
    expect(isMigrationNotApplied({ code: "PGRST205", message: "Could not find the table" })).toBe(true);
    expect(isMigrationNotApplied({ message: "Could not find the table 'public.iso_document_versions' in the schema cache" })).toBe(true);
  });
  it("is false for permission, database, timeout and unrelated errors", () => {
    expect(isMigrationNotApplied({ code: "42501", message: "permission denied for table iso_document_versions" })).toBe(false);
    expect(isMigrationNotApplied({ code: "57014", message: "canceling statement due to statement timeout" })).toBe(false);
    expect(isMigrationNotApplied({ code: "PGRST301", message: "JWT expired" })).toBe(false);
    expect(isMigrationNotApplied({ message: 'relation "other_table" does not exist' })).toBe(false);
    expect(isMigrationNotApplied(null)).toBe(false);
    expect(isMigrationNotApplied("42P01")).toBe(false);
  });
});

describe("loadIsoVersionMetas status", () => {
  it.each([
    ["42P01", { code: "42P01", message: 'relation "iso_document_versions" does not exist' }],
    ["PGRST205", { code: "PGRST205", message: "Could not find the table 'public.iso_document_versions' in the schema cache" }],
    ["schema-cache message only", { message: "Could not find the table 'public.iso_document_versions' in the schema cache" }],
  ])("not applied (%s) is status not_applied (generated-draft fallback)", async (_n, error) => {
    state.reply = { data: null, error };
    expect(await loadIsoVersionMetas("org-a")).toEqual({ ok: false, status: "not_applied" });
  });

  it("no saved version is status ok with an empty list (generated drafts, editing on)", async () => {
    expect(await loadIsoVersionMetas("org-a")).toEqual({ ok: true, status: "ok", versions: [] });
  });
  it("saved versions are status ok", async () => {
    state.reply = { data: [goodRow], error: null };
    const r = await loadIsoVersionMetas("org-a");
    expect(r.status).toBe("ok");
    expect(r.ok && r.versions).toHaveLength(1);
  });

  it.each([
    ["permission / RLS", { code: "42501", message: "permission denied for table iso_document_versions" }],
    ["database", { code: "XX000", message: "internal error" }],
    ["statement timeout", { code: "57014", message: "canceling statement due to statement timeout" }],
    ["auth", { code: "PGRST301", message: "JWT expired" }],
  ])("%s error is status error", async (_n, error) => {
    state.reply = { data: null, error };
    expect(await loadIsoVersionMetas("org-a")).toEqual({ ok: false, status: "error" });
  });
  it("a thrown read is status error", async () => {
    state.reply = "throw";
    expect(await loadIsoVersionMetas("org-a")).toEqual({ ok: false, status: "error" });
  });
  it("a read that never answers times out as status error", async () => {
    vi.useFakeTimers();
    state.reply = "hang";
    const p = loadIsoVersionMetas("org-a");
    await vi.advanceTimersByTimeAsync(21_000);
    expect(await p).toEqual({ ok: false, status: "error" });
  });
  it("parse errors (bad row, non-array, cut-short list) are status error", async () => {
    state.reply = { data: [{ ...goodRow, status: "weird" }], error: null };
    expect((await loadIsoVersionMetas("org-a")).status).toBe("error");
    state.reply = { data: { not: "an array" }, error: null };
    expect((await loadIsoVersionMetas("org-a")).status).toBe("error");
    state.reply = { data: Array.from({ length: 2000 }, () => goodRow), error: null };
    expect((await loadIsoVersionMetas("org-a")).status).toBe("error");
  });
  it("a missing or different company is status error", async () => {
    state.org = null;
    expect((await loadIsoVersionMetas("org-a")).status).toBe("error");
    state.org = "org-b";
    expect((await loadIsoVersionMetas("org-a")).status).toBe("error");
  });
});

describe("loadIsoVersion / loadPrintVersions status", () => {
  it("an unreadable body or a database error is status error (never not_applied)", async () => {
    state.reply = { data: { ...goodRow, body: "not a body" }, error: null };
    expect((await loadIsoVersion(DOC, 1, "org-a")).status).toBe("error");
    state.reply = { data: null, error: { code: "42P01", message: "relation does not exist" } };
    expect((await loadIsoVersion(DOC, 1, "org-a")).status).toBe("error");
    const meta = { ...goodRow, doc_id: DOC } as never;
    state.reply = { data: null, error: { code: "42501", message: "permission denied" } };
    expect((await loadPrintVersions([meta], "org-a")).status).toBe("error");
  });
  it("a different company is status error", async () => {
    state.org = "org-b";
    expect((await loadIsoVersion(DOC, 1, "org-a")).status).toBe("error");
  });
});

describe("export gating", () => {
  it("only ok and not_applied allow an export; error, missing and unknown block it", () => {
    expect(isoVersionsReadAllowsExport("ok")).toBe(true);
    expect(isoVersionsReadAllowsExport("not_applied")).toBe(true);
    expect(isoVersionsReadAllowsExport("error")).toBe(false);
    expect(isoVersionsReadAllowsExport(null)).toBe(false);
    expect(isoVersionsReadAllowsExport(undefined)).toBe(false);
  });
  it("#646 protections still hold: a complete read needs the company, both company checks, the profile and a clean evidence read", () => {
    const company = { name: "Co" } as never;
    const ok = { ...failedIsoEvidence(), unread: [] as string[] };
    expect(isoReadIsComplete("a", "a", "a", company, ok)).toBe(true);
    expect(isoReadIsComplete("a", "a", "a", company, failedIsoEvidence())).toBe(false);
    expect(isoReadIsComplete("a", "b", "a", company, ok)).toBe(false);
    expect(isoReadIsComplete("a", "a", "b", company, ok)).toBe(false);
    expect(isoReadIsComplete("a", "a", "a", null, ok)).toBe(false);
  });
});

describe("pages fail closed (source pins)", () => {
  const pack = readFileSync("components/iso/iso-pack-view.tsx", "utf8");
  const editor = readFileSync("components/iso/iso-document-editor.tsx", "utf8");
  for (const [name, src] of [["pack page", pack], ["editor", editor]] as const) {
    it(`${name}: keeps #646's tenant, completeness, staleness and export gating`, () => {
      expect(src).toContain("isoReadIsComplete(");
      expect(src).toContain("isoVersionsReadAllowsExport(");
      expect(src).toContain("failedIsoEvidence()");
      expect(src).toContain("getCurrentOrganizationId()");
      expect(src).toContain("loadCompanyProfile(true)");
      expect(src).toContain("latestRequest.current");
      expect(src).toContain("canExport");
      expect(src).toContain('data-testid="iso-incomplete"');
      expect(src).toContain("loadIsoVersionMetas(orgId)");
    });
    it(`${name}: never falls back to the app shell's company profile`, () => {
      expect(src).not.toContain("useCompanyProfile");
      expect(src).not.toContain("sharedCompany");
    });
  }
  it("pack page: every export button is gated on canExport", () => {
    expect(pack).toMatch(/disabled=\{!canExport\} onClick=\{\(\) => void downloadPack\(\)\}/);
    expect(pack).toMatch(/disabled=\{!canExport\} onClick=\{\(\) => void downloadDocument\(d\.id\)\}/);
    expect(pack).toMatch(/disabled=\{!canExport\} onClick=\{\(\) => void downloadChecklist\(\)\}/);
    expect(pack).toContain("if (canExport) void exportSpreadsheet(");
  });
  it("editor: the PDF buttons are gated on canExport and download() re-checks it", () => {
    expect(editor).not.toMatch(/disabled=\{busy\} onClick=\{\(\) => void download\(\)\}/);
    expect((editor.match(/disabled=\{!canExport\} onClick=\{\(\) => void download\(\)\}/g) ?? []).length).toBe(2);
    expect(editor).toMatch(/async function download\(\) \{\s+if \(!canExport \|\| latestRequest\.current !== requestKey\) return;/);
  });
  it("an error status is never treated as the generated-draft fallback", () => {
    for (const src of [pack, editor]) expect(src).not.toMatch(/status === "error"[^\n]*generated/);
    expect(pack).toContain('metas.status === "ok" ? (print?.status ?? "error") : metas.status');
    expect(editor).toContain('latest.status !== "ok" ? "error" : metas.status');
  });
});

describe("tenant-switch write check (verifyCompanyBeforeWrite)", () => {
  it("allows the write only when the current company is the one the editor loaded for", async () => {
    expect(await verifyCompanyBeforeWrite("org-a", async () => "org-a", 100)).toEqual({ ok: true });
  });
  it("refuses when the company changed in another tab", async () => {
    expect(await verifyCompanyBeforeWrite("org-a", async () => "org-b", 100)).toEqual({ ok: false, message: ISO_COMPANY_CHANGED_MESSAGE });
  });
  it("refuses when the company is missing, the read throws or rejects, or the expected company is empty", async () => {
    expect((await verifyCompanyBeforeWrite("org-a", async () => null, 100)).ok).toBe(false);
    expect((await verifyCompanyBeforeWrite("org-a", async () => undefined, 100)).ok).toBe(false);
    expect((await verifyCompanyBeforeWrite("org-a", async () => { throw new Error("x"); }, 100)).ok).toBe(false);
    expect((await verifyCompanyBeforeWrite("org-a", () => { throw new Error("sync"); }, 100)).ok).toBe(false);
    expect((await verifyCompanyBeforeWrite("", async () => "", 100)).ok).toBe(false);
  });
  it("refuses when the read never answers", async () => {
    vi.useFakeTimers();
    const p = verifyCompanyBeforeWrite("org-a", () => new Promise(() => {}), 1000);
    await vi.advanceTimersByTimeAsync(1001);
    expect((await p).ok).toBe(false);
  });
});

describe("editor and history write/reset pins", () => {
  const editor = readFileSync("components/iso/iso-document-editor.tsx", "utf8");
  const history = readFileSync("components/iso/iso-version-history.tsx", "utf8");
  it("save and approve gate on canExport + request key and verify the company right before writing", () => {
    const save = editor.slice(editor.indexOf("async function save("), editor.indexOf("async function download("));
    const approve = editor.slice(editor.indexOf("async function confirmApprove("), editor.indexOf("function openApprove("));
    for (const [body, call] of [[save, "saveIsoVersion("], [approve, "approveIsoVersion("]] as const) {
      expect(body).toContain("!canExport || latestRequest.current !== requestKey");
      expect(body.indexOf("verifyCompanyBeforeWrite(orgId, getCurrentOrganizationId, ISO_LOAD_LIMIT_MS)")).toBeGreaterThan(-1);
      expect(body.indexOf("verifyCompanyBeforeWrite(")).toBeLessThan(body.indexOf(call));
    }
  });
  it("the load effect clears the form first", () => {
    const effect = editor.slice(editor.indexOf("  useEffect(() => {"));
    const head = effect.slice(0, effect.indexOf("if (!loaded"));
    for (const c of ['setDraft(null);', 'setNote("");', 'setApproving(null);', 'setDialogError("");']) expect(head).toContain(c);
  });
  it("the history takes orgId, passes it to the load, ignores stale responses and resets on a company change", () => {
    expect(editor).toContain("<IsoVersionHistory orgId={orgId}");
    expect(history).toContain("loadIsoVersion(v.doc_id, v.version, forOrg)");
    expect(history).toContain("seq.current !== mine || orgRef.current !== forOrg");
    expect(history).toMatch(/useEffect\(\(\) => \{ seq\.current \+= 1; setOpen\(null\); setState\(\{ status: "idle" \}\); \}, \[orgId\]\)/);
  });
});
