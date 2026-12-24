/**
 * BOUNDARY (module 4): lib/delivery-notes/delete-delivery-note.ts. Inputs: a real client whose requests are answered here. Output: pass/fail on what is
 * asked of the database, in which order, and what a person is told.
 * Must not change: no answer back is a failure; nothing is deleted while an e-mail may be on its way or a read failed; a
 * draft goes only after the note has.
 */
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { canDeleteDeliveryNote, deleteDeliveryNote, noteToDelete } from "@/lib/delivery-notes/delete-delivery-note";
import { ValidationError } from "@/lib/validation/schemas";

const NOTE = { id: "d1", ref: "DLN-0012" };
const PATH = "org/delivery-notes/d1/1-photo.png";
type Answer = { status?: number; body: unknown };
const email = (fields: Record<string, unknown>) => ({ id: "e1", status: "drafted", related_to_id: "d1", subject: "Delivery note", body: "Hello", sent_at: null, drafted_at: "2026-12-20T09:00:00Z", ...fields });

/** Answers each table (and "storage", or a method with its table); what isn't given is an empty list, except the delete, which answers the note. */
function pretend(answers: Record<string, Answer> = {}) {
  const asked: string[] = [];
  const queries: Record<string, URLSearchParams> = {};
  const bodies: unknown[] = [];
  const client = createClient("https://delivery.example.test", "local-test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const what = url.pathname.startsWith("/storage/") ? "storage" : url.pathname.split("/").pop()!;
        asked.push(`${request.method} ${what}`);
        queries[what] = queries[`${request.method} ${what}`] = url.searchParams;
        if (what === "storage") bodies.push(await request.json());
        const answer = answers[`${request.method} ${what}`] ?? answers[what] ?? { body: what === "delivery_notes" ? [{ id: NOTE.id }] : [] };
        return Response.json(answer.body, { status: answer.status ?? 200 });
      },
    },
  });
  return { client, asked, queries, bodies };
}
const refusal = (message: string) => ({ status: 403, body: { code: "42501", message, details: null, hint: null } });

