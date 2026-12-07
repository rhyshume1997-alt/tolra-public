/**
 * /api/mail/attachments, /file and /attach with the real auth guard (a fake Supabase client) and fetch mocked. Proves: admin and office of
 * the company with inbox-flow:on get through; workshop, viewer, a support session, the switch off, another company's mailbox and an
 * unconfigured deployment are refused with no call to Microsoft; Microsoft is only ever read (GET); Open serves a PDF inline and a STEP file
 * as a download; Attach to quote / job copy only a real PDF or image (by its bytes), as the person, into today's buckets and rows; a
 * STEP file is refused; before p187 nothing is kept (no service client).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The browser client (lib/supabase, reached through lib/db-features) is never used by these server routes; CI sets the Supabase env.
vi.mock("@/lib/supabase", () => ({ supabase: null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));

type Who = { role: string; org: string; support?: boolean };
let who: Who;
let tables: Record<string, unknown>;
let inserts: Array<{ table: string; row: Record<string, unknown> }>;
let uploads: Array<{ bucket: string; path: string; type?: string }>;
const rpcCalls: string[] = [];
let rpcAnswers: Record<string, { data?: unknown; error?: { code: string; message: string } | null }>;
let removed: string[];

/**
 * A thenable query chain: every method returns the chain; awaiting it (or maybeSingle / single) gives the table's canned answer. A
 * function as the canned answer is called for each read (a different answer per read).
 */
function chain(table: string) {
  const answer = () => {
    const canned = tables[table];
    const value = typeof canned === "function" ? (canned as () => unknown)() : canned;
    return value instanceof Error ? { data: null, error: { code: "42P01", message: value.message } } : { data: value ?? null, error: null };
  };
  const c: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "is", "order", "limit", "not"]) c[m] = () => c;
  c.maybeSingle = async () => answer();
  c.single = async () => answer();
  c.then = (resolve: (v: unknown) => unknown) => resolve(answer());
  c.insert = (row: Record<string, unknown>) => {
    inserts.push({ table, row });
    const done = { data: { id: "new-row" }, error: null };
    return { select: () => ({ single: async () => done }), then: (resolve: (v: unknown) => unknown) => resolve({ error: null }) };
  };
  return c;
}

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) },
    from: (table: string) => (table === "user_profiles"
      ? chain("__profile")
      : chain(table)),
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, _file: unknown, opts?: { contentType?: string }) => { uploads.push({ bucket, path, type: opts?.contentType }); return { error: null }; },
        remove: async (paths: string[]) => { removed.push(...paths); return { data: [{}], error: null }; },
        download: async () => ({ data: null, error: { message: "not found" } }),
      }),
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push(name);
      if (name === "current_user_organization_id") return { data: who.org, error: null };
      if (name === "has_org_role") return { data: (args.allowed_roles as string[]).includes(who.role), error: null };
      if (name === "my_session") return { data: { user_id: "user-1", organization_id: who.org, role: who.role, support: who.support === true }, error: null };
      return { data: null, error: null, ...rpcAnswers[name] };
    },
  }),
}));

import { POST as attach } from "@/app/api/mail/attachments/attach/route";
import { GET as file } from "@/app/api/mail/attachments/file/route";
import { GET as list } from "@/app/api/mail/attachments/route";
import { ATTACHMENT_ROLES, attachmentAccess, keepCopy } from "@/lib/rfq-intake/attachments-server";
import { emailPdfTexts } from "@/lib/rfq-intake/attachment-text-server";
import { isErrorResponse, requireProfile } from "@/lib/server/auth";
import { GET as text } from "@/app/api/mail/attachments/text/route";
import { resetTokenCache } from "@/lib/m365/graph";

const ORG = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER = "99999999-4f50-4a6b-8c7d-9e0f1a2b3c4d";
const EMAIL = "7b0f4a3c-1d2e-4c5b-8f6a-123456789abc";
const QUOTE = "5a0f4a3c-1d2e-4c5b-8f6a-123456789abc";
const JOB = "6a0f4a3c-1d2e-4c5b-8f6a-123456789abc";
const ENV_KEYS = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MS_MAILBOX", "MS_ORGANIZATION_ID", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"];
const saved: Record<string, string | undefined> = {};
let fetchCalls: Array<{ url: string; method: string }>;
let attachmentBody: string;
let liveList: () => Response;

