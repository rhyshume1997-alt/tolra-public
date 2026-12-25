/**
 * BOUNDARY: lists of ids too long for one address (lib/read-by-ids.ts) and lists longer than the 1,000 rows one answer holds.
 * Inputs: a made-up database that behaves like the hosted one in the two ways that matter here: it answers at most 1,000 rows, and it
 * keeps count of how many ids each request names. Output: pass/fail. Must not change: every reader below is given 450 linked records and
 * has to name at most 100 ids in a request, miss no row, and fail as a whole when one group fails. No network, no Supabase.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Request = { table: string; ids: string[]; write: boolean; rows: number };

const api = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  requests: [] as Array<{ table: string; ids: string[]; write: boolean; rows: number }>,
  /** Refuses the request of this table that names this id. */
  refuse: null as null | { table: string; id: string },
  open: 0,
  mostOpen: 0,
  from: undefined as unknown,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase", () => ({ supabase: { from: (table: string) => (api.from as (t: string) => unknown)(table), rpc: async () => ({ data: null, error: null }) } }));

const CAP = 1_000;
api.from = (table: string) => {
  const tests: Array<(row: Row) => boolean> = [];
  const sorts: string[] = [];
  let ids: string[] = [];
  let patch: Row | null = null;
  let span: [number, number] = [0, Number.MAX_SAFE_INTEGER];
  const where = (test: (row: Row) => boolean) => { tests.push(test); return query; };
  const query: Record<string, unknown> = {
    select: () => query,
    update: (values: Row) => { patch = values; return query; },
    eq: (column: string, value: unknown) => where((row) => row[column] === undefined || row[column] === value),
    neq: (column: string, value: unknown) => where((row) => row[column] !== value),
    in: (column: string, values: string[]) => {
      if (column !== "status" && column !== "key" && column !== "result") ids = [...values];
      return where((row) => row[column] === undefined || values.includes(String(row[column])));
    },
    ilike: (column: string, pattern: string) => where((row) => String(row[column]).toLowerCase().includes(pattern.replace(/^%|%$/g, "").toLowerCase())),
    not: () => query, or: () => query, is: () => query, gte: () => query, lt: () => query,
    order: (column: string) => { sorts.push(column); return query; },
    range: (from: number, to: number) => { span = [from, to]; return query; },
    limit: (count: number) => { span = [0, count - 1]; return query; },
    maybeSingle: () => Promise.resolve({ data: null, error: null }),
    then: (ok: (value: unknown) => unknown, bad: (error: unknown) => unknown) => (async () => {
      api.open += 1;
      api.mostOpen = Math.max(api.mostOpen, api.open);
      await new Promise((done) => setTimeout(done, 0));
      api.open -= 1;
      const refused = api.refuse?.table === table && ids.includes(api.refuse.id);
      const found = (api.tables[table] ?? []).filter((row) => tests.every((test) => test(row)))
        .sort((a, b) => sorts.map((column) => String(a[column]).localeCompare(String(b[column]))).find((order) => order !== 0) ?? 0);
      const data = refused ? null : found.slice(span[0], Math.min(span[1] + 1, span[0] + CAP));
      if (patch && data) for (const row of data) Object.assign(row, patch);
      api.requests.push({ table, ids, write: patch !== null, rows: data?.length ?? 0 });
      return { data, error: refused ? { code: "08006", message: "Unavailable" } : null };
    })().then(ok, bad),
  };
  return query;
};