describe("deleteDeliveryNote", () => {
  it("looks for e-mails, then files, then deletes only a note still waiting, then removes the files", async () => {
    const db = pretend({ document_attachments: { body: [{ storage_path: PATH }] }, storage: { body: [{ name: PATH }] } });
    await expect(deleteDeliveryNote(db.client, NOTE)).resolves.toEqual({ filesLeft: false, draftsLeft: false, draftsGone: [] });
    expect(db.asked).toEqual(["GET email_history", "GET document_attachments", "DELETE delivery_notes", "DELETE storage"]);
    expect(Object.fromEntries(db.queries.email_history)).toMatchObject({
      related_to_type: "eq.delivery_note", status: "in.(drafted,sending,unknown,sent_via_system,sent_manually)",
      or: '(related_to_id.eq.d1,subject.ilike."%DLN-0012%",body.ilike."%DLN-0012%")',
    });
    expect(Object.fromEntries(db.queries.document_attachments)).toMatchObject({ delivery_note_id: "eq.d1" });
    expect(Object.fromEntries(db.queries.delivery_notes)).toMatchObject({ id: "eq.d1", status: "in.(pending,awaiting)", select: "id" });
    expect(db.bodies).toEqual([{ prefixes: [PATH] }]);
  });

  it("asks nothing of the file store for a note with no files", async () => {
    const db = pretend();
    await expect(deleteDeliveryNote(db.client, NOTE)).resolves.toEqual({ filesLeft: false, draftsLeft: false, draftsGone: [] });
    expect(db.asked).not.toContain("DELETE storage");
  });

  it("treats no answer back as not deleted, and leaves the files", async () => {
    const db = pretend({ delivery_notes: { body: [] }, document_attachments: { body: [{ storage_path: PATH }] } });
    await expect(deleteDeliveryNote(db.client, NOTE)).rejects.toThrow("DLN-0012 wasn't deleted. It may have gone out already, or your access may have changed. Refresh and check.");
    expect(db.asked).not.toContain("DELETE storage");
  });

  it("passes on the database's refusal and leaves the files", async () => {
    const text = "Delivery note DLN-0012 has been invoiced, so it can't be deleted.";
    const db = pretend({ delivery_notes: refusal(text), document_attachments: { body: [{ storage_path: PATH }] } });
    await expect(deleteDeliveryNote(db.client, NOTE)).rejects.toMatchObject({ code: "42501", message: text });
    expect(db.asked).not.toContain("DELETE storage");
  });

  it.each([["email_history"], ["document_attachments"]])("stops before deleting when %s can't be read", async (table) => {
    const db = pretend({ [table]: refusal("permission denied") });
    await expect(deleteDeliveryNote(db.client, NOTE)).rejects.toMatchObject({ code: "42501" });
    expect(db.asked).not.toContain("DELETE delivery_notes");
  });

  it.each([
    ["one being sent", [email({ status: "sending" })]],
    ["one whose sending isn't known", [email({}), email({ id: "e2", status: "unknown" })]],
    ["one recorded on another note that names it", [email({ status: "unknown", related_to_id: "d2", body: "DLN-0011: awaiting\nDLN-0012: awaiting" })]],
  ])("keeps the note for %s", async (_, body) => {
    const db = pretend({ email_history: { body } });
    const failure = await deleteDeliveryNote(db.client, NOTE).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ValidationError);
    expect((failure as Error).message).toBe("An email about DLN-0012 may have been sent. Check it in Needs Approval first, then delete the note.");
    expect(db.asked).toEqual(["GET email_history"]);
  });

  it.each([["waiting", null], ["skipped for some days, which Needs Approval doesn't show", "2099-12-30T10:00:00Z"]])("removes its own draft that is %s, once the note has gone, and no other note's", async (_, skipped_until) => {
    const mails = [email({ skipped_until }), email({ id: "e2", related_to_id: "d2", body: "DLN-0012 and DLN-0013" }), email({ id: "e3", status: "sent_via_system" })];
    const db = pretend({ "GET email_history": { body: mails }, "DELETE email_history": { body: [{ id: "e1" }] } });
    await expect(deleteDeliveryNote(db.client, NOTE)).resolves.toEqual({ filesLeft: false, draftsLeft: false, draftsGone: [{ id: "e1", subject: "Delivery note", related_to_type: "delivery_note", related_to_id: "d1" }] });
    expect(db.asked).toEqual(["GET email_history", "GET document_attachments", "DELETE delivery_notes", "DELETE email_history"]);
    expect(Object.fromEntries(db.queries["DELETE email_history"])).toMatchObject({ related_to_type: "eq.delivery_note", related_to_id: "eq.d1", status: "eq.drafted", id: "in.(e1)" });
  });

  it("leaves the draft when the note wasn't deleted", async () => {
    const db = pretend({ "GET email_history": { body: [email({})] }, delivery_notes: { body: [] } });
    await expect(deleteDeliveryNote(db.client, NOTE)).rejects.toThrow("DLN-0012 wasn't deleted.");
    expect(db.asked).not.toContain("DELETE email_history");
  });

  it.each([["an error", { status: 500, body: { message: "no" } }], ["nothing, as it is being sent now", { body: [] }]])("the note is still deleted when removing the draft answers %s, and it is said", async (_, answer) => {
    const db = pretend({ "GET email_history": { body: [email({})] }, "DELETE email_history": answer });
    await expect(deleteDeliveryNote(db.client, NOTE)).resolves.toEqual({ filesLeft: false, draftsLeft: true, draftsGone: [] });
  });

  it.each([["an error", { status: 500, body: { message: "no" } }], ["fewer files than asked for", { body: [] }]])("the note is still deleted when the file store answers %s", async (_, storage) => {
    const db = pretend({ document_attachments: { body: [{ storage_path: PATH }] }, storage });
    await expect(deleteDeliveryNote(db.client, NOTE)).resolves.toEqual({ filesLeft: true, draftsLeft: false, draftsGone: [] });
  });
});

