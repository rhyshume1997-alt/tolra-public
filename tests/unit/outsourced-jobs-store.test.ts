// Boundary: the outsourced-jobs data layer (lib/jobs/outsourced-store.ts, outsourced-suppliers.ts) against a fake client. Pins: only a verified missing
// table or function is "unavailable" (42P01, PGRST205, 42883, PGRST202, schema cache); every other failure is an error, never an empty list; writes go
// only through the three functions with the contract's argument names; the supplier path never duplicates or sends more than a name.
import { describe, expect, it } from "vitest";

import { backIn, loadOutsourcing, loadPlannedJobIds, loadReceivedPos, loadRemovableBookings, markOutsourced, rowToRecord, sendOut, undoOutsourced, type Db } from "@/lib/jobs/outsourced-store";
import { createSupplierOnce, loadPickerSuppliers, type SuppliersApi } from "@/lib/jobs/outsourced-suppliers";

type Answer = { data?: unknown; error?: { code?: string; message?: string } | null };

/** A fake client: each table answers from `tables` (a function of the call count, so paging can be scripted), each rpc from `rpcs`. Records every call. */
function fake(tables: Record<string, Answer | ((call: number) => Answer)>, rpcs: Record<string, Answer | (() => never)> = {}) {
  const calls: { table: string; ops: [string, unknown[]][] }[] = [];
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  const counts: Record<string, number> = {};
  const db = {
    from(table: string) {
      const entry = { table, ops: [] as [string, unknown[]][] };
      calls.push(entry);
      const chain: Record<string, unknown> = {};
      for (const op of ["select", "eq", "is", "in", "order", "range"]) chain[op] = (...args: unknown[]) => { entry.ops.push([op, args]); return chain; };
      chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        const source = tables[table];
        const n = (counts[table] = (counts[table] ?? 0) + 1);
        const answer = typeof source === "function" ? source(n) : source ?? { data: [], error: null };
        return Promise.resolve({ data: answer.data ?? null, error: answer.error ?? null }).then(resolve, reject);
      };
      return chain;
    },
    rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      const source = rpcs[fn] ?? { data: {}, error: null };
      if (typeof source === "function") return Promise.reject(new Error("Failed to fetch")).catch((e) => { throw e; });
      return Promise.resolve({ data: source.data ?? null, error: source.error ?? null });
    },
  } as unknown as Db;
  return { db, calls, rpcCalls };
}

const row = (over: Record<string, unknown> = {}) => ({ id: "r1", job_id: "j1", state: "in_progress", supplier_id: "s1", supplier_name: "ACME", due_back: "2026-12-02", marked_at: "2026-11-30T09:00:00Z", sent_out_at: "2026-12-01T09:00:00Z", back_in_at: null, ...over });

describe("loadOutsourcing", () => {
  it("reads the records, keyed by job", async () => {
    const { db, calls } = fake({ job_outsourcing: (n) => (n === 1 ? { data: [row(), row({ id: "r2", job_id: "j2", state: "to_be_sent", supplier_id: null, supplier_name: null, due_back: null, sent_out_at: null })] } : { data: [] }) });
    const out = await loadOutsourcing(db);
    expect(out.status).toBe("ready");
    if (out.status === "ready") {
      expect([...out.value.keys()]).toEqual(["j1", "j2"]);
      expect(out.value.get("j1")).toMatchObject({ state: "in_progress", supplierName: "ACME", dueBack: "2026-12-02" });
      expect(out.value.get("j2")).toMatchObject({ state: "to_be_sent", supplierName: null, dueBack: null });
    }
    expect(calls[0].table).toBe("job_outsourcing");
  });
  it("a verified missing table is unavailable (so the Jobs page behaves as today)", async () => {
    for (const error of [{ code: "42P01", message: 'relation "public.job_outsourcing" does not exist' }, { code: "PGRST205", message: "x" }, { message: "Could not find the table 'public.job_outsourcing' in the schema cache" }]) {
      expect(await loadOutsourcing(fake({ job_outsourcing: { error } }).db)).toEqual({ status: "unavailable" });
    }
  });
  it("every other failure is an error, never an empty list: row security, permission, timeout, bad column, offline", async () => {
    for (const error of [{ code: "42501", message: "permission denied for table job_outsourcing" }, { code: "57014", message: "canceling statement due to statement timeout" }, { code: "PGRST301", message: "JWT expired" },
      { code: "42703", message: "column does not exist" }, { code: "PGRST204", message: "column not in schema cache" }, { code: "", message: "Failed to fetch" }, { message: "relation does not exist (but no code)" }]) {
      const out = await loadOutsourcing(fake({ job_outsourcing: { error } }).db);
      expect(out.status, JSON.stringify(error)).toBe("error");
    }
  });
  it("an error on a later page is still an error (a half list could hide an overdue job)", async () => {
    const out = await loadOutsourcing(fake({ job_outsourcing: (n) => (n === 1 ? { data: Array.from({ length: 1000 }, (_, i) => row({ id: `r${i}`, job_id: `j${i}` })) } : { error: { code: "57014", message: "timeout" } }) }).db);
    expect(out.status).toBe("error");
  });
  it("a row that does not look like a record makes the read an error", async () => {
    expect((await loadOutsourcing(fake({ job_outsourcing: (n) => (n === 1 ? { data: [row({ state: "gone" })] } : { data: [] }) }).db)).status).toBe("error");
    expect(rowToRecord(null)).toBeNull();
    expect(rowToRecord({ job_id: "x" })).toBeNull();
  });
});

