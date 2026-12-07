/**
 * PR 9 (Track B): delivery note "Email Customer" in Tolra, with the CoC / cert pack attached. Pins:
 *   - POST /api/email/send: the cert pack is for delivery notes only; it needs the note's job to have a passing inspection (as the
 *     CoC itself does); the job's certificates are read by the server from storage through the caller's session; extra PDFs are
 *     checked like the document's own; a storage failure or a pack over 5 MB sends nothing.
 *   - The send box sends the pack only when its tick is on, and only from its Send click (sendFromBox).
 *   - deliveryNoteSendRequest builds the request and sends nothing; the page opens the box only with a provider connected.
 */
import { readFileSync } from "node:fs";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => { throw new Error("service role used"); } }));

const ORG = "o-1";
const DN = "22222222-2222-4222-8222-222222222222";
const db = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, files: {} as Record<string, Uint8Array | null>, downloads: [] as string[] }));
function builder(table: string) {
  let rows = [...(db.tables[table] ?? [])];
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
    order: () => q,
    limit: (n: number) => { rows = rows.slice(0, n); return q; },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return q;
}
const session = {
  from: (table: string) => builder(table),
  storage: { from: () => ({ download: async (path: string) => {
    db.downloads.push(path);
    const bytes = db.files[path];
    return bytes ? { data: new Blob([bytes as BlobPart]), error: null } : { data: null, error: { message: "missing" } };
  } }) },
};
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: vi.fn(async () => ({ supabase: session, user: { id: "u-1" }, profile: { id: "u-1", organization_id: ORG, role: "office" }, session: { support: false } })),
}));
const mailer = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/email/send-company-email", async (original) => {
  const real = await original<typeof import("@/lib/email/send-company-email")>();
  return { ...real, sendCompanyEmail: vi.fn(async (input: Record<string, unknown>) => { mailer.calls.push(input); return { ok: true, mode: "sent", provider: "resend", historyId: "h-1" }; }) };
});

import { POST } from "@/app/api/email/send/route";
import { type SendEmailRequest, sendFromBox } from "@/components/email/send-email-button";

