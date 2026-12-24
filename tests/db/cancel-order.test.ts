/**
 * BOUNDARY (module 2, Jobs): cancelling and putting back against the real database, as signed-in people. Made-up companies only, removed afterwards.
 * Covers what the unit test can't: the roles and hidden sections, the triggers, bookings with and without machine time, that nothing of the
 * money or despatch records moves, and that the "not cancelled" filter works beside another `or` filter and keeps jobs with no status.
 * Must not change: it writes only its own synthetic companies (createSyntheticWorld) and removes them at the end.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const current = vi.hoisted(() => ({ client: null as unknown }));
// The booking calls use the app's own client: here, the person signed in for the test.
vi.mock("@/lib/supabase", async (original) => ({ ...(await original<Record<string, unknown>>()), get supabase() { return current.client; } }));

import type { auditEvent } from "@/lib/audit";
import { OPEN_JOBS_FILTER, RUNNING_JOBS_FILTER, openJobsDueFilter } from "@/lib/job-flow";
import { NOT_CANCELLED_JOBS_FILTER, isCancelledJob } from "@/lib/job-status";
import { ORDER_HIDDEN, PUT_BACK_FIRST, REASON_NOT_SAVED, cancelOrder, clearCancelMark, finishedRefusal, loadCancelCheck, putBackOrder, workingRefusal } from "@/lib/jobs/cancel-order";
import { MY_JOB_COLUMNS } from "@/lib/my-jobs";
import { ORDER_IS_CLOSED, assertOrderNotClosed, despatchOpenOrders } from "@/lib/sales-orders/act-on-open-orders";
import { toSalesOrder } from "@/lib/sales-orders/sales-order-row";

import { type SyntheticWorld, adminClient, createSyntheticWorld, destroySyntheticWorld, leftoverRows, signedInClient, verifyBackendIdentity, withDb } from "../support/fixtures";

const REASON = "Customer rang, they no longer need the parts";
let world: SyntheticWorld;
const as: Record<string, SupabaseClient> = {};
let service: SupabaseClient;
let org: string;
let machine: string;
let n = 0;

/** What app/api/audit/route.ts does, with the signed-in person's own client. */
const auditAs = (client: SupabaseClient): typeof auditEvent => async (event) =>
  !(await client.rpc("write_audit", { p_action: event.action, p_entity_table: event.entityTable, p_entity_id: event.entityId ?? null, p_old: null, p_new: null, p_metadata: event.metadata ?? null, p_ip: null, p_user_agent: null })).error;
const deps = (role: string) => { current.client = as[role]; return { client: as[role], orgId: org, audit: auditAs(as[role]) }; };

beforeAll(async () => {
  await verifyBackendIdentity();
  world = await createSyntheticWorld();
  org = world.tenants.alpha.id;
  service = adminClient();
  for (const role of ["admin", "office", "workshop", "viewer"] as const) as[role] = await signedInClient(world.tenants.alpha.users[role]);
  machine = (await service.from("machines").insert({ organization_id: org, name: `Cancel mill ${world.runId}` }).select("id").single()).data!.id;
});
afterAll(async () => {
  if (!world) return;
  await destroySyntheticWorld(world.runId);
  expect(await leftoverRows(world.runId)).toEqual({});
});
// The archive mark also writes its own history line through the app's address, which this test has none of.
beforeEach(() => { vi.spyOn(console, "error").mockImplementation((...args) => { if (!String(args[0]).startsWith("Audit request failed")) console.warn(...args); }); });
afterEach(() => { vi.restoreAllMocks(); });

/** An order the office made into a job, due in the past. */
async function orderAndJob() {
  n += 1;
  const made = await service.from("sales_orders").insert({
    organization_id: org, so_number: `SO-C${n}-${world.runId}`, customer_po: `45${n}`, customer: "Example Ltd", total_value: 500, status: "open", order_date: "2026-10-01", delivery_date: "2026-11-01",
  }).select("id").single();
  if (made.error) throw new Error(made.error.message);
  const converted = await as.office.rpc("convert_sales_order", { p_order: made.data.id });
  if (converted.error) throw new Error(converted.error.message);
  const { job_id: job, job_no: jobNo } = converted.data as { job_id: string; job_no: string };
  return { order: made.data.id as string, job, jobNo };
}
const state = async (ids: { order: string; job: string }) => ({
  order: (await service.from("sales_orders").select("status, converted_to_job_id").eq("id", ids.order).single()).data,
  job: (await service.from("jobs").select("status, stage, finished_at").eq("id", ids.job).single()).data,
  archived: (await as.office.from("record_archive_state").select("state").eq("record_table", "jobs").eq("record_id", ids.job)).data,
});
const countOf = async (table: string) => (await service.from(table).select("id", { count: "exact" }).eq("organization_id", org)).count;

