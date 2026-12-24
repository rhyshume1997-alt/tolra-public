/**
 * Deleting a delivery note that has not gone out (lib/delivery-notes/delete-delivery-note.ts) against the database's own rules: admin and
 * office only, its items and files go with it, its quantities are free on the order again, its number is not used again, and a note that has
 * gone out, is on a live invoice or has an e-mail that may be on its way stays. A draft e-mail goes with it. Also the status guard of Mark Despatched (lib/delivery-note-update.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deleteDeliveryNote, noteToDelete } from "@/lib/delivery-notes/delete-delivery-note";
import { NOT_GONE_OUT, NoDeliveryNotesUpdated, updateDeliveryNotes } from "@/lib/delivery-note-update";
import { DOCUMENT_ATTACHMENTS_BUCKET, attachmentPath } from "@/lib/document-attachments";
import { type SyntheticWorld, adminClient, createSyntheticWorld, destroySyntheticWorld, signedInClient, verifyBackendIdentity } from "../support/fixtures";

let world: SyntheticWorld;
const as: Record<string, SupabaseClient> = {};
let n = 0;
const TODAY = new Date().toISOString().slice(0, 10);
const org = () => world.tenants.alpha.id;

beforeAll(async () => {
  await verifyBackendIdentity();
  world = await createSyntheticWorld();
  for (const role of ["admin", "office", "workshop", "viewer"] as const) as[role] = await signedInClient(world.tenants.alpha.users[role]);
  as.betaAdmin = await signedInClient(world.tenants.beta.users.admin);
});

afterAll(async () => {
  if (!world) return;
  const bucket = adminClient().storage.from(DOCUMENT_ATTACHMENTS_BUCKET);
  const folder = `${org()}/delivery-notes`;
  for (const parent of (await bucket.list(folder, { limit: 200 })).data ?? []) {
    const files = (await bucket.list(`${folder}/${parent.name}`, { limit: 200 })).data ?? [];
    if (files.length) await bucket.remove(files.map((file) => `${folder}/${parent.name}/${file.name}`));
  }
  await destroySyntheticWorld(world.runId);
});

/** An open order with one line of 1. */
async function order() {
  n += 1;
  const { data, error } = await adminClient().from("sales_orders").insert({
    organization_id: org(), so_number: `SO-DEL-${world.runId}-${n}`, customer_po: `PO-DEL-${world.runId}-${n}`, customer: "Delete Co", total_value: 100, status: "open",
  }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}
const left = async (orderId: string) => {
  const { data, error } = await as.office.rpc("despatch_lines", { p_order: orderId, p_job: null });
  if (error) throw new Error(error.message);
  return (data as Array<{ line_id: string; remaining: number }>)[0];
};
const make = async (orderId: string) => as.office.rpc("create_delivery_note", {
  p_order: orderId, p_job: null, p_ship_date: TODAY, p_tax_date: TODAY, p_ship_via: "Own van", p_notes: null, p_lines: [{ line_id: (await left(orderId)).line_id, quantity: 1 }],
});
async function waiting(orderId?: string) {
  const { data, error } = await make(orderId ?? await order());
  if (error) throw new Error(error.message);
  return { id: String(data.id), ref: String(data.dn_number) };
}
const stored = async (id: string) => (await adminClient().from("delivery_notes").select("status").eq("id", id)).data!.map((row) => row.status as string);
const NOT_DELETED = /wasn't deleted\. It may have gone out already/;

describe("deleting a delivery note that has not gone out", () => {
  it("frees the order's quantity for a correct note, takes its items, gives the next number and is in the admin's Activity", async () => {
    const orderId = await order();
    const wrong = await waiting(orderId);
    expect(Number((await left(orderId)).remaining)).toBe(0);
    expect((await make(orderId)).error?.message).toContain("More than is left to despatch");

    await expect(deleteDeliveryNote(as.office, wrong)).resolves.toEqual({ filesLeft: false, draftsLeft: false, draftsGone: [] });
    expect(await stored(wrong.id)).toEqual([]);
    expect((await adminClient().from("delivery_note_items").select("id").eq("delivery_note_id", wrong.id)).data).toEqual([]);
    expect(Number((await left(orderId)).remaining)).toBe(1);

    const right = await waiting(orderId);
    expect(Number(right.ref.replace(/\D/g, ""))).toBe(Number(wrong.ref.replace(/\D/g, "")) + 1);
    const activity = await as.admin.rpc("org_activity", { p_from: null, p_to: null, p_actor: world.tenants.alpha.users.office.id, p_table: "delivery_notes", p_before: null, p_before_id: null, p_limit: 200 });
    expect(activity.error).toBeNull();
    expect((activity.data as Array<{ action: string; entity_table: string; entity_id: string }>).filter((row) => row.action === "DELETE" && row.entity_table === "delivery_notes" && row.entity_id === wrong.id)).toHaveLength(1);
  });

  it("an admin can; the workshop, a viewer and another company can't, and are told so", async () => {
    const note = await waiting();
    for (const who of ["workshop", "viewer", "betaAdmin"]) {
      await expect(deleteDeliveryNote(as[who], note), who).rejects.toThrow(NOT_DELETED);
      expect(await stored(note.id), who).toEqual(["awaiting"]);
    }
    await deleteDeliveryNote(as.admin, note);
    expect(await stored(note.id)).toEqual([]);
  });

  it("its stored files go with it", async () => {
    const note = await waiting();
    const path = attachmentPath(org(), { kind: "delivery_note", id: note.id }, "photo.pdf");
    const bucket = as.office.storage.from(DOCUMENT_ATTACHMENTS_BUCKET);
    expect((await bucket.upload(path, Buffer.from("%PDF-1.4\n%synthetic\n"), { contentType: "application/pdf" })).error).toBeNull();
    expect((await as.office.from("document_attachments").insert({
      organization_id: org(), delivery_note_id: note.id, file_name: "photo.pdf", storage_path: path, mime_type: "application/pdf", size_bytes: 20, uploaded_by: world.tenants.alpha.users.office.id,
    })).error).toBeNull();
    await expect(deleteDeliveryNote(as.office, note)).resolves.toEqual({ filesLeft: false, draftsLeft: false, draftsGone: [] });
    expect((await adminClient().from("document_attachments").select("id").eq("storage_path", path)).data).toEqual([]);
    expect((await adminClient().storage.from(DOCUMENT_ATTACHMENTS_BUCKET).list(path.slice(0, path.lastIndexOf("/")))).data).toEqual([]);
  });

  it("not once it has gone out", async () => {
    for (const status of ["despatched", "delivered", "signed"]) {
      const note = await waiting();
      expect((await adminClient().from("delivery_notes").update({ status }).eq("id", note.id)).error).toBeNull();
      await expect(deleteDeliveryNote(as.office, note), status).rejects.toThrow(NOT_DELETED);
      // Without the page's own status check, the database refuses it in words.
      expect((await as.office.from("delivery_notes").delete().eq("id", note.id).select("id")).error, status).toMatchObject({ code: "42501", message: `Delivery note ${note.ref} has been sent out, so it can't be deleted.` });
      expect(await stored(note.id)).toEqual([status]);
    }
  });

  it("not while it is on a draft or an issued invoice, with the database's reason; a void one doesn't hold it, and no invoice is changed", async () => {
    const note = await waiting();
    const service = adminClient();
    const made = await as.office.rpc("create_with_lines", {
      p_parent: "invoices", p_header: { customer: "Delete Co", subtotal: 100, carriage: 0, vat: 20, total: 120, vat_enabled: true, carriage_vat: true, status: "draft", amount_paid: 0, due_date: "2099-01-31" },
      p_child: "invoice_line_items", p_fk: "invoice_id", p_lines: [{ position: 0, description: "Bush", quantity: 1, unit_price: 100, vat_pct: 20, vat_exempt: false }],
    });
    expect(made.error).toBeNull();
    const invoice = String(made.data);
    expect((await service.from("delivery_notes").update({ invoice_id: invoice }).eq("id", note.id)).error).toBeNull();
    const refused = { code: "42501", message: `Delivery note ${note.ref} has been invoiced, so it can't be deleted.` };
    await expect(deleteDeliveryNote(as.office, note)).rejects.toMatchObject(refused);
    expect((await as.office.rpc("issue_invoice", { p_invoice: invoice })).error).toBeNull();
    await expect(deleteDeliveryNote(as.office, note)).rejects.toMatchObject(refused);
    expect((await service.from("invoices").update({ status: "void" }).eq("id", invoice)).error).toBeNull();
    const before = (await service.from("invoices").select("*").eq("id", invoice).single()).data;
    expect(before).toMatchObject({ status: "void", total: 120 });
    await deleteDeliveryNote(as.office, note);
    expect(await stored(note.id)).toEqual([]);
    expect((await service.from("invoices").select("*").eq("id", invoice).single()).data).toEqual(before);
  });

  /** An e-mail recorded on the note. */
  async function mailed(note: { id: string }, status: string, fields: Record<string, unknown> = {}) {
    const { data, error } = await adminClient().from("email_history").insert({
      organization_id: org(), to_email: "goods@example.test", subject: "Delivery note", body: "Hello", status, related_to_type: "delivery_note", related_to_id: note.id, ...fields,
    }).select("id").single();
    if (error) throw new Error(error.message);
    return data.id as string;
  }
  const statusOf = async (id: string) => (await adminClient().from("email_history").select("status").eq("id", id)).data!.map((row) => row.status as string);

  it("not while an e-mail about it may have gone; once that is settled the question knows it was e-mailed, it can go, and the history stays", async () => {
    const note = await waiting();
    await expect(noteToDelete(as.office, note)).resolves.toMatchObject({ id: note.id, ref: note.ref, status: "awaiting", emailed_at: "" });
    const email = await mailed(note, "sending");
    for (const status of ["sending", "unknown"]) {
      expect((await adminClient().from("email_history").update({ status }).eq("id", email)).error).toBeNull();
      await expect(noteToDelete(as.office, note), status).rejects.toThrow("may have been sent");
      await expect(deleteDeliveryNote(as.office, note), status).rejects.toThrow("may have been sent");
    }
    expect(await stored(note.id)).toEqual(["awaiting"]);
    // As app/api/email/resolve settles it: the note's own e-mailed time stays empty.
    expect((await adminClient().from("email_history").update({ status: "sent_manually", sent_at: "2026-12-21T09:00:00Z" }).eq("id", email)).error).toBeNull();
    expect(Date.parse((await noteToDelete(as.office, note)).emailed_at)).toBe(Date.parse("2026-12-21T09:00:00Z"));
    await deleteDeliveryNote(as.office, note);
    expect(await statusOf(email)).toEqual(["sent_manually"]);
  });

  it("a draft e-mail about it, waiting or skipped, goes with it; another note's stays, and so does its own when the note is refused", async () => {
    const [note, other] = [await waiting(), await waiting()];
    const [draft, skipped, others] = [await mailed(note, "drafted"), await mailed(note, "drafted", { skipped_until: "2099-01-01T00:00:00Z" }), await mailed(other, "drafted", { body: `Instead of ${note.ref}` })];
    expect((await adminClient().from("delivery_notes").update({ status: "despatched" }).eq("id", note.id)).error).toBeNull();
    await expect(deleteDeliveryNote(as.office, note)).rejects.toThrow(NOT_DELETED);
    expect(await statusOf(draft)).toEqual(["drafted"]);
    const again = await waiting();
    expect((await adminClient().from("email_history").update({ related_to_id: again.id }).in("id", [draft, skipped])).error).toBeNull();
    const { draftsGone, ...leftBehind } = await deleteDeliveryNote(as.office, again);
    expect(leftBehind).toEqual({ filesLeft: false, draftsLeft: false });
    expect(draftsGone.map((row) => row.id).sort()).toEqual([draft, skipped].sort());
    expect([await stored(again.id), await statusOf(draft), await statusOf(skipped), await statusOf(others)]).toEqual([[], [], [], ["drafted"]]);
  });

  it("an e-mail with several notes counts for each note it names, not only for the first, where it is recorded", async () => {
    const [first, second, third] = [await waiting(), await waiting(), await waiting()];
    const email = await mailed(first, "unknown", { subject: "2 delivery notes", body: `${first.ref}: awaiting\n${second.ref}: awaiting` });
    await expect(deleteDeliveryNote(as.office, second)).rejects.toThrow("may have been sent");
    await expect(noteToDelete(as.office, third)).resolves.toMatchObject({ emailed_at: "" });
    expect((await adminClient().from("email_history").update({ status: "sent_via_system", sent_at: "2026-12-21T09:00:00Z" }).eq("id", email)).error).toBeNull();
    expect((await noteToDelete(as.office, second)).emailed_at).not.toBe("");
    await deleteDeliveryNote(as.office, second);
    expect(await stored(second.id)).toEqual([]);
  });
});

describe("Mark Despatched only changes a note that is still waiting", () => {
  it("changes nothing on one someone else has marked, and never writes over a signature", async () => {
    const note = await waiting();
    const despatch = (who: string) => updateDeliveryNotes(as[who], [note.id], { status: "despatched" }, NOT_GONE_OUT);
    await expect(despatch("workshop")).resolves.toEqual([note.id]);
    await expect(despatch("office")).rejects.toBeInstanceOf(NoDeliveryNotesUpdated);
    expect((await as.workshop.from("delivery_notes").update({ status: "signed", signed_by_name: "A. Driver", signed_at: new Date().toISOString() }).eq("id", note.id).select("id")).data).toHaveLength(1);
    await expect(despatch("office")).rejects.toBeInstanceOf(NoDeliveryNotesUpdated);
    expect(await stored(note.id)).toEqual(["signed"]);
  });
});
