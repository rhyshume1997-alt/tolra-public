// Boundary: the pure rules and database calls of Customer complaints (Track F, p195): row parsing, the stage and what can be done next, the
// qty check, the order of the list, and that the store sends exactly p195's argument names.
import { describe, expect, it, vi } from "vitest";

import { type Complaint, complaintActions, complaintStage, likeLiteral, qtyProblem, rowToComplaint, sortComplaints } from "@/lib/complaints/complaints";
import { closeComplaint, findRecord, loadComplaints, loadCustomerRecords, raiseComplaintNcr, recordComplaint } from "@/lib/complaints/store";
import type { Db } from "@/lib/supplier-side/db";

const row = {
  id: "c1", customer_id: null, customer_name: "Acme", received_on: "2026-12-01", job_id: "j1", invoice_id: null, delivery_note_id: null,
  what_wrong: "Bore oversize", qty_affected: "2.000", return_wanted: true, filed_document_id: null, inbound_email_id: null, status: "open",
  ncr_problem_id: null, ncr_raised_at: null, recorded_at: "2026-12-01T09:00:00Z", closed_at: null, close_note: null,
};

describe("rows and stages", () => {
  it("a complaint row is read; anything that does not look like one is refused, never guessed", () => {
    expect(rowToComplaint(row)).toMatchObject({ id: "c1", customerName: "Acme", qtyAffected: "2.000", returnWanted: true, status: "open" });
    expect(rowToComplaint({ ...row, status: "resolved" })).toBeNull();
    expect(rowToComplaint({ ...row, return_wanted: null })).toBeNull();
    expect(rowToComplaint({ ...row, what_wrong: undefined })).toBeNull();
    expect(rowToComplaint(null)).toBeNull();
  });
  it("stage and next steps: raise the NCR once (a job is needed), close once", () => {
    const c = rowToComplaint(row) as Complaint;
    expect([complaintStage(c), complaintActions(c)]).toEqual(["open", { raiseNcr: true, needsJob: false, close: true }]);
    expect(complaintActions({ ...c, jobId: null })).toEqual({ raiseNcr: true, needsJob: true, close: true });
    const raised = { ...c, ncrRaisedAt: "2026-12-02T10:00:00Z" };
    expect([complaintStage(raised), complaintActions(raised)]).toEqual(["ncr_raised", { raiseNcr: false, needsJob: false, close: true }]);
    const closed = { ...c, status: "closed" as const };
    expect([complaintStage(closed), complaintActions(closed)]).toEqual(["closed", { raiseNcr: false, needsJob: false, close: false }]);
  });
  it("qty: empty is none; more than 0 with up to 3 decimal places", () => {
    for (const ok of ["", " ", "2", "0.5", "1.125"]) expect(qtyProblem(ok)).toBeNull();
    for (const bad of ["0", "-1", "1.2345", "two", "1e3"]) expect(qtyProblem(bad)).not.toBeNull();
  });
  it("open complaints come first, newest in first; closed ones after", () => {
    const c = rowToComplaint(row) as Complaint;
    const list = [
      { ...c, id: "old-open", receivedOn: "2026-11-01" }, { ...c, id: "closed-new", status: "closed" as const, receivedOn: "2026-12-05" },
      { ...c, id: "new-open", receivedOn: "2026-12-04" },
    ];
    expect(sortComplaints(list).map((x) => x.id)).toEqual(["new-open", "old-open", "closed-new"]);
  });
  it("a customer name in a filter takes % and _ literally", () => {
    expect(likeLiteral(" 100%_Steel\\ ")).toBe("100\\%\\_Steel\\\\");
  });
});