describe("cancel and put back", () => {
  it("closes the order, cancels and archives the job, clears an unstarted booking, and makes nothing", async () => {
    const ids = await orderAndJob();
    const before = [await countOf("invoices"), await countOf("delivery_notes"), await countOf("email_history")];
    const booked = await as.office.rpc("save_machine_booking", {
      p_id: null, p_machine: machine, p_job: ids.job, p_job_no: ids.jobNo, p_description: "Bracket", p_start: "2027-12-13T08:00:00Z", p_hours: 4, p_hours_done: 0, p_status: "booked", p_notes: null,
      p_day_plan: null, p_clear_day_plan: false, p_clash_override: false, p_override_reason: null,
    });
    expect(booked.error).toBeNull();

    const done = await cancelOrder(deps("office"), { jobId: ids.job }, REASON);
    expect(done).toMatchObject({ ok: true });
    expect((done as { warning?: string }).warning).toBeUndefined();
    const after = await state(ids);
    expect(after).toMatchObject({ order: { status: "closed", converted_to_job_id: ids.job }, job: { status: "cancelled", finished_at: null }, archived: [{ state: "archived" }] });
    expect((await service.from("machine_bookings").select("id").eq("job_id", ids.job)).data).toEqual([]);

    // The reason is there to read: the order's history for the office, the job's for the workshop.
    const officeSees = await as.office.rpc("record_activity", { p_table: "sales_orders", p_id: ids.order, p_limit: 50 });
    const workshopSees = await as.workshop.rpc("record_activity", { p_table: "jobs", p_id: ids.job, p_limit: 50 });
    expect(JSON.stringify(officeSees.data)).toContain(REASON);
    expect(JSON.stringify(workshopSees.data)).toContain(REASON);

    expect(await putBackOrder(deps("office"), { orderId: ids.order })).toMatchObject({ ok: true });
    expect(await state(ids)).toMatchObject({ order: { status: "converted", converted_to_job_id: ids.job }, job: { status: "on_track", finished_at: null }, archived: [] });
    expect([await countOf("invoices"), await countOf("delivery_notes"), await countOf("email_history")]).toEqual(before);
  });

  it("changes nothing when the reason can't be saved", async () => {
    const ids = await orderAndJob();
    const before = await state(ids);
    expect(await cancelOrder({ ...deps("office"), audit: async () => false }, { orderId: ids.order }, REASON)).toEqual({ ok: false, message: REASON_NOT_SAVED });
    expect(await state(ids)).toEqual(before);
  });

  it("refuses a job someone is on, keeps a booking with machine time, and refuses a finished job", async () => {
    const ids = await orderAndJob();
    const run = await as.workshop.rpc("start_machine_run", { p_job: ids.job, p_machines: [machine], p_client_op_id: null, p_started_at: null, p_override: false, p_reason: null });
    expect(run.error).toBeNull();
    expect(await cancelOrder(deps("office"), { jobId: ids.job }, REASON)).toEqual({ ok: false, message: workingRefusal(ids.jobNo) });
    expect((await as.workshop.rpc("pause_machine_run", { p_job: ids.job, p_machines: null, p_client_op_id: null, p_ended_at: null })).error).toBeNull();

    // A booking that run is recorded against (put there directly: the test is about what cancelling does with it).
    const booking = (await service.from("machine_bookings").insert({ organization_id: org, machine_id: machine, job_id: ids.job, job_no: ids.jobNo, start_at: "2027-11-15T08:00:00Z", estimated_hours: 6, hours_done: 2 }).select("id").single()).data!.id;
    await withDb(async (db) => {
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      await db.query("update public.machine_runs set booking_id = $1 where job_id = $2", [booking, ids.job]);
      await db.query("commit");
    });
    expect(await cancelOrder(deps("office"), { jobId: ids.job }, REASON)).toMatchObject({ ok: true, warning: undefined });
    const { data: kept } = await service.from("machine_bookings").select("status, estimated_hours, hours_done").eq("id", booking).single();
    expect({ ...kept, estimated_hours: Number(kept!.estimated_hours), hours_done: Number(kept!.hours_done) }).toEqual({ status: "complete", estimated_hours: 6, hours_done: 2 });

    // A Finish sent late still goes in, and then it is real work again.
    expect((await as.workshop.rpc("finish_job", { p_job: ids.job, p_client_op_id: null, p_finished_at: null })).error).toBeNull();
    const { data: row } = await service.from("jobs").select("status, finished_at").eq("id", ids.job).single();
    expect(row!.status).toBe("cancelled");
    expect(isCancelledJob(row!)).toBe(false);
    expect(await loadCancelCheck(as.office, { jobId: ids.job })).toEqual({ status: "refused", message: finishedRefusal(ids.jobNo) });
    // Put back takes the mark off and leaves the finish alone.
    expect(await putBackOrder(deps("office"), { jobId: ids.job })).toMatchObject({ ok: true });
    expect((await service.from("jobs").select("status, finished_at").eq("id", ids.job).single()).data).toEqual({ status: "on_track", finished_at: row!.finished_at });
  });

  it("the order says so when Sales Orders is hidden, and workshop and viewer can't close one", async () => {
    const ids = await orderAndJob();
    for (const role of ["workshop", "viewer"]) {
      expect(await cancelOrder(deps(role), { jobId: ids.job }, REASON), role).toMatchObject({ ok: false });
      expect((await state(ids)).order, role).toMatchObject({ status: "converted" });
      expect((await state(ids)).job, role).toMatchObject({ status: "on_track" });
    }
    const allowed = await as.office.rpc("section_allowed", { p_section: "sales-orders" });
    expect(allowed).toMatchObject({ error: null, data: true });
    const hidden = new Proxy(as.office, { get: (target, key) => (key === "rpc" ? (name: string, args: Record<string, unknown>) => (name === "section_allowed" && args.p_section === "sales-orders" ? Promise.resolve({ data: false, error: null }) : target.rpc(name, args)) : Reflect.get(target, key, target)) });
    expect(await loadCancelCheck(hidden, { jobId: ids.job })).toEqual({ status: "refused", message: ORDER_HIDDEN });
  });
});

