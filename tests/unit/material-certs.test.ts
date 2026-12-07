// Boundary: the pure rules and the database calls of Material certs (Track F, p192): the suggester, the line list, the Confirm check, row parsing,
// and that the store sends exactly p192's argument names and keeps "not available yet" apart from errors.
import { describe, expect, it, vi } from "vitest";

import { MATERIAL_CERT_HINTS, canAddCert, certLineOptions, confirmProblem, rowToCert } from "@/lib/material-certs/certs";
import { confirmCert, findJob, loadCerts, recordCert, removeCert } from "@/lib/material-certs/store";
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
      p_suggested_cert_no: "1", p_suggested_heat_no: null, p_source: "file_name", p_inbound_email: "e", p_inbound_attachment: null, p_request_id: "r" });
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
  it("findJob: found, none, blank", async () => {
    const found = await findJob(fakeDb({}, { jobs: [{ id: "j1", job_no: "J-1" }] }).db, " J-1 ");
    expect(found).toEqual({ status: "ready", value: { id: "j1", jobNo: "J-1" } });
    expect(await findJob(fakeDb({}, { jobs: [] }).db, "J-2")).toEqual({ status: "ready", value: null });
    expect(await findJob(fakeDb({}).db, "  ")).toEqual({ status: "ready", value: null });
  });
});
