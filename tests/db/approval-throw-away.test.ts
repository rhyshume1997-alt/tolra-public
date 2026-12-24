/**
 * Throwing drafts away (lib/approval-queue.ts throwAwayDrafts) against the real database and its row rules: office deletes only drafts still
 * waiting, a chase step whose draft was thrown away is not drafted again, and nobody else can. Its own made-up companies; nothing is sent.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { throwAwayDrafts } from "@/lib/approval-queue";
import { type SyntheticWorld, adminClient, createSyntheticWorld, destroySyntheticWorld, signedInClient, verifyBackendIdentity } from "../support/fixtures";

let world: SyntheticWorld;
const as: Record<string, SupabaseClient> = {};

beforeAll(async () => {
  await verifyBackendIdentity();
  world = await createSyntheticWorld();
  for (const role of ["office", "workshop", "viewer"] as const) as[role] = await signedInClient(world.tenants.alpha.users[role]);
  as.beta = await signedInClient(world.tenants.beta.users.admin);
});
afterAll(async () => { if (world) await destroySyntheticWorld(world.runId); });

const seen = (row: Record<string, unknown>) => ({ id: String(row.id), to: String(row.to_email), subject: String(row.subject), body: String(row.body) });
async function email(status: string) {
  const { data, error } = await adminClient().from("email_history").insert({ organization_id: world.tenants.alpha.id, to_email: "buyer@example.test", subject: `${status} ${world.runId}`, body: "Hello", status }).select("id, to_email, subject, body").single();
  if (error) throw new Error(error.message);
  return seen(data);
}
const left = async (ids: string[]) => ((await adminClient().from("email_history").select("id").in("id", ids)).data ?? []).map((row) => row.id).sort();

describe("throwing drafts away", () => {
  it("only the ones still waiting go", async () => {
    const [draft, sending, sent] = [await email("drafted"), await email("sending"), await email("sent_manually")];
    const { gone, error } = await throwAwayDrafts(as.office, [draft, sending, sent]);
    expect([gone.map((row) => row.id), error]).toEqual([[draft.id], null]);
    expect(await left([draft.id, sending.id, sent.id])).toEqual([sending.id, sent.id].sort());
  });

  it("one corrected since it was read stays, with its new words", async () => {
    const [draft, other] = [await email("drafted"), await email("drafted")];
    expect((await as.office.from("email_history").update({ to_email: "right@example.test", body: "Better" }).eq("id", draft.id)).error).toBeNull();
    const { gone, error } = await throwAwayDrafts(as.office, [draft, other]);
    expect([gone.map((row) => row.id), error]).toEqual([[other.id], null]);
    expect(await left([draft.id, other.id])).toEqual([draft.id]);
  });

  it("workshop, a viewer and another company delete nothing", async () => {
    const draft = await email("drafted");
    for (const who of ["workshop", "viewer", "beta"]) expect((await throwAwayDrafts(as[who], [draft])).gone, who).toEqual([]);
    expect(await left([draft.id])).toEqual([draft.id]);
  });

  it("a chase step whose draft was thrown away is never drafted again", async () => {
    const service = adminClient();
    const org = world.tenants.alpha.id;
    const { data: invoice, error } = await service.from("invoices").insert({ organization_id: org, invoice_ref: `INV-TA-${world.runId}`, customer: "Late Co", status: "sent", subtotal: 100, vat: 20, total: 120, amount_paid: 0, vat_enabled: true, due_date: "2026-01-01" }).select("id").single();
    expect(error).toBeNull();
    const { data: step } = await service.from("chase_steps").insert({ organization_id: org, offset_days: 7, tone: "friendly" }).select("id").single();
    const chase = () => service.rpc("chase_create_draft", { p_org: org, p_invoice: invoice!.id, p_step: step!.id, p_to: "late@example.test", p_to_name: "Late Co", p_subject: "Overdue", p_body: "Please pay", p_user: null });
    expect((await chase()).error).toBeNull();
    const { data: sends } = await service.from("chase_sends").select("draft_history_id").eq("invoice_id", invoice!.id);
    expect(sends).toHaveLength(1);
    const { data: chased } = await service.from("email_history").select("id, to_email, subject, body").eq("id", sends![0].draft_history_id).single();
    expect((await throwAwayDrafts(as.office, [seen(chased!)])).gone).toHaveLength(1);
    expect(JSON.stringify((await chase()).data)).toContain("step_done");
    expect((await service.from("chase_sends").select("draft_history_id").eq("invoice_id", invoice!.id)).data).toEqual([{ draft_history_id: null }]);
  });
});