describe("when the cancel and someone else's work cross", () => {
  it("an order cancelled in another tab is neither converted nor despatched", async () => {
    const rowOf = async (no: string, status: string) => {
      const { data, error } = await service.from("sales_orders").insert({ organization_id: org, so_number: `SO-S${no}-${world.runId}`, customer: "Example Ltd", total_value: 100, status, order_date: "2026-10-01" }).select("*").single();
      expect(error).toBeNull();
      return data!;
    };
    const [closed, open] = [await rowOf("1", "open"), await rowOf("2", "open")];
    // Both as the second tab read them; then the first is cancelled.
    const stale = [toSalesOrder(closed), toSalesOrder(open)];
    expect(await cancelOrder(deps("office"), { orderId: closed.id }, REASON)).toMatchObject({ ok: true });
    await expect(assertOrderNotClosed(as.office, closed.id)).rejects.toThrow(ORDER_IS_CLOSED);
    await expect(assertOrderNotClosed(as.office, open.id)).resolves.toBeUndefined();
    const { moved, left } = await despatchOpenOrders(as.office, stale, false);
    expect([moved.map((order) => order.id), left.map((order) => order.id)]).toEqual([[open.id], [closed.id]]);
    const { data: after } = await service.from("sales_orders").select("id, status").in("id", [closed.id, open.id]);
    expect(Object.fromEntries(after!.map((row) => [row.id, row.status]))).toEqual({ [closed.id]: "closed", [open.id]: "despatched" });
  });

  it("the workshop can't half undo a cancel by reopening; the office can undo all of it", async () => {
    const ids = await orderAndJob();
    expect(await cancelOrder(deps("office"), { jobId: ids.job }, REASON)).toMatchObject({ ok: true });
    expect((await as.workshop.rpc("finish_job", { p_job: ids.job, p_client_op_id: null, p_finished_at: null })).error).toBeNull();
    const before = await state(ids);
    expect(before).toMatchObject({ order: { status: "closed" }, job: { status: "cancelled" }, archived: [{ state: "archived" }] });
    await expect(clearCancelMark(as.workshop, org, ids.job)).rejects.toThrow(PUT_BACK_FIRST);
    expect(await state(ids)).toEqual(before);
    await clearCancelMark(as.office, org, ids.job);
    expect(await state(ids)).toMatchObject({ order: { status: "converted" }, job: { status: "on_track" }, archived: [] });
  });

  it("the workshop can't half undo it on a job with no order either", async () => {
    const { data: job } = await service.from("jobs").insert({ organization_id: org, job_no: `J-NOSO-${world.runId}`, customer: "Example Ltd", stage: "inspection", status: "cancelled", started_at: "2026-10-01T08:00:00Z", finished_at: "2026-10-02T08:00:00Z" }).select("id").single();
    expect((await as.office.rpc("set_archive_state", { p_table: "jobs", p_id: job!.id, p_state: "archived" })).error).toBeNull();
    await expect(clearCancelMark(as.workshop, org, job!.id)).rejects.toThrow(PUT_BACK_FIRST);
    expect((await service.from("jobs").select("status").eq("id", job!.id).single()).data).toEqual({ status: "cancelled" });
  });

  it("the dashboard read finds a cancelled job only for the person with a run open on it", async () => {
    const ids = await orderAndJob();
    const me = world.tenants.alpha.users.workshop.id;
    expect(await cancelOrder(deps("office"), { jobId: ids.job }, REASON)).toMatchObject({ ok: true });
    const mine = async (user: string) => {
      const { data, error } = await as.workshop.from("machine_runs").select(`jobs!inner(${MY_JOB_COLUMNS})`).eq("operator_id", user).is("ended_at", null).eq("jobs.status", "cancelled").is("jobs.finished_at", null).limit(20);
      expect(error).toBeNull();
      return (data as unknown as Array<{ jobs: { id: string } }>).map((row) => row.jobs.id);
    };
    expect(await mine(me)).toEqual([]);
    expect((await as.workshop.rpc("start_machine_run", { p_job: ids.job, p_machines: [machine], p_client_op_id: null, p_started_at: null, p_override: false, p_reason: null })).error).toBeNull();
    expect(await mine(me)).toEqual([ids.job]);
    expect(await mine(world.tenants.alpha.users.office.id)).toEqual([]);
    expect((await as.workshop.rpc("pause_machine_run", { p_job: ids.job, p_machines: null, p_client_op_id: null, p_ended_at: null })).error).toBeNull();
    expect(await mine(me)).toEqual([]);
  });

  it("names an invoice that has only the quote's number, for an order with no job", async () => {
    const ref = `QUO-7${Date.now() % 100000} v2`;
    const { data: order, error } = await service.from("sales_orders").insert({ organization_id: org, so_number: `SO-Q-${world.runId}`, customer: "Example Ltd", quote_ref: ref, total_value: 100, status: "open", order_date: "2026-10-01" }).select("id").single();
    expect(error).toBeNull();
    expect((await service.from("invoices").insert({ organization_id: org, customer: "Example Ltd", quote_ref: ref, status: "draft" })).error).toBeNull();
    expect(await loadCancelCheck(as.office, { orderId: order!.id })).toMatchObject({ status: "ready", job: null, leftAlone: ["Draft invoice: still there. Void, credit or delete it if it is not owed."] });
  });
});