describe("the other reads", () => {
  it("planned job ids: missing table unavailable, other failures an error", async () => {
    const ok = await loadPlannedJobIds(fake({ job_machines: (n) => (n === 1 ? { data: [{ id: "a", job_id: "j1" }, { id: "b", job_id: "j1" }, { id: "c", job_id: "j2" }] } : { data: [] }) }).db);
    expect(ok).toEqual({ status: "ready", value: new Set(["j1", "j2"]) });
    expect((await loadPlannedJobIds(fake({ job_machines: { error: { code: "42P01", message: "x" } } }).db)).status).toBe("unavailable");
    expect((await loadPlannedJobIds(fake({ job_machines: { error: { code: "42501", message: "x" } } }).db)).status).toBe("error");
  });
  it("received purchase orders: none to ask for needs no read; a read error is an error (the panel says the prompts may be missing)", async () => {
    const none = fake({});
    expect(await loadReceivedPos(none.db, [])).toEqual({ status: "ready", value: [] });
    expect(none.calls).toHaveLength(0);
    const ok = fake({ purchase_orders: (n) => (n === 1 ? { data: [{ id: "po1", po_ref: "PO-1", po_number: null, supplier: "ACME", status: "received", job_id: "j1", received_at: "2026-12-03T09:00:00Z" }] } : { data: [] }) });
    const out = await loadReceivedPos(ok.db, ["j1"]);
    expect(out.status === "ready" && out.value).toHaveLength(1);
    expect(ok.calls[0].ops.some(([op, args]) => op === "eq" && args[0] === "status" && args[1] === "received")).toBe(true);
    expect((await loadReceivedPos(fake({ purchase_orders: { error: { code: "42501", message: "x" } } }).db, ["j1"])).status).toBe("error");
  });
  it("removable bookings: only those still booked", async () => {
    const f = fake({ machine_bookings: (n) => (n === 1 ? { data: [{ id: "b1", machine_id: "m1", estimated_hours: "6" }] } : { data: [] }) });
    expect(await loadRemovableBookings(f.db, "j1")).toEqual({ status: "ready", value: [{ id: "b1", machineId: "m1", hours: 6 }] });
    expect(f.calls[0].ops.some(([op, args]) => op === "eq" && args[0] === "status" && args[1] === "booked")).toBe(true);
    expect((await loadRemovableBookings(fake({ machine_bookings: { error: { code: "57014", message: "t" } } }).db, "j1")).status).toBe("error");
  });
});