describe("noteToDelete", () => {
  const row = (fields: Record<string, unknown> = {}) => ({ body: [{ id: "d1", dn_number: "DLN-0012", customer: "Acme", status: "awaiting", sales_order_id: "s1", emailed_at: null, ...fields }] });
  const emailedAt = async (emails: unknown[], fields: Record<string, unknown> = {}) => (await noteToDelete(pretend({ delivery_notes: row(fields), email_history: { body: emails } }).client, NOTE)).emailed_at;
  const AT = "2026-12-21T09:00:00+00:00";

  it("reads the note again, only while it is still waiting, and deletes nothing", async () => {
    const db = pretend({ delivery_notes: row() });
    await expect(noteToDelete(db.client, NOTE)).resolves.toMatchObject({ id: "d1", ref: "DLN-0012", salesOrderId: "s1", emailed_at: "" });
    expect(Object.fromEntries(db.queries.delivery_notes)).toMatchObject({ id: "eq.d1", status: "in.(pending,awaiting)" });
    expect(db.asked).toEqual(["GET delivery_notes", "GET email_history"]);
  });

  it("knows it was emailed from the note itself or from the email history, and gives the latest time", async () => {
    expect(await emailedAt([], { emailed_at: AT })).toBe(AT);
    for (const status of ["sent_via_system", "sent_manually"]) expect(await emailedAt([email({ status, sent_at: AT })]), status).toBe(AT);
    expect(await emailedAt([email({ status: "sent_via_system", sent_at: AT })], { emailed_at: "2026-12-20T09:00:00Z" })).toBe(AT);
    expect(await emailedAt([email({ status: "sent_via_system" })]), "with no sent time").toBe("2026-12-20T09:00:00Z");
    expect(await emailedAt([email({})]), "a draft").toBe("");
  });

  it("counts an email recorded on another note that names this one, not one that names a longer number", async () => {
    const shared = (body: string) => [email({ status: "sent_via_system", related_to_id: "d2", sent_at: AT, body })];
    expect(await emailedAt(shared("DLN-0011: awaiting\nDLN-0012: awaiting"))).toBe(AT);
    expect(await emailedAt(shared("DLN-0011: awaiting\nDLN-00123: awaiting"))).toBe("");
  });

  it("refuses at once when an email may be on its way, when it has gone out, or when something can't be read", async () => {
    await expect(noteToDelete(pretend({ delivery_notes: row(), email_history: { body: [email({ status: "unknown" })] } }).client, NOTE)).rejects.toThrow("may have been sent");
    await expect(noteToDelete(pretend({ delivery_notes: { body: [] } }).client, NOTE)).rejects.toThrow("DLN-0012 wasn't deleted. It may have gone out already");
    await expect(noteToDelete(pretend({ delivery_notes: row(), email_history: refusal("permission denied") }).client, NOTE)).rejects.toMatchObject({ code: "42501" });
  });
});

describe("canDeleteDeliveryNote", () => {
  it("offers it to admin and office for a note still waiting, and never for a sample row", () => {
    const offered = (role: string | null, status: string, demo = false) => canDeleteDeliveryNote({ status, demo }, role);
    for (const role of ["admin", "office"]) for (const status of ["pending", "awaiting"]) expect(offered(role, status), `${role} ${status}`).toBe(true);
    for (const status of ["despatched", "delivered", "signed", ""]) expect(offered("admin", status), status).toBe(false);
    for (const role of ["workshop", "viewer", null]) expect(offered(role, "awaiting"), String(role)).toBe(false);
    expect(offered("admin", "awaiting", true)).toBe(false);
  });
});