describe("the not cancelled filter", () => {
  it("is applied beside another or filter, and keeps jobs with no status and jobs finished after a cancel", async () => {
    const tag = `Filter ${world.runId}`;
    const row = (no: string, over: Record<string, unknown>) => ({ organization_id: org, job_no: `${no}-${world.runId}`, customer: tag, stage: "machining", status: "on_track", started_at: null, finished_at: null, date_required: "2026-11-01", ...over });
    const { error } = await service.from("jobs").insert([
      row("LIVE", {}), row("NONE", { status: null }), row("GONE", { status: "cancelled" }),
      row("DONE", { status: "cancelled", stage: "inspection", started_at: "2026-10-01T08:00:00Z", finished_at: "2026-10-02T08:00:00Z" }),
      row("RUN", { started_at: "2026-10-01T08:00:00Z" }), row("RUNGONE", { status: "cancelled", started_at: "2026-10-01T08:00:00Z" }),
    ]);
    expect(error).toBeNull();
    const { data: stored } = await service.from("jobs").select("job_no, status").eq("customer", tag);
    expect(stored!.find((job) => job.job_no.startsWith("NONE"))!.status, "a job can be stored with no status").toBeNull();
    const names = async (...filters: string[]) => {
      let query = as.office.from("jobs").select("job_no").eq("customer", tag);
      for (const filter of filters) query = query.or(filter);
      const { data, error: failed } = await query;
      expect(failed).toBeNull();
      return data!.map((job) => job.job_no.split("-")[0]).sort();
    };
    expect(await names(NOT_CANCELLED_JOBS_FILTER)).toEqual(["DONE", "LIVE", "NONE", "RUN"]);
    expect(await names(OPEN_JOBS_FILTER)).toHaveLength(6);
    expect(await names(OPEN_JOBS_FILTER, NOT_CANCELLED_JOBS_FILTER)).toEqual(["DONE", "LIVE", "NONE", "RUN"]);
    expect(await names(RUNNING_JOBS_FILTER)).toContain("RUNGONE");
    expect(await names(RUNNING_JOBS_FILTER, NOT_CANCELLED_JOBS_FILTER)).toEqual(["RUN"]);
    expect(await names(openJobsDueFilter("2026-10-30", "2026-11-05"), NOT_CANCELLED_JOBS_FILTER)).not.toContain("GONE");
    const open = await as.office.from("jobs").select("job_no", { count: "exact" }).eq("customer", tag).is("finished_at", null).or(NOT_CANCELLED_JOBS_FILTER).or("date_required.lt.2026-12-01,due_date.lt.2026-12-01");
    expect(open.count).toBe(3);
  });
});
