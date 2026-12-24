/**
 * Taking a purchase order back (lib/purchase-orders/purchase-order-undo) against the real database rules: an office user can delete a draft,
 * cancel, reopen and put back; the history keeps who and what; workshop and viewer change nothing; and a live goods receipt or supplier bill stops it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cancelOrder, deleteDraft, liveReceipt, putBackOrder, reopenOrder } from "@/lib/purchase-orders/purchase-order-undo";
import { type SyntheticWorld, adminClient, createSyntheticWorld, destroySyntheticWorld, signedInClient, verifyBackendIdentity, withDb } from "../support/fixtures";

let world: SyntheticWorld;
let office: SupabaseClient;
let jobId = "";
let seq = 0;
const SUPPLIER = "Undo Steel Ltd";
const NOW = new Date("2026-12-24T10:00:00Z");

beforeAll(async () => {
  await verifyBackendIdentity();
  world = await createSyntheticWorld();
  office = await signedInClient(world.tenants.alpha.users.office);
  const service = adminClient();
  const listed = await service.from("suppliers").insert({ organization_id: world.tenants.alpha.id, name: SUPPLIER });
  if (listed.error) throw new Error(`suppliers: ${listed.error.message}`);
  const job = await service.from("jobs").insert({ organization_id: world.tenants.alpha.id, job_no: `J-U1-${world.runId}`, customer: "Undo Co" }).select("id").single();
  if (job.error) throw new Error(`job: ${job.error.message}`);
  jobId = job.data.id as string;
});

afterAll(async () => {
  if (world) await destroySyntheticWorld(world.runId);
});

/** An order the office user drafted and moved through `statuses` (none: still a draft). */
async function make(...statuses: string[]) {
  seq += 1;
  const ref = `PO-U${seq}-${world.runId}`;
  const { data, error } = await office.from("purchase_orders")
    .insert({ organization_id: world.tenants.alpha.id, po_ref: ref, po_number: ref, supplier: SUPPLIER, total_value: 250, status: "draft", notes: "Ring first", job_id: jobId, items: [{ description: "Bar", qty: 10, unit_price: 25 }] })
    .select("id").single();
  expect(error).toBeNull();
  const id = data!.id as string;
  for (const status of statuses) expect((await office.from("purchase_orders").update({ status, ...(status === "received" ? { received_at: "2026-12-20T10:00:00Z" } : {}) }).eq("id", id)).error).toBeNull();
  return { id, status: statuses.at(-1) ?? "draft", supplier: SUPPLIER };
}
const stored = async (id: string) => (await adminClient().from("purchase_orders").select("*").eq("id", id).maybeSingle()).data as Record<string, unknown> | null;
type Change = { actor_name: string | null; changes: Record<string, { from?: unknown; to?: unknown }> | null };
const history = async (id: string) => ((await office.rpc("record_activity", { p_table: "purchase_orders", p_id: id })).data ?? []) as Change[];

