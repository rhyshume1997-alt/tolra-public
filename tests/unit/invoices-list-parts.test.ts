// @vitest-environment jsdom
/**
 * BOUNDARY (module 4, Invoices): what the Invoices list shows beside its rows, and how the page is drawn (lib/invoices/use-draft-job-stage,
 * use-credit-held, use-invoice-choices, the compact list, on-demand-parts).
 * Proves: the list never waits for the drafts' jobs, and a job not read yet, or not readable, is never "Ready to issue"; the credit held is read once,
 * again only for a change that can move it, and never shown for another company; a person's choices are there on a return visit and nobody
 * else's; a filter link shows all of its invoices; a long list draws in two steps; the dialogs' code is not part of the page.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** Every read of jobs: the ids asked for, and how to answer it. */
  jobReads: [] as Array<{ ids: string[]; answer: (jobs: Array<Record<string, unknown>> | null) => void }>,
}));
vi.mock("@/lib/supabase", () => ({
  supabase: { from: () => ({ select: () => ({ in: (_: string, ids: string[]) => new Promise((done) => { h.jobReads.push({ ids, answer: (jobs) => done(jobs ? { data: jobs, error: null } : { data: null, error: { message: "timeout" } }) }); }) }) }) },
}));

import { CompactInvoiceList, type CompactInvoice } from "@/components/invoices/compact-invoice-list";
import type { InvoiceCreditHeldState } from "@/lib/invoice-credit";
import { useCreditHeld } from "@/lib/invoices/use-credit-held";
import { useDraftJobStage } from "@/lib/invoices/use-draft-job-stage";
import { useInvoiceChoices } from "@/lib/invoices/use-invoice-choices";
import { forgetKeptLists } from "@/lib/kept-lists";
import { NO_LOOKUP } from "@/lib/list-lookup";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | null = null;
/** Runs a hook in a component. `use` again with other arguments is the next draw; `leave` takes the page away. */
function drawing<A extends unknown[], R>(hook: (...args: A) => R) {
  let shown!: R;
  function Page({ args }: { args: A }) { shown = hook(...args); return null; }
  return {
    get now() { return shown; },
    use: (...args: A) => act(async () => { root ??= createRoot(document.body.appendChild(document.createElement("div"))); root.render(createElement(Page, { args })); }),
  };
}
async function leave() {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
}
beforeEach(() => {
  h.jobReads = [];
  forgetKeptLists();
  window.history.replaceState(null, "", "/invoices");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => { await leave(); vi.restoreAllMocks(); });

describe("the line under a draft made for a job", () => {
  const draft = { rawStatus: "draft", jobId: "job-1" };
  const finished = { id: "job-1", finished_at: "2026-12-01T09:00:00Z", stage: "inspection" };
  const complete = { id: "job-1", finished_at: "2026-12-01T09:00:00Z", inspected_at: "2026-12-01T10:00:00Z", stage: "complete" };
  const answer = (at: number, jobs: Array<Record<string, unknown>> | null) => act(async () => { h.jobReads[at].answer(jobs); });

  it("asks for nothing until the list is in, then only for drafts with a job, and says it is checking meanwhile", async () => {
    const page = drawing(useDraftJobStage);
    await page.use("org-a", 0, []);
    const shown = [draft, { rawStatus: "sent", jobId: "job-2" }, { rawStatus: "draft" }];
    await page.use("org-a", 1, shown);
    expect(h.jobReads.map((read) => read.ids)).toEqual([["job-1"]]);
    expect(shown.map((invoice) => page.now(invoice))).toEqual(["Checking its job…", null, null]);
    await answer(0, [complete]);
    expect(shown.map((invoice) => page.now(invoice))).toEqual(["Ready to issue", null, null]);
  });

  it("a job waiting for inspection, and one that is gone", async () => {
    const page = drawing(useDraftJobStage);
    await page.use("org-a", 1, [draft, { rawStatus: "draft", jobId: "gone" }]);
    await answer(0, [finished]);
    expect(page.now(draft)).toBe("Draft, awaiting inspection");
    expect(page.now({ rawStatus: "draft", jobId: "gone" })).toBeNull();
  });

  it("a read that failed says so: never ready, never as if there were no job", async () => {
    const page = drawing(useDraftJobStage);
    await page.use("org-a", 1, [draft]);
    await answer(0, null);
    expect(page.now(draft)).toBe("Couldn't check its job");
  });

  it("is asked for again when the list is read again, and an older answer that comes late is dropped", async () => {
    const page = drawing(useDraftJobStage);
    await page.use("org-a", 1, [draft]);
    await page.use("org-a", 2, [draft]);
    expect(h.jobReads).toHaveLength(2);
    await answer(1, [finished]);
    await answer(0, [complete]);
    expect(page.now(draft)).toBe("Draft, awaiting inspection");
  });

  it("nothing known for one company is used for another", async () => {
    const page = drawing(useDraftJobStage);
    await page.use("org-a", 1, [draft]);
    await answer(0, [complete]);
    await page.use("org-b", 1, [draft]);
    expect(page.now(draft)).toBe("Checking its job…");
  });
});

describe("customer credit held", () => {
  const held = (total: number): InvoiceCreditHeldState => ({ status: "loaded", total, customers: 1 });
  function reads() {
    const waiting: Array<(state: InvoiceCreditHeldState) => void> = [];
    return { waiting, read: () => new Promise<InvoiceCreditHeldState>((done) => { waiting.push(done); }) };
  }

  it("is asked for at once, and not again when the page draws itself again", async () => {
    const { waiting, read } = reads();
    const page = drawing(useCreditHeld);
    await page.use("org-a", "0 0", read);
    await page.use("org-a", "0 0", read);
    expect(waiting).toHaveLength(1);
    await act(async () => waiting[0](held(50)));
    expect(page.now.creditHeld).toEqual(held(50));
  });

  it("is asked for again after a change that can move it, keeps the last figure meanwhile, and only the newest answer counts", async () => {
    const { waiting, read } = reads();
    const page = drawing(useCreditHeld);
    await page.use("org-a", "0 0", read);
    await act(async () => waiting[0](held(50)));
    await page.use("org-a", "0 1", read);
    expect(page.now.creditHeld).toEqual(held(50));
    await page.use("org-a", "1 1", read);
    expect(waiting).toHaveLength(3);
    await act(async () => waiting[2](held(20)));
    await act(async () => waiting[1](held(50)));
    expect(page.now.creditHeld).toEqual(held(20));
  });

  it("a read that failed is shown as unavailable, and Retry asks again", async () => {
    const { waiting, read } = reads();
    const page = drawing(useCreditHeld);
    await page.use("org-a", "0 0", read);
    await act(async () => waiting[0]({ status: "unavailable" }));
    expect(page.now.creditHeld).toEqual({ status: "unavailable" });
    await act(async () => page.now.retryCredit());
    await act(async () => waiting[1](held(5)));
    expect(page.now.creditHeld).toEqual(held(5));
  });

  it("one company's figure is never shown for another", async () => {
    const { waiting, read } = reads();
    const page = drawing(useCreditHeld);
    await page.use("org-a", "0 0", read);
    await act(async () => waiting[0](held(50)));
    await page.use("org-b", "0 0", read);
    expect(page.now.creditHeld).toEqual({ status: "loaded", total: 0, customers: 0 });
  });
});

describe("what a person chose on the list", () => {
  const picked = { name: "acme", from: "", to: "" };
  async function choose() {
    const page = drawing(useInvoiceChoices);
    await page.use("org-a:person-a");
    await act(async () => { page.now.setFilters(new Set(["overdue"])); page.now.setPhase("all"); page.now.setLookup(picked); });
    await act(async () => page.now.setVisibleLimit(200));
    await leave();
  }

  it("is there again on a return visit, with as many rows as were asked for", async () => {
    await choose();
    const page = drawing(useInvoiceChoices);
    await page.use("org-a:person-a");
    expect(page.now).toMatchObject({ filters: new Set(["overdue"]), phase: "all", lookup: picked, visibleLimit: 200 });
    await act(async () => page.now.setPhase("open"));
    expect(page.now.visibleLimit).toBe(100); // other choices start at one page
  });

  it.each(["org-a:person-b", "org-b:person-a", null])("is not there for %s", async (owner) => {
    await choose();
    const page = drawing(useInvoiceChoices);
    await page.use(owner);
    expect(page.now).toMatchObject({ filters: new Set(["all"]), phase: "open", lookup: NO_LOOKUP, visibleLimit: 100 });
  });

  it("a link with a filter shows all of its invoices, whatever customer was picked before", async () => {
    await choose();
    window.history.replaceState(null, "", "/invoices?filter=overdue");
    const page = drawing(useInvoiceChoices);
    await page.use("org-a:person-a");
    expect(page.now).toMatchObject({ listFilter: "overdue", lookup: NO_LOOKUP });
  });

  it("\"Show everything\" after such a link shows every open invoice, not the tab and chip chosen earlier", async () => {
    let page = drawing(useInvoiceChoices);
    await page.use("org-a:person-a");
    await act(async () => { page.now.setFilters(new Set(["paid"])); page.now.setPhase("done"); });
    await leave();
    window.history.replaceState(null, "", "/invoices?filter=overdue");
    page = drawing(useInvoiceChoices);
    await page.use("org-a:person-a");
    expect(page.now.listFilter).toBe("overdue");
    await act(async () => page.now.clearListFilter());
    expect(page.now).toMatchObject({ listFilter: null, filters: new Set(["all"]), phase: "open", lookup: NO_LOOKUP });
  });

  it("the page's own jump to the paid invoices shows them now, and a return visit starts from Open", async () => {
    let page = drawing(useInvoiceChoices);
    await page.use("org-a:person-a");
    await act(async () => page.now.showPaid());
    expect(page.now).toMatchObject({ filters: new Set(["paid"]), phase: "done" });
    await leave();
    page = drawing(useInvoiceChoices);
    await page.use("org-a:person-a");
    expect(page.now).toMatchObject({ filters: new Set(["all"]), phase: "open" });
  });
});

describe("a long compact list on screen", () => {
  it("ends with the whole page of rows drawn, and its header box ticks all of them", async () => {
    const many = Array.from({ length: 142 }, (_, i): CompactInvoice => ({ id: `m${i}`, reference: `INV-${i}`, customer: "Acme", rawStatus: "issued", status: "outstanding", daysOverdue: 0, partPaid: false, amount: 12, subtotal: 10, vatAmount: 2, amountPaid: 2, balance: 10 } as CompactInvoice));
    let ticked: string[] = [];
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(CompactInvoiceList<CompactInvoice>, { rows: many, onOpen: () => undefined, selected: [], onSelect: (references: string[]) => { ticked = references; } })));
    expect(document.querySelectorAll("[data-testid=compact-invoice-row]")).toHaveLength(100);
    await act(async () => document.querySelector<HTMLInputElement>("[aria-label='Select the 100 invoices on this page']")!.click());
    expect(ticked).toHaveLength(100);
  });
});