const b64 = (text: string) => Buffer.from(text).toString("base64");
const pdf = (filename: string, size = 20) => ({ filename, content_base64: b64(`%PDF-1.4 ${"x".repeat(size)}`) });
const post = (body: Record<string, unknown>) => POST(new Request("http://localhost/api/email/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const base = { kind: "delivery_note", record_id: DN, to: ["goods@customer.test"], subject: "Delivery note DN-0007", text: "Hello", idempotency_key: "dn-key-00000001", attachment: pdf("delivery-note-DN-0007.pdf") };

describe("POST /api/email/send: the delivery note cert pack", () => {
  beforeEach(() => {
    mailer.calls = [];
    db.downloads = [];
    db.files = { "o-1/jobs/j-1/cert-a.pdf": new TextEncoder().encode("%PDF-cert-a"), "o-1/jobs/j-1/heat.jpg": new Uint8Array([0xff, 0xd8, 0xff]) };
    db.tables = {
      delivery_notes: [{ id: DN, organization_id: ORG, customer: "Customer Ltd", customer_id: null, customer_email: "goods@customer.test", dn_number: "DN-0007", job_ref: "J-0042", sales_order_id: null }],
      customers: [{ organization_id: ORG, name: "Customer Ltd", email: "goods@customer.test" }],
      jobs: [{ id: "j-1", job_no: "J-0042", drawing_no: null, drawing_revision: null, material_supplier: null, material_cert_no: null, heat_cast_no: null, customer_po: null }],
      job_inspections: [{ job_id: "j-1", inspector_name: "Sam", inspected_at: "2026-12-01T10:00:00Z", result: "pass" }],
      job_files: [
        { id: "f-1", job_id: "j-1", kind: "cert", ref: "C-1", file_name: "cert-a.pdf", storage_path: "o-1/jobs/j-1/cert-a.pdf", created_at: "2026-12-01" },
        { id: "f-2", job_id: "j-1", kind: "cert", ref: "C-2", file_name: "heat.jpg", storage_path: "o-1/jobs/j-1/heat.jpg", created_at: "2026-12-02" },
      ],
      quotes: [{ id: DN, organization_id: ORG, customer: "Customer Ltd", quote_ref: "QUO-1" }],
    };
  });

  it("attaches the note PDF, the CoC and the job's certificates (read from storage by the server)", async () => {
    const response = await post({ ...base, extra_attachments: [pdf("certificate-of-conformity-DN-0007.pdf")], include_job_certs: true });
    expect(response.status).toBe(200);
    expect(db.downloads).toEqual(["o-1/jobs/j-1/cert-a.pdf", "o-1/jobs/j-1/heat.jpg"]);
    const sent = mailer.calls[0].attachments as Array<{ filename: string; contentType: string }>;
    expect(sent.map((a) => [a.filename, a.contentType])).toEqual([
      ["delivery-note-DN-0007.pdf", "application/pdf"], ["certificate-of-conformity-DN-0007.pdf", "application/pdf"],
      ["cert-a.pdf", "application/pdf"], ["heat.jpg", "image/jpeg"],
    ]);
  });
  it("without the pack, nothing extra is read or attached (unchanged)", async () => {
    expect((await post(base)).status).toBe(200);
    expect(db.downloads).toEqual([]);
    expect((mailer.calls[0].attachments as unknown[]).length).toBe(1);
  });
  it("only delivery notes take a pack", async () => {
    const response = await post({ ...base, kind: "quote", attachment: undefined, include_job_certs: true });
    expect(response.status).toBe(400);
    expect(mailer.calls).toHaveLength(0);
  });
  it("no passing inspection on the job: refused, nothing read or sent", async () => {
    db.tables.job_inspections = [{ job_id: "j-1", inspector_name: "Sam", inspected_at: "2026-12-01T10:00:00Z", result: "fail" }];
    const response = await post({ ...base, include_job_certs: true });
    expect(response.status).toBe(409);
    expect(db.downloads).toEqual([]);
    expect(mailer.calls).toHaveLength(0);
  });
  it("an extra PDF must be this note's (its number in the name) and a real PDF", async () => {
    expect((await post({ ...base, extra_attachments: [pdf("certificate-of-conformity-DN-9999.pdf")] })).status).toBe(400);
    expect((await post({ ...base, extra_attachments: [{ filename: "certificate-of-conformity-DN-0007.pdf", content_base64: b64("not a pdf at all") }] })).status).toBe(400);
    expect(mailer.calls).toHaveLength(0);
  });
  it("a certificate that can't be read from storage: nothing is sent", async () => {
    db.files["o-1/jobs/j-1/heat.jpg"] = null;
    const response = await post({ ...base, include_job_certs: true });
    expect(response.status).toBe(502);
    expect(mailer.calls).toHaveLength(0);
  });
  it("a pack over 5 MB together: nothing is sent", async () => {
    db.files["o-1/jobs/j-1/heat.jpg"] = new Uint8Array(5 * 1024 * 1024);
    const response = await post({ ...base, include_job_certs: true });
    expect(response.status).toBe(413);
    expect(mailer.calls).toHaveLength(0);
  });
  it("a note whose job was corrected: the certs are the job its job_ref names (as the browser's CoC), never the stale job_id's", async () => {
    // Made from job J-0042 (job_id j-1), then edited to J-0050: the edit saves job_ref only, so job_id still points at j-1.
    db.tables.delivery_notes[0] = { ...db.tables.delivery_notes[0], job_id: "j-1", job_ref: "J-0050" };
    db.tables.jobs.push({ id: "j-2", job_no: "J-0050", drawing_no: null, drawing_revision: null, material_supplier: null, material_cert_no: null, heat_cast_no: null, customer_po: null });
    db.tables.job_inspections.push({ job_id: "j-2", inspector_name: "Sam", inspected_at: "2026-12-03T10:00:00Z", result: "pass" });
    db.tables.job_files.push({ id: "f-3", job_id: "j-2", kind: "cert", ref: "C-3", file_name: "cert-b.pdf", storage_path: "o-1/jobs/j-2/cert-b.pdf", created_at: "2026-12-03" });
    db.files["o-1/jobs/j-2/cert-b.pdf"] = new TextEncoder().encode("%PDF-cert-b");
    const response = await post({ ...base, extra_attachments: [pdf("certificate-of-conformity-DN-0007.pdf")], include_job_certs: true });
    expect(response.status).toBe(200);
    expect(db.downloads).toEqual(["o-1/jobs/j-2/cert-b.pdf"]);
    const sent = mailer.calls[0].attachments as Array<{ filename: string }>;
    expect(sent.map((a) => a.filename)).toEqual(["delivery-note-DN-0007.pdf", "certificate-of-conformity-DN-0007.pdf", "cert-b.pdf"]);
  });
  it("the server looks the job up exactly as the browser's CoC and the Cert pack button do (job_ref and sales order, no job_id)", () => {
    const route = readFileSync("app/api/email/send/route.ts", "utf8");
    const browser = readFileSync("components/delivery-notes/coc-pdf.tsx", "utf8");
    expect(route).toContain("loadDeliveryCocContext(supabase as unknown as CocReadClient, { jobNo: row.job_ref as string | null, salesOrderId: row.sales_order_id as string | null })");
    expect(route).not.toContain("jobId");
    expect(route).not.toContain("row.job_id");
    expect(browser).toContain("{ jobNo: note.job, salesOrderId: note.salesOrderId }");
  });
});

describe("the send box sends the pack only when ticked, and only on Send", () => {
  const request = (onSent = vi.fn()): SendEmailRequest => ({
    kind: "delivery_note", recordId: DN, templateKey: "delivery_note", to: "goods@customer.test", vars: {}, onSent,
    pack: { label: "Attach the cert pack", pdfs: [{ filename: "certificate-of-conformity-DN-0007.pdf", build: async () => new Blob(["%PDF-coc"]) }], jobCerts: true },
  });
  const fields = { to: "goods@customer.test", subject: "DN-0007", body: "Hello", attach: false };
  const capture = () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ status: "sent" }), { status: 200 }); });
    return { bodies, fetcher: fetcher as unknown as typeof fetch };
  };
  it("ticked (the default): the CoC goes up and the server is asked for the job's certificates", async () => {
    const { bodies, fetcher } = capture();
    await sendFromBox(request(), fields, "dn-key-00000002", fetcher);
    expect(bodies[0].include_job_certs).toBe(true);
    expect((bodies[0].extra_attachments as Array<{ filename: string }>).map((a) => a.filename)).toEqual(["certificate-of-conformity-DN-0007.pdf"]);
  });
  it("unticked: neither", async () => {
    const { bodies, fetcher } = capture();
    await sendFromBox(request(), { ...fields, attachPack: false }, "dn-key-00000003", fetcher);
    expect(bodies[0].include_job_certs).toBeUndefined();
    expect(bodies[0].extra_attachments).toBeUndefined();
  });
  it("a CoC that can't be built: an error, nothing sent, not stamped as e-mailed", async () => {
    const { fetcher } = capture();
    const onSent = vi.fn();
    const broken = { ...request(onSent), pack: { label: "x", pdfs: [{ filename: "certificate-of-conformity-DN-0007.pdf", build: async () => { throw new Error("No inspection"); } }], jobCerts: false } };
    expect(await sendFromBox(broken, fields, "dn-key-00000004", fetcher)).toEqual({ kind: "error", message: "No inspection" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
  });
});