describe("changes go only through the four functions", () => {
  it("argument names are the contract", async () => {
    const f = fake({});
    expect(await markOutsourced(f.db, "j1")).toEqual({ ok: true });
    expect(await sendOut(f.db, { jobId: "j1", supplierId: "s1", dueBack: "2026-12-02" })).toEqual({ ok: true });
    expect(await sendOut(f.db, { jobId: "j1", supplierId: "s1", dueBack: "" })).toEqual({ ok: true });
    expect(await backIn(f.db, "j1")).toEqual({ ok: true });
    expect(await undoOutsourced(f.db, "j1")).toEqual({ ok: true });
    expect(f.rpcCalls).toEqual([
      { fn: "mark_job_outsourced", args: { p_job: "j1" } },
      { fn: "send_out_job", args: { p_job: "j1", p_supplier: "s1", p_due_back: "2026-12-02" } },
      { fn: "send_out_job", args: { p_job: "j1", p_supplier: "s1", p_due_back: null } },
      { fn: "receive_back_job", args: { p_job: "j1" } },
      { fn: "undo_outsource_job", args: { p_job: "j1" } },
    ]);
    expect(f.calls).toHaveLength(0); // no table was touched
  });
  it("a refused undo says it was already sent out", async () => {
    const refused = await undoOutsourced(fake({}, { undo_outsource_job: { error: { code: "55000", message: "x", hint: "already_sent" } as never } }).db, "j");
    expect(refused).toMatchObject({ ok: false, unavailable: false });
    expect(refused.ok === false && refused.message).toMatch(/already been sent out/);
  });
  it("a refusal says why in words and is never ok; a missing function is flagged unavailable; a dropped connection is not unavailable", async () => {
    const refused = await sendOut(fake({}, { send_out_job: { error: { code: "55000", message: "x", hint: "wrong_state" } as never } }).db, { jobId: "j", supplierId: "s", dueBack: null });
    expect(refused).toMatchObject({ ok: false, unavailable: false });
    expect(refused.ok === false && refused.message).toMatch(/isn't the next step/);
    const missing = await markOutsourced(fake({}, { mark_job_outsourced: { error: { code: "PGRST202", message: "Could not find the function" } } }).db, "j");
    expect(missing).toMatchObject({ ok: false, unavailable: true });
    const offline = await backIn(fake({}, { receive_back_job: () => { throw new Error("x"); } }).db, "j");
    expect(offline).toMatchObject({ ok: false, unavailable: false, message: "Outsourced jobs need a connection." });
  });
});

describe("supplier picker data (the existing Suppliers functions, passed in)", () => {
  const api = (rows: { id?: string; name: string; supplierStatus?: string }[], opts: { createFails?: boolean; listFailsAfter?: number } = {}) => {
    const created: { name: string; email: string }[] = [];
    let lists = 0;
    const impl: SuppliersApi = {
      list: async () => { lists += 1; if (opts.listFailsAfter !== undefined && lists > opts.listFailsAfter) throw new Error("down"); return rows; },
      create: async (input) => { if (opts.createFails) throw new Error("down"); created.push(input); const made = { id: `new-${created.length}`, name: input.name }; rows.push(made); return made; },
    };
    return { impl, created };
  };

  it("lists the company's suppliers; a failed read is an error with Retry, never an empty picker", async () => {
    const out = await loadPickerSuppliers(api([{ id: "1", name: " ACME  Plating " }, { id: "2", name: "Bad Co", supplierStatus: "blocked" }, { name: "no id" }]).impl);
    expect(out).toEqual({ status: "ready", value: [{ id: "1", name: "ACME Plating", blocked: false }, { id: "2", name: "Bad Co", blocked: true }] });
    expect((await loadPickerSuppliers({ list: async () => { throw new Error("x"); }, create: async () => ({ name: "x" }) })).status).toBe("error");
  });
  it("adds a new name, trimmed, sending only the name", async () => {
    const a = api([{ id: "1", name: "ACME Plating" }]);
    const out = await createSupplierOnce(a.impl, "  Zinc   Coaters  ", "office");
    expect(out).toEqual({ ok: true, supplier: { id: "new-1", name: "Zinc Coaters", blocked: false }, created: true });
    expect(a.created).toEqual([{ name: "Zinc Coaters", email: "" }]);
  });
  it("never duplicates an existing name, whatever the capital letters, and reads the list again just before saving", async () => {
    const a = api([{ id: "1", name: "ACME Plating" }]);
    const out = await createSupplierOnce(a.impl, "acme  PLATING", "admin");
    expect(out).toMatchObject({ ok: true, created: false, supplier: { id: "1" } });
    expect(a.created).toEqual([]);
  });
  it("refuses roles that cannot create, a blank name, an over-long name; and says so when the list cannot be read", async () => {
    const a = api([]);
    expect(await createSupplierOnce(a.impl, "New Co", "workshop")).toMatchObject({ ok: false });
    expect(await createSupplierOnce(a.impl, "New Co", "viewer")).toMatchObject({ ok: false });
    expect(await createSupplierOnce(a.impl, "   ", "admin")).toMatchObject({ ok: false });
    expect(await createSupplierOnce(a.impl, "x".repeat(201), "admin")).toMatchObject({ ok: false, message: expect.stringMatching(/at most 200/) });
    expect(await createSupplierOnce(api([], { listFailsAfter: 0 }).impl, "New Co", "admin")).toMatchObject({ ok: false, message: "The suppliers can't be read right now." });
    expect(a.created).toEqual([]);
  });
  it("a failed save is reported, unless it did go through (then the name is used, not saved twice)", async () => {
    expect(await createSupplierOnce(api([], { createFails: true }).impl, "New Co", "admin")).toMatchObject({ ok: false, message: "Couldn't add the supplier. Nothing was changed." });
    const rows: { id?: string; name: string }[] = [];
    let lists = 0;
    const raced: SuppliersApi = { list: async () => { lists += 1; if (lists === 2) rows.push({ id: "late", name: "New Co" }); return rows; }, create: async () => { throw new Error("dropped"); } };
    expect(await createSupplierOnce(raced, "New Co", "admin")).toMatchObject({ ok: true, created: false, supplier: { id: "late" } });
  });
});