const get = (url: string) => new Request(`https://app.test${url}`);
const post = (url: string, body: unknown) => new Request(`https://app.test${url}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const graph = () => fetchCalls.filter((c) => c.url.includes("graph.microsoft.com") || c.url.includes("login.microsoftonline.com"));

beforeEach(() => {
  for (const key of ENV_KEYS) { saved[key] = process.env[key]; delete process.env[key]; }
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon", MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s", MS_MAILBOX: "mail@fixture-tolra.onmicrosoft.com", MS_ORGANIZATION_ID: ORG });
  who = { role: "office", org: ORG };
  inserts = [];
  uploads = [];
  rpcCalls.length = 0;
  rpcAnswers = {};
  removed = [];
  attachmentBody = "%PDF-1.4 drawing";
  tables = {
    __profile: { id: "user-1", email: "o@example.test", full_name: "O", role: "office", secondary_role: null, organization_id: ORG, active: true, must_change_password: false },
    organization_settings: { hidden_nav: ["inbox-flow:on"] },
    inbound_emails: { graph_message_id: "MSG1" },
    inbound_email_attachments: new Error('relation "public.inbound_email_attachments" does not exist'),
    quotes: { id: QUOTE, quote_ref: "QUO-0012", version: 1 },
    jobs: { id: JOB, job_no: "J-0042" },
  };
  fetchCalls = [];
  liveList = () => new Response(JSON.stringify({ value: [{ "@odata.type": "#microsoft.graph.fileAttachment", id: "ATT1", name: "Drawing Rev B.pdf", contentType: "application/pdf", size: 16 }] }), { status: 200 });
  resetTokenCache();
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: init?.method ?? "GET" });
    if (u.includes("login.microsoftonline.com")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
    if (u.includes("/attachments?")) return liveList();
    if (u.includes("$select")) return new Response(JSON.stringify({ "@odata.type": "#microsoft.graph.fileAttachment", id: "ATT1", name: "Drawing Rev B.pdf", size: attachmentBody.length }), { status: 200 });
    return new Response(JSON.stringify({ "@odata.type": "#microsoft.graph.fileAttachment", id: "ATT1", name: "Drawing Rev B.pdf", size: attachmentBody.length, contentBytes: Buffer.from(attachmentBody).toString("base64") }), { status: 200 });
  });
});

afterEach(() => {
  for (const key of ENV_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  vi.unstubAllGlobals();
});

const setRole = (role: string, support = false) => { who = { role, org: ORG, support }; (tables.__profile as Record<string, unknown>).role = role; };

describe("who may read attachments", () => {
  it.each(["admin", "office"])("%s of the company with the switch on gets the list, read with GET only", async (role) => {
    setRole(role);
    const res = await list(get(`/api/mail/attachments?email=${EMAIL}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ source: "live", attachments: [{ id: "ATT1", name: "Drawing Rev B.pdf", contentType: "application/pdf", size: 16, isInline: false, downloadable: true, kept: false }] });
    expect(graph().every((c) => c.method === "GET" || c.url.includes("login.microsoftonline.com"))).toBe(true);
  });

  it.each(["workshop", "viewer"])("%s is refused (403) and Microsoft is never asked", async (role) => {
    setRole(role);
    expect((await list(get(`/api/mail/attachments?email=${EMAIL}`))).status).toBe(403);
    expect(graph()).toHaveLength(0);
  });

  it("a support session (admin role, read only) is refused and Microsoft is never asked", async () => {
    setRole("admin", true);
    const res = await list(get(`/api/mail/attachments?email=${EMAIL}`));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/Support access/);
    expect(graph()).toHaveLength(0);
  });

  it("the switch off: 404 and Microsoft is never asked", async () => {
    tables.organization_settings = { hidden_nav: ["ui-rfq-v2:on"] };
    const res = await list(get(`/api/mail/attachments?email=${EMAIL}`));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/off for this company/);
    expect(graph()).toHaveLength(0);
  });

  it("another company's app-only mailbox is never read for this company", async () => {
    process.env.MS_ORGANIZATION_ID = OTHER;
    expect((await list(get(`/api/mail/attachments?email=${EMAIL}`))).status).toBe(503);
    expect(graph()).toHaveLength(0);
  });

  it("an e-mail that isn't this company's: 404", async () => {
    tables.inbound_emails = null;
    expect((await list(get(`/api/mail/attachments?email=${EMAIL}`))).status).toBe(404);
    expect(graph()).toHaveLength(0);
  });

  it("a cross-site request is refused before anything", async () => {
    const res = await list(new Request(`https://app.test/api/mail/attachments?email=${EMAIL}`, { headers: { "sec-fetch-site": "cross-site" } }));
    expect(res.status).toBe(403);
    expect(graph()).toHaveLength(0);
  });
});