function fakeDb(answers: Record<string, { data?: unknown; error?: unknown }>, tables: Record<string, unknown[] | { error: unknown }> = {}) {
  const rpc = vi.fn(async (...call: [string, unknown?]) => answers[call[0]] ?? { data: null, error: null });
  const filters: { table: string; method: string; args: unknown[] }[] = [];
  const from = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    const result = () => {
      const t = tables[table];
      return t && !Array.isArray(t) ? { data: null, error: t.error } : { data: t ?? [], error: null };
    };
    for (const m of ["select", "eq", "order", "in", "ilike"]) chain[m] = (...args: unknown[]) => { filters.push({ table, method: m, args }); return chain; };
    chain.limit = async () => result();
    chain.range = async (start: number) => (start === 0 ? result() : { data: [], error: null });
    return chain;
  });
  return { db: { rpc, from } as unknown as Db, rpc, filters };
}

describe("store", () => {
  it("record sends p195's argument names; the qty exactly as typed", async () => {
    const { db, rpc } = fakeDb({ record_complaint: { data: { complaint_id: "c", status: "open" } } });
    const result = await recordComplaint(db, {
      customerId: null, customerName: " Acme ", receivedOn: "2026-12-01", jobId: "j", invoiceId: null, deliveryNoteId: "d", whatWrong: " Bore oversize ",
      qty: " 2.5 ", returnWanted: true, filedDocumentId: null, requestId: "r",
    });
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("record_complaint", {
      p_customer: null, p_customer_name: "Acme", p_received_on: "2026-12-01", p_job: "j", p_invoice: null, p_delivery_note: "d", p_what_wrong: "Bore oversize",
      p_qty: "2.5", p_return_wanted: true, p_filed_document: null, p_inbound_email: null, p_inbound_attachment: null, p_request_id: "r",
    });
  });
  it("raise and close call their own functions; a refusal comes back in plain words", async () => {
    const { db, rpc } = fakeDb({ raise_complaint_ncr: { error: { code: "22023", hint: "needs_job", message: "x" } } });
    expect(await raiseComplaintNcr(db, "c", null, "r")).toMatchObject({ ok: false, message: "Pick the job to raise the NCR on." });
    expect(rpc).toHaveBeenCalledWith("raise_complaint_ncr", { p_complaint: "c", p_job: null, p_request_id: "r" });
    await closeComplaint(db, "c", " settled ");
    expect(rpc).toHaveBeenCalledWith("close_complaint", { p_complaint: "c", p_note: "settled" });
  });
  it("finds a record by its number exactly as typed; looks up a customer's documents by name", async () => {
    const { db, filters } = fakeDb({}, { jobs: [{ id: "j1", job_no: "J-1" }], invoices: [], delivery_notes: [] });
    expect(await findRecord(db, "job", " J-1 ")).toEqual({ status: "ready", value: "j1" });
    expect(filters).toContainEqual({ table: "jobs", method: "eq", args: ["job_no", "J-1"] });
    const recs = await loadCustomerRecords(db, "Acme_Ltd");
    expect(recs).toEqual({ status: "ready", value: { jobs: [{ id: "j1", label: "J-1" }], invoices: [], deliveryNotes: [] } });
    expect(filters).toContainEqual({ table: "invoices", method: "ilike", args: ["customer", "Acme\\_Ltd"] });
    expect(await loadCustomerRecords(db, " ")).toEqual({ status: "ready", value: { jobs: [], invoices: [], deliveryNotes: [] } });
  });
  it("load: a missing table is 'not available yet'; a bad row is an error, never guessed", async () => {
    const { db: missing } = fakeDb({}, { customer_complaints: { error: { code: "42P01", message: "relation does not exist" } } });
    expect((await loadComplaints(missing)).status).toBe("unavailable");
    const { db: bad } = fakeDb({}, { customer_complaints: [{ ...row, status: "weird" }] });
    expect((await loadComplaints(bad)).status).toBe("error");
    const { db: good } = fakeDb({}, { customer_complaints: [row] });
    expect(await loadComplaints(good)).toMatchObject({ status: "ready", value: [{ id: "c1" }] });
  });
});