describe("taking a purchase order back", () => {
  it("cancels a sent order with its reason, keeps the history, and reopens it to sent with its notes as they were", async () => {
    const po = await make("issued", "sent");
    expect(await cancelOrder(office, po, "Ordered\ntwice", NOW)).toEqual({ status: "done" });
    expect(await stored(po.id)).toMatchObject({ status: "cancelled", notes: "Ring first\nCancelled 24/12/2026: Ordered twice", total_value: 250, job_id: jobId });
    const [newest] = await history(po.id);
    expect(newest.changes).toMatchObject({ status: { from: "sent", to: "cancelled" }, notes: { to: "Ring first\nCancelled 24/12/2026: Ordered twice" } });
    expect(newest.actor_name).toBeTruthy();
    // A second person still looking at the sent order changes nothing.
    expect(await cancelOrder(office, po, "Again please")).toEqual({ status: "changed" });
    expect(await reopenOrder(office, { ...po, status: "cancelled" })).toEqual({ status: "done" });
    expect(await stored(po.id)).toMatchObject({ status: "sent", notes: "Ring first" });
  });

  it("reopens without the cancel line when a note was added under it while it was cancelled", async () => {
    const po = await make("issued");
    expect(await cancelOrder(office, po, "Ordered twice", NOW)).toEqual({ status: "done" });
    expect((await office.from("purchase_orders").update({ notes: "Ring first\nCancelled 24/12/2026: Ordered twice\nSupplier rang" }).eq("id", po.id)).error).toBeNull();
    expect(await reopenOrder(office, { ...po, status: "cancelled" })).toEqual({ status: "done" });
    expect(await stored(po.id)).toMatchObject({ status: "issued", notes: "Ring first\nSupplier rang" });
  });

  it("reopens to issued when the change to cancelled isn't in the history, and not at all for a blocked supplier", async () => {
    const service = adminClient();
    const { data } = await service.from("purchase_orders").insert({ organization_id: world.tenants.alpha.id, po_ref: `PO-UI-${world.runId}`, supplier: SUPPLIER, total_value: 1, status: "cancelled" }).select("id").single();
    const po = { id: data!.id as string, status: "cancelled", supplier: SUPPLIER };
    const setStatus = (supplier_status: string) => withDb((db) => db.query("update public.suppliers set supplier_status = $1 where organization_id = $2 and name = $3", [supplier_status, world.tenants.alpha.id, SUPPLIER]));
    await setStatus("blocked");
    try {
      expect(await reopenOrder(office, po)).toEqual({ status: "refused", message: "This supplier is blocked, so the order can't be reopened." });
    } finally {
      await setStatus("approved");
    }
    expect(await reopenOrder(office, po)).toEqual({ status: "done" });
    expect(await stored(po.id)).toMatchObject({ status: "issued", notes: null });
  });

  it("deletes a draft and nothing else; one with a file, or issued meanwhile, stays", async () => {
    const draft = await make();
    expect(await deleteDraft(office, draft)).toEqual({ status: "done" });
    expect(await stored(draft.id)).toBeNull();
    const issued = await make("issued");
    expect(await deleteDraft(office, { ...issued, status: "draft" })).toEqual({ status: "changed" });
    expect(await stored(issued.id)).toMatchObject({ status: "issued" });
    const filed = await make();
    await withDb((db) => db.query("insert into public.document_attachments (organization_id, purchase_order_id, file_name, storage_path, mime_type, size_bytes) values ($1, $2, 'note.pdf', $3, 'application/pdf', 10)",
      [world.tenants.alpha.id, filed.id, `${world.tenants.alpha.id}/purchase-orders/${filed.id}/${crypto.randomUUID()}.pdf`]));
    expect(await deleteDraft(office, filed)).toEqual({ status: "refused", message: "This draft has files on it. Remove them first, then delete it." });
    expect(await stored(filed.id)).toMatchObject({ status: "draft" });
  });

  it("puts a received order back to what it was: date and person cleared, value and job untouched, both changes in the history", async () => {
    const po = await make("issued", "sent", "received");
    expect((await stored(po.id))!.received_by).toBe(world.tenants.alpha.users.office.id);
    expect(await putBackOrder(office, po, false)).toEqual({ status: "done" });
    expect(await stored(po.id)).toMatchObject({ status: "sent", received_at: null, received_by: null, notes: "Ring first", total_value: 250, job_id: jobId });
    const moves = (await history(po.id)).flatMap((entry) => (entry.changes?.status ? [entry.changes.status] : []));
    expect(moves.slice(0, 2)).toEqual([{ from: "received", to: "sent" }, { from: "sent", to: "received" }]);
    expect(await putBackOrder(office, po, false)).toEqual({ status: "changed" });
  });

  it("a live goods receipt stops a put back and a live supplier bill stops a cancel; a void one does not", async () => {
    const received = await make("issued", "received");
    const billed = await make("issued");
    const tables = await withDb(async (db) => (await db.query("select to_regclass('public.goods_receipts') is not null as receipts, to_regclass('public.supplier_bills') is not null as bills")).rows[0] as { receipts: boolean; bills: boolean });
    if (!tables.receipts || !tables.bills) {
      // A database without the Goods in and supplier bill releases has neither record to stop anything: both go through, and neither fails.
      if (!tables.receipts) expect(await liveReceipt(office, received.id)).toBe("no");
      if (!tables.receipts) expect(await putBackOrder(office, received, false)).toEqual({ status: "done" });
      if (!tables.bills) expect(await cancelOrder(office, billed, "Ordered twice")).toEqual({ status: "done" });
      return;
    }
    const org = world.tenants.alpha.id;
    const user = world.tenants.alpha.users.office.id;
    const receiptId = crypto.randomUUID();
    const billId = crypto.randomUUID();
    await withDb(async (db) => {
      // As the owner, with the guards of the booking and billing functions stood aside for this one transaction: only the rows matter here.
      await db.query("begin");
      try {
        await db.query("set local session_replication_role = replica");
        await db.query(`insert into public.goods_receipts (id, organization_id, purchase_order_id, grn_no, received_on, in_full, over_delivery_accepted, po_status_before, po_status_after, received_by, request_id)
          values ($1, $2, $3, 'GRN-9001', current_date, true, false, 'issued', 'received', $4, gen_random_uuid())`, [receiptId, org, received.id, user]);
        await db.query(`insert into public.supplier_bills (id, organization_id, kind, supplier_name, supplier_ref, bill_date, purchase_order_id, net, vat, total, status, entered_by, request_id)
          values ($1, $2, 'bill', $3, 'INV-U1', current_date, $4, 250, 50, 300, 'entered', $5, gen_random_uuid())`, [billId, org, SUPPLIER, billed.id, user]);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    });
    try {
      expect([await liveReceipt(office, received.id), await liveReceipt(office, billed.id)]).toEqual(["yes", "no"]);
      expect(await putBackOrder(office, received, false)).toMatchObject({ status: "refused", message: expect.stringContaining("booked in with a goods receipt") });
      expect(await stored(received.id)).toMatchObject({ status: "received" });
      expect(await cancelOrder(office, billed, "Ordered twice")).toMatchObject({ status: "refused", message: expect.stringContaining("A supplier bill is entered") });
      expect(await stored(billed.id)).toMatchObject({ status: "issued", notes: "Ring first" });
      await withDb(async (db) => {
        await db.query("begin");
        await db.query("set local session_replication_role = replica");
        await db.query("update public.goods_receipts set voided_at = now(), voided_by = $2, void_reason = 'Wrong order' where id = $1", [receiptId, user]);
        await db.query("update public.supplier_bills set status = 'void', voided_at = now(), voided_by = $2, void_reason = 'Wrong order' where id = $1", [billId, user]);
        await db.query("commit");
      });
      expect(await liveReceipt(office, received.id)).toBe("no");
      expect(await putBackOrder(office, received, false)).toEqual({ status: "done" });
      expect(await cancelOrder(office, billed, "Ordered twice")).toEqual({ status: "done" });
    } finally {
      await withDb(async (db) => {
        await db.query("begin");
        await db.query("set local session_replication_role = replica");
        await db.query("delete from public.goods_receipts where id = $1", [receiptId]);
        await db.query("delete from public.supplier_bills where id = $1", [billId]);
        await db.query("commit");
      });
    }
  });

  it("workshop, viewer and another company change nothing, by a direct request either", async () => {
    const draft = await make();
    const issued = await make("issued");
    const received = await make("issued", "received");
    for (const user of [world.tenants.alpha.users.workshop, world.tenants.alpha.users.viewer, world.tenants.beta.users.office]) {
      const other = await signedInClient(user);
      expect((await other.from("purchase_orders").delete().eq("id", draft.id).select("id")).data ?? []).toEqual([]);
      expect((await other.from("purchase_orders").update({ status: "cancelled" }).eq("id", issued.id).select("id")).data ?? []).toEqual([]);
      expect((await other.from("purchase_orders").update({ status: "issued", received_at: null }).eq("id", received.id).select("id")).data ?? []).toEqual([]);
      expect((await cancelOrder(other, issued, "Ordered twice")).status).toBe("changed");
    }
    expect([(await stored(draft.id))!.status, (await stored(issued.id))!.status, (await stored(received.id))!.status]).toEqual(["draft", "issued", "received"]);
  });
});
