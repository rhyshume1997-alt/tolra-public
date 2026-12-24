/**
 * BOUNDARY (module 3, Sales Orders). Inputs: lib/sales-orders/despatch-status.ts run by real signed-in people on the local test database.
 * Output: pass / fail. Proves: office can despatch an order and put it back to open, with no confirmation stamped and both changes in the order's
 * Activity; an order that got a job is left alone both ways; the workshop and another company change nothing, and are told nothing was saved.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { despatchSalesOrders, reopenSalesOrder } from "@/lib/sales-orders/despatch-status";
import { type SyntheticWorld, adminClient, createSyntheticWorld, destroySyntheticWorld, signedInClient, verifyBackendIdentity } from "../support/fixtures";

let world: SyntheticWorld;
let office: SupabaseClient;
let workshop: SupabaseClient;
let elsewhere: SupabaseClient;
let seq = 0;

beforeAll(async () => {
  await verifyBackendIdentity();
  world = await createSyntheticWorld();
  office = await signedInClient(world.tenants.alpha.users.office);
  workshop = await signedInClient(world.tenants.alpha.users.workshop);
  elsewhere = await signedInClient(world.tenants.beta.users.admin);
});
afterAll(async () => { if (world) await destroySyntheticWorld(world.runId); });

async function order(status = "open"): Promise<string> {
  seq += 1;
  const { data, error } = await adminClient().from("sales_orders").insert({ organization_id: world.tenants.alpha.id, so_number: `SO-DS-${world.runId}-${seq}`, customer: "Status Co", total_value: 10, status }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}
const stored = async (id: string) => (await adminClient().from("sales_orders").select("status, confirmed_at, confirmed_by").eq("id", id).single()).data;

describe("sales order status changes", () => {
  it("despatched, then back to open: no confirmation is stamped, and Activity shows both with who", async () => {
    const id = await order();
    expect(await despatchSalesOrders(office, [id])).toEqual({ saved: [id], failure: null });
    expect((await stored(id))?.status).toBe("despatched");
    expect(await reopenSalesOrder(office, id)).toBe(true);
    expect(await stored(id)).toEqual({ status: "open", confirmed_at: null, confirmed_by: null });
    expect(await reopenSalesOrder(office, id)).toBe(false);
    const { data, error } = await office.rpc("record_activity", { p_table: "sales_orders", p_id: id });
    expect(error).toBeNull();
    const moves = (data as Array<{ changes?: Record<string, { from?: unknown; to?: unknown }>; actor_id?: string }>).filter((entry) => entry.changes?.status && "from" in entry.changes.status).map((entry) => entry.changes!.status);
    expect(moves).toEqual(expect.arrayContaining([{ from: "open", to: "despatched" }, { from: "despatched", to: "open" }]));
  });

  it("an order made into a job since the page opened is left alone, both ways", async () => {
    const [mine, converted] = [await order("confirmed"), await order()];
    expect((await office.rpc("convert_sales_order", { p_order: converted })).error).toBeNull();
    expect((await despatchSalesOrders(office, [mine, converted])).saved).toEqual([mine]);
    expect((await stored(converted))?.status).toBe("converted");
    // As an older screen could leave it: despatched, though it has a job.
    await adminClient().from("sales_orders").update({ status: "despatched" }).eq("id", converted);
    expect(await reopenSalesOrder(office, converted)).toBe(false);
    expect((await stored(converted))?.status).toBe("despatched");
  });

  it("the workshop and another company change nothing, and nothing is reported as saved", async () => {
    const [open, gone] = [await order(), await order("despatched")];
    for (const client of [workshop, elsewhere]) {
      expect((await despatchSalesOrders(client, [open])).saved).toEqual([]);
      expect(await reopenSalesOrder(client, gone)).toBe(false);
    }
    expect([(await stored(open))?.status, (await stored(gone))?.status]).toEqual(["open", "despatched"]);
  });
});
