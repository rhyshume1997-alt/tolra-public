// Boundary: the pure rules and the database calls of Material certs (Track F, p192): the suggester, the line list, the Confirm check, row parsing,
// and that the store sends exactly p192's argument names and keeps "not available yet" apart from errors.
import { describe, expect, it, vi } from "vitest";

import { MATERIAL_CERT_HINTS, canAddCert, certLineOptions, confirmProblem, rowToCert } from "@/lib/material-certs/certs";
import { packFileName, putInCertPack, uniquePackName, type CertPackIo } from "@/lib/material-certs/cert-pack";
import { confirmCert, findJob, loadCerts, recordCert, removeCert, twoJobsMessage } from "@/lib/material-certs/store";
import { cleanNumber, readableName, suggestCertNumbers } from "@/lib/material-certs/suggest";
import type { Db } from "@/lib/supplier-side/db";
import { MATERIAL_CERTS_ON_MARKER, SUPPLIER_SIDE_SWITCHES } from "@/lib/supplier-side/switches";

describe("suggest", () => {
  it("reads cert and heat numbers from common file names", () => {
    expect(suggestCertNumbers("MTC_12345_Heat_A1234B.pdf")).toEqual({ certNo: "12345", heatNo: "A1234B", source: "file_name" });
    expect(suggestCertNumbers("Certificate 3.1 #CT-5521 H/N 4412X.pdf")).toEqual({ certNo: "CT-5521", heatNo: "4412X", source: "file_name" });
    // Never our PO number or the standard's name as the cert number.
    expect(suggestCertNumbers("Cert_PO-45821_Heat_A123.pdf")).toEqual({ certNo: null, heatNo: "A123", source: "file_name" });
    expect(suggestCertNumbers("MTC 3.1 EN10204 heat 1234.pdf")).toEqual({ certNo: null, heatNo: "1234", source: "file_name" });
    expect(suggestCertNumbers("Cert EN10204-3.1 heat 12345.pdf")).toEqual({ certNo: null, heatNo: "12345", source: "file_name" });
    expect(suggestCertNumbers("Cert 10204 heat 12345.pdf").certNo).toBeNull();
    // the second review's names: the standard with a dash, and our PO after the type
    expect(suggestCertNumbers("Cert EN-10204.pdf").certNo).toBeNull();
    expect(suggestCertNumbers("Cert 3.1-PO-45821.pdf").certNo).toBeNull();
    expect(suggestCertNumbers("Cert EN 10204 heat 55.pdf").certNo).toBeNull();
    expect(suggestCertNumbers("Cert POX-881 heat 1.pdf").certNo).toBe("POX-881");
    expect(suggestCertNumbers("cast no 77812.pdf").heatNo).toBe("77812");
  });
  it("never takes an EN 10204 type or a date as a number, and gives nothing for an unrelated file", () => {
    expect(suggestCertNumbers("cert 3.1 2026-01-05.pdf").certNo).toBeNull();
    expect(suggestCertNumbers("invoice 123.pdf")).toEqual({ certNo: null, heatNo: null, source: "none" });
  });
  it("falls back to the email subject only when the file name gives nothing", () => {
    expect(suggestCertNumbers("scan001.pdf", "Re: PO-0042 certs, heat 9981Z")).toEqual({ certNo: null, heatNo: "9981Z", source: "email_subject" });
    expect(suggestCertNumbers("heat 1111.pdf", "heat 2222").heatNo).toBe("1111");
  });
  it("cleanNumber is the database's rule", () => {
    expect(cleanNumber("  A 12  /3 ")).toBe("A 12 /3");
    expect(cleanNumber("12;DROP")).toBeNull();
    expect(cleanNumber("-12")).toBeNull();
    expect(cleanNumber("x".repeat(61))).toBeNull();
    expect(readableName("MTC_1__2.pdf")).toBe("MTC 1 2");
  });
});

describe("rules", () => {
  it("lines are stored lines with a description, by index", () => {
    expect(certLineOptions([{ description: "Bar" }, { description: " " }, { description: "Plate" }])).toEqual([{ index: 0, description: "Bar" }, { index: 2, description: "Plate" }]);
    expect(certLineOptions(null)).toEqual([]);
  });
  it("only an issued order takes a cert", () => {
    expect(canAddCert("sent")).toBe(true);
    expect(canAddCert("received")).toBe(true);
    expect(canAddCert("draft")).toBe(false);
    expect(canAddCert("cancelled")).toBe(false);
  });
  it("Confirm needs at least one valid number", () => {
    expect(confirmProblem("", " ")).toBe(MATERIAL_CERT_HINTS.no_number);
    expect(confirmProblem("12;DROP", "")).toBe(MATERIAL_CERT_HINTS.bad_number);
    expect(confirmProblem("", "A1")).toBeNull();
  });
  it("a row that does not look like a cert is never guessed into one", () => {
    const row = { id: "c1", po_line_index: 1, po_line_description: "Hex", state: "confirmed", recorded_at: "2026-12-01T00:00:00Z", cert_no: "1", heat_no: null };
    expect(rowToCert(row)).toMatchObject({ id: "c1", lineIndex: 1, state: "confirmed", certNo: "1", heatNo: null });
    expect(rowToCert({ ...row, state: "maybe" })).toBeNull();
    expect(rowToCert({ ...row, po_line_index: "1" })).toBeNull();
  });
  it("has its switch, off by default", () => {
    expect(SUPPLIER_SIDE_SWITCHES.map((s) => s.marker)).toContain(MATERIAL_CERTS_ON_MARKER);
    expect(MATERIAL_CERTS_ON_MARKER).toBe("material-certs:on");
  });
});