import { purchaseOrderEmailRequest } from "@/components/purchase-orders/purchase-order-email-queue";
import { askApprovals } from "@/lib/approval-load";
import type { CompanyProfile } from "@/lib/company";
import type { Complaint } from "@/lib/complaints/complaints";
import { addMissingLinks } from "@/lib/complaints/store";
import { NAME_CHECK_FAILED, customerNameProblem } from "@/lib/customers/join";
import { updateDeliveryNotes } from "@/lib/delivery-note-update";
import { runChase } from "@/lib/email/chase/run";
import { purchaseOrdersWithReceipts } from "@/lib/goods-in/store";
import { loadTriageContext } from "@/lib/integrations/microsoft/inbox";
import { loadCustomerChoices } from "@/lib/integrations/microsoft/inbox-business";
import { loadNcrRegister } from "@/lib/jobs/load-ncr-register";
import { loadPlannedVsActualBatch } from "@/lib/jobs/load-planned-vs-actual";
import { updatePurchaseOrders } from "@/lib/purchase-order-update";
import { toPurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";
import { readByIds } from "@/lib/read-by-ids";
import { supabase } from "@/lib/supabase";
import { fetchSuppliersFromSupabase } from "@/lib/supabase-business";

const MANY = 450;
const pad = (n: number) => String(n).padStart(4, "0");
const idsOf = (kind: string, count = MANY) => Array.from({ length: count }, (_, i) => `${kind}-${pad(i)}`);
const client = supabase as never;
const reads = (table: string) => api.requests.filter((request: Request) => request.table === table && !request.write && request.ids.length);

/** No request names more than 100 ids, and between them they name every id. (A paged read names a group again to see that it has ended.) */
function askedInGroups(table: string, ids: readonly string[]) {
  const asked = reads(table);
  expect(Math.max(...asked.map((request) => request.ids.length)), table).toBeLessThanOrEqual(100);
  expect([...new Set(asked.flatMap((request) => request.ids))].sort(), table).toEqual([...ids].sort());
}

beforeEach(() => {
  api.tables = {}; api.requests = []; api.refuse = null; api.open = 0; api.mostOpen = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({}) })));
});
afterEach(async () => {
  // A read that failed leaves the ones beside it on their way: they must not be counted in the next test.
  while (api.open) await new Promise((done) => setTimeout(done, 0));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("readByIds", () => {
  const ids = idsOf("job");
  const read = (group: string[]) => (api.from as (t: string) => never as never as (t: string) => { select: () => { in: (c: string, v: string[]) => PromiseLike<{ data: Row[] | null; error: unknown }> } })("jobs").select().in("id", group);

  it("asks for 100 at a time, four groups at once at most, and answers with every row in the order of the ids", async () => {
    api.tables.jobs = ids.map((id) => ({ id }));
    const { data, error } = await readByIds([...ids, ids[0]], read);
    expect(error).toBeNull();
    expect(data!.map((row) => row.id)).toEqual(ids); // the repeated one is there once
    askedInGroups("jobs", ids);
    expect(api.requests).toHaveLength(5);
    expect(api.mostOpen).toBe(4);
  });

  it("one group that fails is the answer's failure, and nothing more is asked", async () => {
    api.tables.jobs = ids.map((id) => ({ id }));
    api.refuse = { table: "jobs", id: ids[150] };
    expect(await readByIds(ids, read)).toEqual({ data: null, error: { code: "08006", message: "Unavailable" } });
    expect(api.requests).toHaveLength(4); // the fifth group was never sent
  });

  it("asks nothing for no ids", async () => {
    expect(await readByIds([], read)).toEqual({ data: [], error: null });
    expect(api.requests).toEqual([]);
  });
});

describe("the readers that name linked records", () => {
  it("Needs Approval: every payment reminder of a long queue is known as one, and every refused record", async () => {
    const drafts = idsOf("draft");
    api.tables.email_history = drafts.map((id, n) => ({ id, related_to_id: `inv-${pad(n)}`, subject: id }));
    api.tables.chase_sends = drafts.map((id) => ({ draft_history_id: id }));
    const list = await askApprovals(client).list;
    expect(list.rows).toHaveLength(MANY);
    expect([...list.chase].sort()).toEqual(drafts);
    expect([...list.refused].sort()).toEqual(idsOf("inv"));
    askedInGroups("chase_sends", drafts);
    api.requests = api.requests.filter((request) => !request.ids.some((id) => id.startsWith("draft-") && request.table === "email_history")); // the last sent's delivery marks
    askedInGroups("email_history", idsOf("inv"));
    // A lookup that fails has always found nothing: never only some of them.
    api.refuse = { table: "chase_sends", id: drafts[444] };
    expect((await askApprovals(client).list).chase.size).toBe(0);
  });

  const chase = async () => {
    const bodies = new Map<string, string>();
    const result = await runChase(client, { organizationId: "org-a", today: "2026-12-10", recipients: ["accounts@acme.example"] }, {
      createDraft: async (_admin, draft) => { bodies.set(draft.invoiceId, draft.body); return { created: true } as never; },
    });
    expect(result.drafted).toBe(MANY);
    return bodies;
  };
  it("payment reminders: every invoice's job and supplier orders are found; a group that fails leaves the wording out of all", async () => {
    const jobs = idsOf("job");
    api.tables = {
      chase_steps: [{ id: "step-1", offset_days: 7, tone: "firm" }],
      invoices: jobs.map((job, n) => ({ id: `inv-${pad(n)}`, invoice_ref: `INV-${pad(n)}`, customer: "Acme Ltd", job_id: job, total: 120, amount_paid: 0, credited_amount: 0, refunded_amount: 0, status: "sent", due_date: "2026-12-01" })),
      customers: [{ id: "c1", name: "Acme Ltd", email: "pay@acme.example", contact_name: null }],
      jobs: jobs.map((id, n) => ({ id, job_no: `J-${pad(n)}`, stage: "machining", status: "in_progress", finished_at: null, quote_id: `quote-${pad(n)}` })),
      purchase_orders: jobs.map((job, n) => ({ id: `po-${pad(n)}`, job_id: job, quote_id: `quote-${pad(n)}`, status: "sent", received_at: null, expected_delivery: "2026-12-20" })),
    };
    const bodies = await chase();
    expect([...bodies.values()].filter((body, n) => !body.includes(`J-${pad(n)}`))).toEqual([]);
    expect([...bodies.values()].filter((body) => !body.includes("20/12/2026"))).toEqual([]);
    askedInGroups("jobs", jobs);
    askedInGroups("purchase_orders", [...jobs, ...idsOf("quote")]);
    api.refuse = { table: "jobs", id: jobs[444] };
    expect([...(await chase()).values()].filter((body) => body.includes("J-0"))).toEqual([]);
  });

  it("complaints: every older linked record gets its name; a group that fails adds none of that list", async () => {
    const jobs = idsOf("job");
    api.tables.jobs = jobs.map((id) => ({ id, job_no: id, customer: "Acme Ltd" }));
    const complaints = jobs.map((id) => ({ job_id: id }) as unknown as Complaint);
    const none = { customers: [], jobs: [], invoices: [], deliveryNotes: [] };
    expect((await addMissingLinks(client, none, complaints))!.jobs!.map((job) => job.id)).toEqual(jobs);
    askedInGroups("jobs", jobs);
    api.refuse = { table: "jobs", id: jobs[444] };
    expect(await addMissingLinks(client, none, complaints)).toBeNull();
  });

  it("marking many orders received: every order that has a receipt is found; a group that fails is an error, never 'no receipts'", async () => {
    const orders = idsOf("po");
    api.tables.goods_receipts = orders.map((id) => ({ purchase_order_id: id }));
    expect(await purchaseOrdersWithReceipts(client, orders)).toEqual({ status: "ready", value: orders });
    askedInGroups("goods_receipts", orders);
    api.refuse = { table: "goods_receipts", id: orders[444] };
    expect((await purchaseOrdersWithReceipts(client, orders)).status).toBe("error");
  });

  it("e-mailing ticked orders: the cancelled ones ticked with them don't make the check fail; a group that fails stops it", async () => {
    const orders = idsOf("po");
    api.tables.purchase_orders = orders.map((id, n) => ({ id, po_ref: id, supplier: "Alpha Steel Ltd", status: n < 5 ? "issued" : "cancelled", items: [], total_value: 1 }));
    const ticked = api.tables.purchase_orders.map((row) => toPurchaseOrderRow(row));
    const open = () => purchaseOrderEmailRequest({ ticked, profile: {} as CompanyProfile, buildPdf: vi.fn(), onSent: vi.fn(), onTrouble: vi.fn() });
    const { documents } = await open();
    expect(documents).toHaveLength(MANY);
    expect(documents.filter((one) => !one.leftOut).map((one) => one.id)).toEqual(orders.slice(0, 5));
    expect(documents.filter((one) => String(one.leftOut).includes("couldn't be read"))).toEqual([]);
    askedInGroups("purchase_orders", orders);
    api.refuse = { table: "purchase_orders", id: orders[444] };
    await expect(open()).rejects.toThrow("The purchase orders couldn't be checked. Try again.");
  });

  it("the NCR register: every rework's entries, costs and job; a group that fails is no register at all", async () => {
    const [reworks, entries, jobs] = [idsOf("rework"), idsOf("entry"), idsOf("job")];
    api.tables = {
      job_rework: reworks.map((id, n) => ({ id, job_id: jobs[n], status: "finished", raised_at: "2026-12-01T09:00:00Z", closed_at: null, closed_how: null, follow_up_of: null })),
      job_rework_entries: entries.map((id, n) => ({ id, rework_id: reworks[n], kind: "material", hours: null })),
      job_rework_entry_values: entries.map((id) => ({ entry_id: id, material_cost: 1 })),
      jobs: jobs.map((id) => ({ id, job_no: id, customer: "Acme Ltd" })),
    };
    const range = { from: "2026-12-01", to: "2026-12-31" };
    const answer = await loadNcrRegister(range);
    if (!answer.ok) throw new Error("not read");
    expect(answer.truncated).toBe(false);
    expect(answer.sources.entries.map((row) => row.id)).toEqual(entries);
    expect(answer.sources.entryValues).toHaveLength(MANY);
    expect(answer.sources.jobs.map((row) => row.id)).toEqual(jobs);
    askedInGroups("job_rework_entries", reworks);
    askedInGroups("job_rework_entry_values", entries);
    askedInGroups("jobs", jobs);
    for (const refuse of [{ table: "job_rework_entries", id: reworks[444] }, { table: "job_rework_entry_values", id: entries[444] }, { table: "jobs", id: jobs[444] }]) {
      api.refuse = refuse;
      expect(await loadNcrRegister(range), refuse.table).toEqual({ ok: false });
    }
  });

  it("planned against actual: every job's own hours, in the order asked, two groups of five reads at once; one failed read fails it", async () => {
    const jobs = idsOf("job");
    api.tables = {
      machines: [{ id: "m1", name: "Mill 1" }],
      jobs: jobs.map((id) => ({ id, finished_at: "2026-12-02T12:00:00Z" })),
      machine_runs: jobs.map((id, n) => ({ id: `run-${pad(n)}`, job_id: id, machine_id: "m1", started_at: "2026-12-01T08:00:00Z", ended_at: new Date(Date.UTC(2026, 11, 1, 8, n + 1)).toISOString() })),
      operator_sessions: [], job_machines: [], machine_bookings: [],
    };
    const now = new Date("2026-12-10T12:00:00Z");
    const batch = await loadPlannedVsActualBatch(client, jobs, now);
    expect([...batch.keys()]).toEqual(jobs);
    for (const table of ["jobs", "machine_runs", "operator_sessions", "job_machines", "machine_bookings"]) askedInGroups(table, jobs);
    expect(api.mostOpen).toBe(10);
    for (const at of [0, 99, 100, 449]) expect(batch.get(jobs[at])).toEqual((await loadPlannedVsActualBatch(client, [jobs[at]], now)).get(jobs[at]));
    expect(batch.get(jobs[0])).not.toEqual(batch.get(jobs[449]));
    api.refuse = { table: "machine_runs", id: jobs[444] };
    await expect(loadPlannedVsActualBatch(client, jobs, now)).rejects.toMatchObject({ code: "08006" });
  });
});

describe("the two bulk changes whose pages already say how many went through", () => {
  const cases = [
    ["purchase_orders", (ids: string[]) => updatePurchaseOrders(client, ids, { status: "received" })],
    ["delivery_notes", (ids: string[]) => updateDeliveryNotes(client, ids, { status: "signed" })],
  ] as const;
  it.each(cases)("%s: 100 at a time, one group after another; it stops at a failure and names only what was changed", async (table, change) => {
    const ids = idsOf("row");
    const fresh = () => { api.tables[table] = ids.map((id) => ({ id })); api.requests = []; api.mostOpen = 0; };
    fresh();
    expect(await change(ids)).toEqual(ids);
    expect(api.requests.map((request) => request.ids.length)).toEqual([100, 100, 100, 100, 50]);
    expect(api.mostOpen).toBe(1);
    fresh();
    api.refuse = { table, id: ids[250] };
    expect(await change(ids)).toEqual(ids.slice(0, 200));
    expect(api.tables[table].filter((row) => row.status).map((row) => row.id)).toEqual(ids.slice(0, 200));
    expect(api.requests).toHaveLength(3);
    fresh();
    api.refuse = { table, id: ids[0] };
    await expect(change(ids)).rejects.toMatchObject({ code: "08006" });
    expect(api.requests).toHaveLength(1);
  });
});

describe("lists longer than one answer", () => {
  const COUNT = 2_300;
  const people = (kind: string) => idsOf(kind, COUNT).map((id) => ({ id, name: `Firm ${id}`, email: `${id}@acme.example` }));

  it("every supplier, by name", async () => {
    api.tables.suppliers = people("s").reverse();
    expect((await fetchSuppliersFromSupabase()).map((row) => row.id)).toEqual(idsOf("s", COUNT));
  });

  it("every customer the inbox can be narrowed to, and every address it knows a sender by", async () => {
    api.tables = { customers: people("c"), suppliers: people("s") };
    expect((await loadCustomerChoices(client)).map((row) => row.id)).toEqual(idsOf("c", COUNT));
    const known = await loadTriageContext(client, "org-a");
    expect(known.customerEmails).toHaveLength(COUNT);
    expect(known.supplierEmails).toHaveLength(COUNT);
  });

  it("the check for a customer's name reads only those it could be, and is never taken as made when it couldn't be read", async () => {
    api.tables.customers = [...people("c"), { id: "last", name: " ACME Ltd " }, { id: "other", name: "Acme Ltd Aberdeen" }];
    expect(await customerNameProblem("acme ltd")).toContain("You already have a customer called ACME Ltd");
    expect(await customerNameProblem("Bolt Co")).toBeNull();
    expect(Math.max(...api.requests.map((request) => request.rows))).toBe(2);
    // Letters the database and the browser may not agree on: every customer is read, past the first 1,000.
    api.tables.customers.push({ id: "z", name: "ÅKER LTD" });
    expect(await customerNameProblem("Åker Ltd")).toContain("ÅKER LTD");
    const from = api.from;
    api.from = () => { throw new Error("offline"); };
    expect(await customerNameProblem("acme ltd")).toBe(NAME_CHECK_FAILED);
    api.from = from;
  });
});
