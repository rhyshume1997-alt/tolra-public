/**
 * BOUNDARY (modules 2 and 4): a job's sheet and an invoice's details take over what the press began (lib/jobs/job-press, lib/invoices/invoice-press).
 * Inputs: a stand-in database that notes each request. Output: pass / fail only.
 * Proves: one request for each read however it is opened, each given out once, never after a change, and asked again when it failed.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asked: [] as string[], fails: new Set<string>() }));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    from(table: string) {
      let one = false;
      const query: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
          h.asked.push(table);
          const row = table === "jobs" ? { id: "j1", organization_id: "org-a" } : table === "credit_notes" ? { id: "c1", total: 12 } : { id: `${table}-1`, invoice_line_id: "invoice_line_items-1", quantity: 2, amount: 5 };
          return Promise.resolve(h.fails.has(table) ? { data: null, error: { message: "boom" } } : { data: one ? row : [row], error: null }).then(ok, bad);
        },
      };
      for (const step of ["select", "eq", "in", "or", "is", "not", "gte", "lte", "order", "range", "limit"]) query[step] = () => query;
      for (const step of ["single", "maybeSingle"]) query[step] = () => { one = true; return query; };
      return query;
    },
    // Like a table's read, sent once it is waited for.
    rpc: (name: string) => ({
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
        h.asked.push(name);
        return Promise.resolve(h.fails.has(name) ? { data: null, error: { message: "boom" } } : { data: "org-a", error: null }).then(ok, bad);
      },
    }),
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }), getSession: async () => ({ data: { session: null }, error: null }) },
    storage: { from: () => ({ list: async (folder: string) => { h.asked.push(`folder ${folder}`); return { data: [{ id: "f1", name: "part.pdf" }], error: null }; } }) },
  },
}));

import { noteModule4Change } from "@/lib/invoices/invoice-cache";
import type { InvoiceBase } from "@/lib/invoices/invoice-model";
import { pressedInvoiceRead, pressInvoice, readInvoicePayments } from "@/lib/invoices/invoice-press";
import { listDrawings } from "@/lib/job-worksheet";
import { noteJobsBoardChange } from "@/lib/jobs/board-cache";
import type { JobOpening } from "@/lib/jobs/job-opening";
import { openedJob, pressJob } from "@/lib/jobs/job-press";
import { setPageCompany } from "@/lib/page-company";

const times = (what: string) => h.asked.filter((name) => name === what).length;
const settle = () => new Promise((done) => setTimeout(done, 5));
beforeEach(() => { h.asked = []; h.fails.clear(); setPageCompany("org-a"); });

describe("a job's sheet", () => {
  it("asks for nothing the press has asked for already, once", async () => {
    pressJob("j1");
    await settle();
    expect([times("jobs"), times("machines"), times("job_files"), times("folder org-a/j1")]).toEqual([1, 1, 1, 1]);
    const opening = openedJob("j1")!;
    await Promise.all([opening.row(), opening.machines(), opening.plan()]);
    const drawings = await listDrawings("j1", opening);
    expect(drawings).toHaveLength(2);
    expect([times("jobs"), times("machines"), times("job_files"), times("folder org-a/j1")]).toEqual([1, 1, 1, 1]);
    await openedJob("j1")!.row();
    expect(times("jobs")).toBe(2);
  });

  it("takes over what its sign-off boxes wait for, asked at the press after the job itself, once", async () => {
    const signOff = ["job_signoffs", "job_signoff_revision", "organization_settings"];
    pressJob("j1");
    await settle();
    expect(signOff.map(times)).toEqual([1, 1, 1]);
    for (const name of signOff) expect(h.asked.indexOf("jobs"), name).toBeLessThan(h.asked.indexOf(name));
    const opening = openedJob("j1")!;
    // Both boxes ask: the worker's and the customer's.
    await Promise.all([opening.signOffs(), opening.revision(), opening.customerSignOffOn(), opening.signOffs(), opening.revision()]);
    expect(signOff.map(times)).toEqual([1, 1, 1]);
  });

  it("asks again for the sign-offs and their revision when they failed at the press", async () => {
    h.fails = new Set(["job_signoffs", "job_signoff_revision"]);
    pressJob("j1");
    await settle();
    h.fails.clear();
    const opening = openedJob("j1")!;
    expect(await opening.signOffs()).toHaveLength(1);
    expect(await opening.revision()).toBe("org-a");
    expect([times("job_signoffs"), times("job_signoff_revision")]).toEqual([2, 2]);
  });

  it("opened without a press reads by itself", async () => {
    await openedJob("j1")!.row();
    expect(times("jobs")).toBe(1);
  });

  it("asks again when a job was changed in this tab after the press", async () => {
    pressJob("j1");
    await settle();
    noteJobsBoardChange("org-a");
    await openedJob("j1")!.row();
    expect(times("jobs")).toBe(2);
  });

  it("uses the folder listed at the press only when it is the job's own company's", async () => {
    const other = { company: "org-b", listed: { data: [{ id: "f9", name: "other.pdf" }], error: null } } as unknown as Awaited<ReturnType<JobOpening["drawingFolder"]>>;
    const drawings = await listDrawings("j1", { ...openedJob("j1")!, drawingFolder: async () => other });
    expect(times("folder org-a/j1")).toBe(1);
    expect(drawings!.map((file) => file.name)).toContain("part.pdf");
    expect(drawings!.map((file) => file.name)).not.toContain("other.pdf");
  });
});

describe("an invoice's details", () => {
  const invoice = { id: "i1", rawStatus: "sent", customer: "Test" } as unknown as InvoiceBase;
  const payments = () => pressedInvoiceRead("i1", "payments", () => readInvoicePayments("i1"));

  it("take over each read of the press once; the next one asks again", async () => {
    pressInvoice(invoice);
    await settle();
    expect(times("invoice_payments")).toBe(1);
    await payments();
    expect(times("invoice_payments")).toBe(1);
    await payments();
    expect(times("invoice_payments")).toBe(2);
  });

  it("ask again once something on Invoices was changed after the press", async () => {
    pressInvoice(invoice);
    await settle();
    noteModule4Change("org-a");
    await payments();
    expect(times("invoice_payments")).toBe(2);
  });

  it("ask again for a read that failed, before saying so", async () => {
    h.fails.add("invoice_payments");
    pressInvoice(invoice);
    await settle();
    h.fails.clear();
    expect(await payments()).toHaveLength(1);
    expect(times("invoice_payments")).toBe(2);
  });

  it("have how much of each line has been credited; not known is never nothing", async () => {
    pressInvoice(invoice);
    const read = await pressedInvoiceRead("i1", "credits", async () => { throw new Error("not from the press"); });
    expect(read.lines).toMatchObject([{ id: "invoice_line_items-1", credited: 2 }]);
    h.fails.add("credit_note_lines");
    const { readInvoiceCredits } = await import("@/lib/invoices/invoice-credits");
    const { supabase } = await import("@/lib/supabase");
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    expect((await readInvoiceCredits(supabase!, "i1")).lines).toBeNull();
  });

  it("lines that couldn't be read are not known either, never an invoice with none", async () => {
    h.fails.add("invoice_line_items");
    const { readInvoiceCredits } = await import("@/lib/invoices/invoice-credits");
    const { supabase } = await import("@/lib/supabase");
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    const read = await readInvoiceCredits(supabase!, "i1");
    expect(read.lines).toBeNull();
    expect(read.notes).toHaveLength(1);
  });

  it("a draft has no credit notes to ask for", async () => {
    pressInvoice({ ...invoice, rawStatus: "draft" } as InvoiceBase);
    await settle();
    expect(times("credit_notes")).toBe(0);
  });
});

describe("the buttons that open a record", () => {
  const source = (path: string) => readFileSync(path, "utf8");
  it("begin its reads at the press, for that record", () => {
    expect(source("components/jobs/job-board-card.tsx")).toContain("onPointerDown={() => pressJob(job.id)} onClick={() => onWorksheet(job)}");
    expect(source("components/jobs/job-board-row.tsx").match(/\(\) => pressJob\(job\.id\)/g)).toHaveLength(2);
    const invoices = source("app/(dashboard)/invoices/page.tsx");
    expect(invoices).toContain("onPointerDown={() => pressInvoice(invoice)} onClick={() => setViewingInvoice(invoice)}");
    expect(source("components/invoices/compact-invoice-list.tsx")).toContain("onPointerDown={() => pressInvoice(invoice as unknown as InvoiceBase)}\n                onClick={() => onOpen(invoice)}");
  });
});