function fakeDb(answers: Record<string, { data?: unknown; error?: unknown }>, tables: Record<string, unknown[] | { error: unknown }> = {}) {
  const rpc = vi.fn(async (fn: string) => answers[fn] ?? { data: null, error: null });
  const from = vi.fn((table: string) => {
    const result = (start = 0) => {
      const t = tables[table];
      if (t && !Array.isArray(t)) return { data: null, error: t.error };
      return { data: start === 0 ? t ?? [] : [], error: null };
    };
    const chain = { select: () => chain, eq: () => chain, order: () => chain, range: async (start: number) => result(start), limit: async () => result() };
    return chain;
  });
  return { db: { rpc, from } as unknown as Db, rpc };
}

describe("store", () => {
  it("recordCert sends exactly the p192 argument names, with the suggestion and email ids", async () => {
    const { db, rpc } = fakeDb({ record_material_cert: { data: { material_cert_id: "c1", state: "suggested" } } });
    const result = await recordCert(db, { purchaseOrderId: "po", lineIndex: 2, jobId: "j", poAttachmentId: "a", jobFileId: null,
      suggestion: { certNo: "1", heatNo: null, source: "file_name" }, inboundEmailId: "e", requestId: "r" });
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("record_material_cert", { p_po: "po", p_line: 2, p_job: "j", p_po_attachment: "a", p_job_file: null,
      p_suggested_cert_no: "1", p_suggested_heat_no: null, p_source: "file_name", p_inbound_email: "e", p_graph_attachment: null, p_request_id: "r" });
  });
  it("confirm and remove send trimmed values; empty boxes are sent as nothing", async () => {
    const { db, rpc } = fakeDb({});
    await confirmCert(db, "c1", " 12 ", "  ");
    expect(rpc).toHaveBeenCalledWith("confirm_material_cert", { p_cert: "c1", p_cert_no: "12", p_heat_no: null });
    await removeCert(db, "c1", " wrong line ");
    expect(rpc).toHaveBeenCalledWith("remove_material_cert", { p_cert: "c1", p_reason: "wrong line" });
  });
  it("a refusal is a plain sentence; a missing function is not available yet", async () => {
    const refused = await confirmCert(fakeDb({ confirm_material_cert: { error: { code: "55000", hint: "wrong_state", message: "x" } } }).db, "c", "1", "");
    expect(refused).toEqual({ ok: false, message: MATERIAL_CERT_HINTS.wrong_state, unavailable: false });
    const missing = await confirmCert(fakeDb({ confirm_material_cert: { error: { code: "PGRST202", message: "x" } } }).db, "c", "1", "");
    expect(missing.ok === false && missing.unavailable).toBe(true);
    const off = await recordCert(fakeDb({ record_material_cert: { error: { code: "42501", hint: "switch_off", message: "x" } } }).db,
      { purchaseOrderId: "po", lineIndex: 0, jobId: null, poAttachmentId: "a", jobFileId: null, suggestion: { certNo: null, heatNo: null, source: "none" }, requestId: "r" });
    expect(off.ok === false && off.message).toMatch(/switched off/);
  });
  it("loadCerts: rows, missing table, other error, bad row", async () => {
    const row = { id: "c1", po_line_index: 0, po_line_description: "Bar", state: "suggested", recorded_at: "2026-12-01T00:00:00Z" };
    const ok = await loadCerts(fakeDb({}, { material_certs: [row] }).db, "po");
    expect(ok.status === "ready" && ok.value.map((c) => c.id)).toEqual(["c1"]);
    expect((await loadCerts(fakeDb({}, { material_certs: { error: { code: "42P01" } } }).db, "po")).status).toBe("unavailable");
    expect((await loadCerts(fakeDb({}, { material_certs: { error: { code: "42501" } } }).db, "po")).status).toBe("error");
    expect((await loadCerts(fakeDb({}, { material_certs: [{ ...row, state: null }] }).db, "po")).status).toBe("error");
  });
  it("findJob: the PO's linked job by id; two jobs with one number are refused, never an arbitrary one", async () => {
    const two = fakeDb({}, { jobs: [{ id: "j1", job_no: "J-7" }, { id: "j2", job_no: "J-7" }] });
    expect(await findJob(two.db, "J-7")).toEqual({ status: "error", message: twoJobsMessage("J-7") });
    expect(await findJob(two.db, " J-7 ", { id: "j2", jobNo: "J-7" })).toEqual({ status: "ready", value: { id: "j2", jobNo: "J-7" } });
    expect(await findJob(fakeDb({}, { jobs: [{ id: "j9", job_no: "J-8" }] }).db, "J-8", { id: "j2", jobNo: "J-7" })).toEqual({ status: "ready", value: { id: "j9", jobNo: "J-8" } });
  });
  it("findJob: found, none, blank", async () => {
    const found = await findJob(fakeDb({}, { jobs: [{ id: "j1", job_no: "J-1" }] }).db, " J-1 ");
    expect(found).toEqual({ status: "ready", value: { id: "j1", jobNo: "J-1" } });
    expect(await findJob(fakeDb({}, { jobs: [] }).db, "J-2")).toEqual({ status: "ready", value: null });
    expect(await findJob(fakeDb({}).db, "  ")).toEqual({ status: "ready", value: null });
  });
});