describe("the page's own code", () => {
  const ROOT = path.resolve(__dirname, "../..");
  const find = (name: string) => ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => path.join(ROOT, name + end)).find((file) => existsSync(file) && /\.tsx?$/.test(file));
  /** Every file the page brings with it (static imports only). */
  function filesOf(entry: string) {
    const seen = new Set<string>();
    const follow = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*(import|export) type [^;]*;/gm, "");
      for (const [, from] of code.matchAll(/^\s*(?:import|export)\s(?:[^;"']*?\sfrom\s)?["']([^"']+)["']/gm)) {
        const local = from.startsWith("@/") ? from.slice(2) : from.startsWith(".") ? path.relative(ROOT, path.resolve(path.dirname(file), from)) : null;
        const next = local === null ? undefined : find(local);
        if (next) follow(next);
      }
    };
    follow(path.join(ROOT, entry));
    return new Set([...seen].map((file) => path.relative(ROOT, file).replaceAll("\\", "/")));
  }

  it("has the payment dialogs in it, and none of the dialogs that open only after a tap", () => {
    const files = filesOf("app/(dashboard)/invoices/page.tsx");
    expect(files).toContain("components/invoices/invoice-action-dialogs.tsx");
    for (const part of ["email/send-email-button", "email/bulk-send-queue-dialog", "credit-notes-panel", "customer-credit-panel", "draft-invoice-editor", "invoice-from-delivery-notes", "void-invoice-dialog", "write-off-invoice-dialog", "invoices/bulk-pay-dialog", "activity-panel"]) {
      expect(find(`components/${part}`), part).toBeDefined();
      expect(files, part).not.toContain(`components/${part}.tsx`);
    }
  });
});