describe("Open", () => {
  it("a real PDF opens inline, sandboxed and never cached", async () => {
    const res = await file(get(`/api/mail/attachments/file?email=${EMAIL}&id=ATT1`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^inline/);
    expect(res.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(await res.text()).toBe("%PDF-1.4 drawing");
  });

  it("a STEP file downloads as plain bytes", async () => {
    attachmentBody = "ISO-10303-21;";
    const res = await file(get(`/api/mail/attachments/file?email=${EMAIL}&id=ATT1`));
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("a bad attachment id is refused before Microsoft is asked", async () => {
    expect((await file(get(`/api/mail/attachments/file?email=${EMAIL}&id=${encodeURIComponent("../x?y")}`))).status).toBe(400);
    expect(graph()).toHaveLength(0);
  });
});

describe("Attach to quote / Attach to job", () => {
  it("copies a PDF into the quote's attachments as the person, under the quote's base ref", async () => {
    const res = await attach(post("/api/mail/attachments/attach", { target: "quote", email: EMAIL, id: "ATT1", quoteId: QUOTE, kind: "customer_po" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, target: "quote", quoteRef: "QUO-0012" });
    expect(uploads).toEqual([{ bucket: "quote-attachments", path: `${ORG}/QUO-0012/Drawing Rev B.pdf`, type: "application/pdf" }]);
    expect(inserts).toEqual([{ table: "quote_attachments", row: expect.objectContaining({ organization_id: ORG, quote_ref: "QUO-0012", kind: "customer_po", uploaded_by: "user-1" }) }]);
    expect(rpcCalls).toContain("write_audit");
  });

  it("copies a PDF into the job's drawings", async () => {
    const res = await attach(post("/api/mail/attachments/attach", { target: "job", email: EMAIL, id: "ATT1", jobId: JOB }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ target: "job", jobNo: "J-0042" });
    expect(uploads[0]).toMatchObject({ bucket: "job-drawings", type: "application/pdf" });
    expect(uploads[0].path).toMatch(new RegExp(`^${ORG}/${JOB}/drawings/[0-9a-f-]{36}-Drawing Rev B\\.pdf$`));
    expect(inserts[0]).toMatchObject({ table: "job_files", row: { kind: "drawing", ref: "Drawing Rev B", storage_bucket: "job-drawings" } });
  });

  it("a STEP file (or HTML named .pdf) is refused: nothing uploaded, nothing registered", async () => {
    attachmentBody = "<html>not a pdf</html>";
    const res = await attach(post("/api/mail/attachments/attach", { target: "quote", email: EMAIL, id: "ATT1", quoteId: QUOTE }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/only PDF, PNG, JPEG or WebP/);
    expect(uploads).toHaveLength(0);
    expect(inserts).toHaveLength(0);
  });

  it("another company's quote: 404, nothing copied", async () => {
    tables.quotes = null;
    expect((await attach(post("/api/mail/attachments/attach", { target: "quote", email: EMAIL, id: "ATT1", quoteId: QUOTE }))).status).toBe(404);
    expect(uploads).toHaveLength(0);
  });

  it("workshop can't attach", async () => {
    setRole("workshop");
    expect((await attach(post("/api/mail/attachments/attach", { target: "job", email: EMAIL, id: "ATT1", jobId: JOB }))).status).toBe(403);
    expect(uploads).toHaveLength(0);
  });
});

describe("p187's kept rows are only part of the list (Codex #767)", () => {
  const keptRow = { graph_attachment_id: "ATT1", file_name: "Drawing Rev B.pdf", content_type: "application/pdf", size_bytes: 16, is_inline: false, storage_path: `${ORG}/${EMAIL}/ATT1/Drawing Rev B.pdf`, sha256: "x" };
  const twoLive = () => new Response(JSON.stringify({ value: [
    { "@odata.type": "#microsoft.graph.fileAttachment", id: "ATT1", name: "Drawing Rev B.pdf", contentType: "application/pdf", size: 16 },
    { "@odata.type": "#microsoft.graph.fileAttachment", id: "ATT2", name: "Not opened yet.pdf", contentType: "application/pdf", size: 20 },
  ] }), { status: 200 });

  it("one kept file and one not yet kept: both are listed, the kept one marked", async () => {
    tables.inbound_email_attachments = [keptRow];
    liveList = twoLive;
    const body = await (await list(get(`/api/mail/attachments?email=${EMAIL}`))).json() as { source: string; attachments: Array<{ id: string; kept: boolean }> };
    expect(body.source).toBe("live");
    expect(body.attachments.map((a) => [a.id, a.kept])).toEqual([["ATT1", true], ["ATT2", false]]);
  });

  it("Microsoft can't be read: the kept files are still listed, marked as a partial list", async () => {
    tables.inbound_email_attachments = [keptRow];
    liveList = () => new Response(JSON.stringify({ error: { code: "ErrorItemNotFound" } }), { status: 404 });
    const body = await (await list(get(`/api/mail/attachments?email=${EMAIL}`))).json() as { source: string; attachments: Array<{ id: string }> };
    expect(body.source).toBe("stored");
    expect(body.attachments.map((a) => a.id)).toEqual(["ATT1"]);
  });

  it("Microsoft can't be read and nothing is kept: an error, not an empty list", async () => {
    tables.inbound_email_attachments = [];
    liveList = () => new Response(JSON.stringify({ error: { code: "ErrorItemNotFound" } }), { status: 404 });
    expect((await list(get(`/api/mail/attachments?email=${EMAIL}`))).status).not.toBe(200);
  });

  it("keepCopy's check that p187 is there is scoped to the company", async () => {
    const eqs: Array<[string, string, unknown]> = [];
    const service = {
      from: (table: string) => {
        const c: Record<string, unknown> = {};
        for (const m of ["select", "limit", "maybeSingle"]) c[m] = () => c;
        c.eq = (col: string, value: unknown) => { eqs.push([table, col, value]); return c; };
        c.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: { code: "42P01", message: "missing" } });
        return c;
      },
      storage: { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({ error: null }) }) },
    };
    await keepCopy(ORG, EMAIL, "ATT1", { name: "a.pdf", contentType: "application/pdf", bytes: new Uint8Array([1]) }, service as never);
    expect(eqs).toContainEqual(["inbound_email_attachments", "organization_id", ORG]);
  });
});

describe("Open streams (Codex #767)", () => {
  it("a file over 3 MB is streamed from Microsoft's /$value with its sniffed type and no length promised", async () => {
    const size = 5 * 1024 * 1024;
    const bytes = new Uint8Array(size);
    bytes.set(new TextEncoder().encode("%PDF-1.7"));
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      fetchCalls.push({ url: u, method: init?.method ?? "GET" });
      if (u.includes("login.microsoftonline.com")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
      if (u.endsWith("/$value")) return new Response(bytes, { status: 200 });
      return new Response(JSON.stringify({ "@odata.type": "#microsoft.graph.fileAttachment", id: "ATT1", name: "Big drawing.pdf", size }), { status: 200 });
    });
    const res = await file(get(`/api/mail/attachments/file?email=${EMAIL}&id=ATT1`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-length")).toBeNull();
    expect(res.body).toBeInstanceOf(ReadableStream);
    expect((await res.arrayBuffer()).byteLength).toBe(size);
    expect(graph().filter((c) => c.url.includes("graph.microsoft.com")).map((c) => c.method).every((m) => m === "GET")).toBe(true);
  });
});

describe("Attach to job as a new revision (addendum j)", () => {
  const DRAWING = "1a0f4a3c-1d2e-4c5b-8f6a-123456789abc";
  const body = { target: "job", email: EMAIL, id: "ATT1", jobId: JOB, supersede: { drawingId: DRAWING, revision: "B" } };
  /** The job_files row the route reads first: a current drawing of this job at revision A. */
  const drawing = (over: Record<string, unknown> = {}) => ({ id: DRAWING, job_id: JOB, kind: "drawing", revision: "A", superseded_at: null, ...over });
  const refusedBeforeUpload = () => { expect(uploads).toEqual([]); expect(removed).toEqual([]); expect(rpcCalls).not.toContain("bump_drawing_revision"); };

  it("an admin's new revision goes through bump_drawing_revision with the uploaded path; no separate drawing row", async () => {
    setRole("admin");
    tables.job_files = drawing();
    rpcAnswers.bump_drawing_revision = { data: "new-drawing-id" };
    const res = await attach(post("/api/mail/attachments/attach", body));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ target: "job", superseded: true, fileId: "new-drawing-id" });
    expect(rpcCalls).toContain("bump_drawing_revision");
    expect(inserts.filter((i) => i.table === "job_files")).toHaveLength(0);
    expect(removed).toEqual([]);
  });

  // Neon on #770: office used to be refused only after the upload, and the cleanup remove runs as the person (after release 159 it may not
  // be allowed), so an unused file could stay in the drawings bucket. Now nothing is uploaded at all.
  it("office is told an admin approves revisions BEFORE anything is uploaded (nothing to clean up)", async () => {
    tables.job_files = drawing();
    const res = await attach(post("/api/mail/attachments/attach", body));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/Only an admin approves a drawing revision/);
    refusedBeforeUpload();
  });

  it("an admin the database still refuses (e.g. the second step): the uploaded file is removed again", async () => {
    setRole("admin");
    let reads = 0;
    tables.job_files = () => (reads++ === 0 ? drawing() : null); // the drawing first; then no row points at the uploaded file
    rpcAnswers.bump_drawing_revision = { error: { code: "42501", message: "Only an admin approves a drawing revision." } };
    const res = await attach(post("/api/mail/attachments/attach", body));
    expect(res.status).toBe(403);
    expect(removed).toEqual([uploads[0].path]);
  });

  it("a drawing of another job, one that isn't a drawing, one already replaced, or one already at that revision is refused before the upload", async () => {
    setRole("admin");
    for (const [row, status, message] of [
      [drawing({ job_id: "7a0f4a3c-1d2e-4c5b-8f6a-123456789abc" }), 404, /couldn't be found on this job/],
      [drawing({ kind: "cert" }), 404, /couldn't be found on this job/],
      [null, 404, /couldn't be found on this job/],
      [drawing({ superseded_at: "2026-12-01T10:00:00Z" }), 409, /already been replaced/],
      [drawing({ revision: "b" }), 400, /already at revision b/],
    ] as const) {
      tables.job_files = row;
      const res = await attach(post("/api/mail/attachments/attach", body));
      expect(res.status, JSON.stringify(row)).toBe(status);
      expect((await res.json()).error).toMatch(message);
      refusedBeforeUpload();
    }
    tables.job_files = drawing();
    const long = await attach(post("/api/mail/attachments/attach", { ...body, supersede: { drawingId: DRAWING, revision: "R".repeat(21) } }));
    expect(long.status).toBe(400);
    refusedBeforeUpload();
  });

  it("the answer is lost but the database saved the revision: the file is kept, not removed (Codex #770)", async () => {
    setRole("admin");
    rpcAnswers.bump_drawing_revision = { error: { code: "08006", message: "connection lost" } };
    tables.job_files = drawing({ id: "saved-drawing-id" });
    const res = await attach(post("/api/mail/attachments/attach", body));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ superseded: true, fileId: "saved-drawing-id" });
    expect(removed).toEqual([]);
  });

  // ChatGPT web review #770 (nice-to-haves).
  it("an OLDER revision than the drawing's is refused before anything is uploaded", async () => {
    setRole("admin");
    tables.job_files = drawing({ revision: "C" });
    const res = await attach(post("/api/mail/attachments/attach", body));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Rev B is older than the drawing's Rev C/);
    expect(uploads).toEqual([]);
    expect(rpcCalls).not.toContain("bump_drawing_revision");
  });

  it("the answer is lost and the check fails too: the file is kept and the person is told to check", async () => {
    setRole("admin");
    rpcAnswers.bump_drawing_revision = { error: { code: "08006", message: "connection lost" } };
    let reads = 0;
    tables.job_files = () => (reads++ === 0 ? drawing() : new Error("connection lost"));
    const res = await attach(post("/api/mail/attachments/attach", body));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/Check the job's drawings/);
    expect(uploads).toHaveLength(1);
    expect(removed).toEqual([]);
  });
});

describe("Read PDF text (addendum e)", () => {
  it("is refused for workshop, and with the switch off", async () => {
    setRole("workshop");
    expect((await text(get(`/api/mail/attachments/text?email=${EMAIL}`))).status).toBe(403);
    setRole("office");
    tables.organization_settings = { hidden_nav: [] };
    expect((await text(get(`/api/mail/attachments/text?email=${EMAIL}`))).status).toBe(404);
    expect(graph()).toHaveLength(0);
  });

  it("past the request's deadline, the PDFs not yet read are listed as not read, and nothing more is fetched (ChatGPT #770)", async () => {
    const auth = await requireProfile(ATTACHMENT_ROLES);
    if (isErrorResponse(auth)) throw new Error("expected a profile");
    const ctx = await attachmentAccess(auth);
    if (isErrorResponse(ctx)) throw new Error("expected access");
    const out = await emailPdfTexts(ctx, EMAIL, 0);
    expect(out).toEqual({ documents: [{ id: "ATT1", name: "Drawing Rev B.pdf", error: expect.stringMatching(/Not read/) }], revision: "B", skipped: 0 });
    expect(graph().some((c) => c.url.includes("/attachments/ATT1"))).toBe(false);
  });

  it("a file that says .pdf but isn't one is reported, not read; the revision comes from the file name", async () => {
    attachmentBody = "<html>not a pdf</html>";
    tables.inbound_emails = { graph_message_id: "MSG1", subject: "RFQ bracket" };
    const res = await text(get(`/api/mail/attachments/text?email=${EMAIL}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ documents: [{ id: "ATT1", name: "Drawing Rev B.pdf", error: "This file isn't a PDF." }], revision: "B", skipped: 0 });
  });

  it("a PDF over 10 MB (listed smaller) is refused from its details, before any bytes are fetched (Codex #770)", async () => {
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      fetchCalls.push({ url: u, method: init?.method ?? "GET" });
      if (u.includes("login.microsoftonline.com")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
      if (u.includes("/attachments?")) return liveList();
      return new Response(JSON.stringify({ "@odata.type": "#microsoft.graph.fileAttachment", id: "ATT1", name: "Drawing Rev B.pdf", size: 10 * 1024 * 1024 + 1 }), { status: 200 });
    });
    const res = await text(get(`/api/mail/attachments/text?email=${EMAIL}`));
    expect(res.status).toBe(200);
    expect((await res.json()).documents[0]).toHaveProperty("error");
    expect(graph().some((c) => c.url.endsWith("/$value") || !c.url.includes("$select") && c.url.includes("/attachments/ATT1"))).toBe(false);
  });
});
