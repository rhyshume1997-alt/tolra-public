/**
 * BOUNDARY (module 4): lib/delivery-notes/delete-delivery-note.ts. Inputs: a real client whose requests are answered here. Output: pass/fail on what is
 * asked of the database, in which order, and what a person is told.
 * Must not change: no answer back is a failure; nothing is deleted while an e-mail waits or a read failed.
 */
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { canDeleteDeliveryNote, deleteDeliveryNote } from "@/lib/delivery-notes/delete-delivery-note";
import { ValidationError } from "@/lib/validation/schemas";

const NOTE = { id: "d1", ref: "DLN-0012" };
const NOW = new Date("2026-12-24T10:00:00Z");
const PATH = "org/delivery-notes/d1/1-photo.png";
type Answer = { status?: number; body: unknown };

/** Answers each table (and "storage"); what isn't given is an empty list, except the delete, which answers the note. */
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
        queries[what] = url.searchParams;
        if (what === "storage") bodies.push(await request.json());
        const answer = answers[what] ?? { body: what === "delivery_notes" ? [{ id: NOTE.id }] : [] };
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
    await expect(deleteDeliveryNote(db.client, NOTE, NOW)).resolves.toEqual({ filesLeft: false });
    expect(db.asked).toEqual(["GET email_history", "GET document_attachments", "DELETE delivery_notes", "DELETE storage"]);
    expect(Object.fromEntries(db.queries.email_history)).toMatchObject({ related_to_type: "eq.delivery_note", related_to_id: "eq.d1", status: "in.(drafted,sending,unknown)" });
    expect(Object.fromEntries(db.queries.document_attachments)).toMatchObject({ delivery_note_id: "eq.d1" });
    expect(Object.fromEntries(db.queries.delivery_notes)).toMatchObject({ id: "eq.d1", status: "in.(pending,awaiting)", select: "id" });
    expect(db.bodies).toEqual([{ prefixes: [PATH] }]);
  });

  it("asks nothing of the file store for a note with no files", async () => {
    const db = pretend();
    await expect(deleteDeliveryNote(db.client, NOTE, NOW)).resolves.toEqual({ filesLeft: false });
    expect(db.asked).not.toContain("DELETE storage");
  });

  it("treats no answer back as not deleted, and leaves the files", async () => {
    const db = pretend({ delivery_notes: { body: [] }, document_attachments: { body: [{ storage_path: PATH }] } });
    await expect(deleteDeliveryNote(db.client, NOTE, NOW)).rejects.toThrow("DLN-0012 wasn't deleted. It may have gone out already, or your access may have changed. Refresh and check.");
    expect(db.asked).not.toContain("DELETE storage");
  });

  it("passes on the database's refusal and leaves the files", async () => {
    const text = "Delivery note DLN-0012 has been invoiced, so it can't be deleted.";
    const db = pretend({ delivery_notes: refusal(text), document_attachments: { body: [{ storage_path: PATH }] } });
    await expect(deleteDeliveryNote(db.client, NOTE, NOW)).rejects.toMatchObject({ code: "42501", message: text });
    expect(db.asked).not.toContain("DELETE storage");
  });

  it.each([["email_history"], ["document_attachments"]])("stops before deleting when %s can't be read", async (table) => {
    const db = pretend({ [table]: refusal("permission denied") });
    await expect(deleteDeliveryNote(db.client, NOTE, NOW)).rejects.toMatchObject({ code: "42501" });
    expect(db.asked).not.toContain("DELETE delivery_notes");
  });

  it.each([
    ["a draft", [{ status: "drafted", skipped_until: null }], "is waiting. Send it or throw it away in Needs Approval"],
    ["a draft whose skip is over", [{ status: "drafted", skipped_until: "2026-12-20T10:00:00Z" }], "is waiting. Send it or throw it away in Needs Approval"],
    ["a skipped draft, which that page doesn't show yet", [{ status: "drafted", skipped_until: "2026-12-30T10:00:00Z" }], "was skipped and comes back to Needs Approval on"],
    ["one being sent", [{ status: "sending", skipped_until: null }], "may have been sent. Check it in Needs Approval"],
    ["one whose sending isn't known", [{ status: "drafted", skipped_until: null }, { status: "unknown", skipped_until: null }], "may have been sent. Check it in Needs Approval"],
  ])("keeps the note for %s", async (_, body, words) => {
    const db = pretend({ email_history: { body } });
    const failure = await deleteDeliveryNote(db.client, NOTE, NOW).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ValidationError);
    expect((failure as Error).message).toContain(`An email about DLN-0012 ${words}`);
    expect(db.asked).toEqual(["GET email_history"]);
  });

  it.each([["an error", { status: 500, body: { message: "no" } }], ["fewer files than asked for", { body: [] }]])("the note is still deleted when the file store answers %s", async (_, storage) => {
    const db = pretend({ document_attachments: { body: [{ storage_path: PATH }] }, storage });
    await expect(deleteDeliveryNote(db.client, NOTE, NOW)).resolves.toEqual({ filesLeft: true });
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