describe("cert pack", () => {
  const poFile = { storage_path: "org/po/1-MTC 12345.pdf", file_name: "MTC 12345.pdf", mime_type: "application/pdf" };
  // recorded: the pack file each PO file was already recorded against on this job (material_certs.po_attachment_id -> job_file_id)
  const io = (pack: { id: string; file_name: string }[], recorded: Record<string, string> = {}) => {
    const calls = { download: 0, attach: [] as string[] };
    const value: CertPackIo = {
      listPack: async () => pack,
      recordedPackFile: async (_job, attachmentId) => recorded[attachmentId] ?? null,
      download: async (a) => { calls.download += 1; return new File(["x"], a.file_name, { type: "application/pdf" }); },
      attach: async (_job, file) => { calls.attach.push(file.name); return { id: "jf-new", file_name: packFileName(file.name) }; },
    };
    return { value, calls };
  };
  it("a file picked from the PO's files is copied into the job's cert pack (the PO keeps its copy)", async () => {
    const { value, calls } = io([]);
    expect(await putInCertPack(value, "job", { attachmentId: "pa-1", attachment: poFile }, "12345")).toEqual({ jobFileId: "jf-new", added: true });
    expect(calls).toEqual({ download: 1, attach: ["MTC 12345.pdf"] });
  });
  it("a file uploaded in the box is used as is (no download)", async () => {
    const { value, calls } = io([]);
    await putInCertPack(value, "job", { attachmentId: "pa-1", attachment: poFile, file: new File(["x"], "MTC 12345.pdf") }, "12345");
    expect(calls.download).toBe(0);
    expect(calls.attach).toEqual(["MTC 12345.pdf"]);
  });
  it("never adds the same cert twice: the pack file is reused only for the same PO file already recorded on this job", async () => {
    const { value, calls } = io([{ id: "jf-1", file_name: "MTC 12345.pdf" }], { "pa-1": "jf-1" });
    expect(await putInCertPack(value, "job", { attachmentId: "pa-1", attachment: poFile }, "12345")).toEqual({ jobFileId: "jf-1", added: false });
    expect(calls).toEqual({ download: 0, attach: [] });
  });
  it("two different certs with the same file name: the second is added as its own pack file, never given the first one's", async () => {
    // cert A (HEAT-111, PO-A) is already in the pack as Certificate.pdf; cert B (HEAT-999, PO-B) is also called Certificate.pdf
    const certB = { storage_path: "org/po-b/2-Certificate.pdf", file_name: "Certificate.pdf", mime_type: "application/pdf" };
    const { value, calls } = io([{ id: "jf-1", file_name: "Certificate.pdf" }], { "pa-a": "jf-1" });
    const got = await putInCertPack(value, "job", { attachmentId: "pa-b", attachment: certB }, "HEAT-999");
    expect(got).toEqual({ jobFileId: "jf-new", added: true });
    expect(got.jobFileId).not.toBe("jf-1");
    expect(calls).toEqual({ download: 1, attach: ["Certificate (2).pdf"] });
    // a pack file of the same name that no cert of this PO file links (added by hand, or the link was emptied): also a new copy
    const loose = io([{ id: "jf-1", file_name: "MTC 12345.pdf" }]);
    expect(await putInCertPack(loose.value, "job", { attachmentId: "pa-1", attachment: poFile }, "12345")).toEqual({ jobFileId: "jf-new", added: true });
    expect(loose.calls.attach).toEqual(["MTC 12345 (2).pdf"]);
    // a recorded link to a pack file that has since gone: a new copy
    const gone = io([], { "pa-1": "jf-old" });
    expect(await putInCertPack(gone.value, "job", { attachmentId: "pa-1", attachment: poFile }, "12345")).toEqual({ jobFileId: "jf-new", added: true });
  });
  it("a distinct pack name: unchanged when free, (2), (3) when taken, ignoring case", () => {
    expect(uniquePackName([], "Cert A&B.pdf")).toBe("Cert A_B.pdf");
    expect(uniquePackName([{ id: "a", file_name: "scan0001.PDF" }], "scan0001.pdf")).toBe("scan0001 (2).pdf");
    expect(uniquePackName([{ id: "a", file_name: "scan0001.pdf" }, { id: "b", file_name: "scan0001 (2).pdf" }], "scan0001.pdf")).toBe("scan0001 (3).pdf");
    expect(uniquePackName([{ id: "a", file_name: "README" }], "README")).toBe("README (2)");
  });
});
