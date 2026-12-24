/**
 * lib/rfq-edit.ts against the real database and its row rules, as the signed-in office user: a save goes through on the exact version read and is
 * refused on an older one, the stage is left alone once a quote exists, and a viewer or another company changes nothing. Its own made-up companies.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { moveRfq, readRfqToEdit, saveRfqEdit } from "@/lib/rfq-edit";
import { type SyntheticWorld, adminClient, createSyntheticWorld, destroySyntheticWorld, signedInClient, verifyBackendIdentity } from "../support/fixtures";

let world: SyntheticWorld;
const as: Record<string, SupabaseClient> = {};

beforeAll(async () => {
  await verifyBackendIdentity();
  world = await createSyntheticWorld();
  for (const role of ["office", "viewer"] as const) as[role] = await signedInClient(world.tenants.alpha.users[role]);
  as.beta = await signedInClient(world.tenants.beta.users.admin);
});
afterAll(async () => { if (world) await destroySyntheticWorld(world.runId); });

async function newRfq() {
  const { data, error } = await adminClient().from("rfqs").insert({ organization_id: world.tenants.alpha.id, customer: "Edit Co", description: "Shafts", material: "EN24T bar", status: "new" }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}
const stored = async (id: string) => (await adminClient().from("rfqs").select("customer, status, quantity, material, notes, updated_by").eq("id", id).single()).data;

describe("editing an RFQ", () => {
  it("office saves on the version they read; a second save on the old version is refused", async () => {
    const id = await newRfq();
    const mine = (await readRfqToEdit(as.office, id))!;
    const theirs = (await readRfqToEdit(as.office, id))!;
    expect(await saveRfqEdit(as.office, mine, { ...mine.form, quantity: "12", notes: "Certs" })).toEqual({ kind: "saved" });
    expect(await saveRfqEdit(as.office, theirs, { ...theirs.form, notes: "Old" })).toEqual({ kind: "clash" });
    expect(await stored(id)).toEqual({ customer: "Edit Co", status: "new", quantity: 12, material: "EN24T bar", notes: "Certs", updated_by: world.tenants.alpha.users.office.id });
  });

  it("a save whose answer was lost: pressing Save again is a save, not someone else's change", async () => {
    const id = await newRfq();
    const rfq = (await readRfqToEdit(as.office, id))!;
    const typed = { ...rfq.form, quantity: "12", value: "1250.5", notes: "Certs" };
    for (let press = 0; press < 2; press += 1) expect(await saveRfqEdit(as.office, rfq, typed)).toEqual({ kind: "saved" });
  });

  it("moves until a quote exists, then no more", async () => {
    const id = await newRfq();
    expect(await moveRfq(as.office, id, "clarification")).toEqual({ kind: "saved" });
    expect(await moveRfq(as.office, id, "ready")).toEqual({ kind: "saved" });
    const ref = `QUO-ED-${world.runId}`;
    expect((await adminClient().from("quotes").insert({ organization_id: world.tenants.alpha.id, quote_ref: ref, customer: "Edit Co", status: "draft", total_value: 0, rfq_id: id })).error).toBeNull();
    expect(await moveRfq(as.office, id, "new")).toMatchObject({ kind: "quoted", quote: { ref } });
    expect((await stored(id))!.status).toBe("ready");
  });

  it("a viewer and another company change nothing", async () => {
    const id = await newRfq();
    const rfq = (await readRfqToEdit(as.office, id))!;
    for (const who of ["viewer", "beta"]) {
      const outcome = await saveRfqEdit(as[who], rfq, { ...rfq.form, notes: "x" }).catch(() => ({ kind: "clash" }));
      expect(outcome, who).toEqual({ kind: "clash" });
    }
    expect((await stored(id))!.notes).toBeNull();
  });
});