describe("deliveryNoteSendRequest and the delivery notes page", () => {
  it("builds the request (no send): the pack offered only when the note may have a CoC", async () => {
    vi.resetModules();
    const context = { job: { id: "j-1" }, customerPo: null, inspectionLine: "Inspected", certs: [{ id: "f-1" }, { id: "f-2" }] };
    vi.doMock("@/components/delivery-notes/coc-pdf", () => ({ loadNoteCocContext: async () => context, buildCocPdf: async () => null }));
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const { deliveryNoteSendRequest, certPackLabel } = await import("@/components/delivery-notes/delivery-note-send");
    const onSent = vi.fn();
    const note = { id: DN, ref: "DN-0007", customer: "Customer Ltd", job: "J-0042", date: "2026-12-07", email: "goods@customer.test" };
    const items = async () => [{ description: "Bush", quantity: 2 }];
    const req = await deliveryNoteSendRequest({ note, vars: {}, buildPdf: async () => null as never, fetchItems: items, onSent });
    expect(req).toMatchObject({ kind: "delivery_note", recordId: DN, to: "goods@customer.test", mailAppOnlyAfterError: true, pack: { label: certPackLabel("DN-0007", 2), jobCerts: true } });
    expect(req.pack?.pdfs.map((p) => p.filename)).toEqual(["certificate-of-conformity-DN-0007.pdf"]);
    context.inspectionLine = null as unknown as string;
    expect((await deliveryNoteSendRequest({ note, vars: {}, buildPdf: async () => null as never, fetchItems: items, onSent })).pack).toBeUndefined();
    expect((await deliveryNoteSendRequest({ note, vars: {}, buildPdf: async () => null as never, fetchItems: async () => [], onSent })).pack).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.doUnmock("@/components/delivery-notes/coc-pdf");
  });
  it("labels say what the pack adds", async () => {
    const { certPackLabel } = await import("@/components/delivery-notes/delivery-note-send");
    expect(certPackLabel("DN-1", 0)).toBe("Attach the cert pack: certificate-of-conformity-DN-1.pdf");
    expect(certPackLabel("DN-1", 1)).toBe("Attach the cert pack: certificate-of-conformity-DN-1.pdf and the job's 1 certificate");
  });
  it("Email Customer opens the send box only with a provider connected; Copy / Open in email app / Mark as Sent stay for the rest", () => {
    const page = readFileSync("app/(dashboard)/delivery-notes/page.tsx", "utf8");
    expect(page).not.toContain("/api/email/send");
    expect(page).toContain("if (company && supabase && !note.demo && (await emailProviderConnected())) {");
    expect(page).toContain("onSent: () => void stampEmailed(note) }));");
    // The no-provider editor is unchanged.
    expect(page).toContain("Copy Email Body");
    expect(page).toContain("Open in email app");
  });
});
