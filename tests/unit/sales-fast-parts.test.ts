// @vitest-environment jsdom
/**
 * BOUNDARY (module 3, Quotes / RFQ / Sales Orders): the shared parts of the three lists on their own, with made-up data and no database.
 * Inputs / outputs: each part's own; pass / fail only. Must not change: a part whose code can't be fetched never takes the page down.
 */
import { act, createElement, useState, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ asked: [] as Array<{ table: string; ids: string[] }>, refuse: "", matched: 0, customers: [] as unknown[], quoteLineReads: 0, poReads: 0, allowed: true }));
vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("@/lib/customers", async (original) => ({ ...(await original<object>()), fetchPickerCustomers: async () => [...read.customers] }));
vi.mock("@/lib/rfq-intake/customer-match", async (original) => {
  const real = await original<typeof import("@/lib/rfq-intake/customer-match")>();
  return { ...real, matchRfqCustomer: (...args: Parameters<typeof real.matchRfqCustomer>) => { read.matched += 1; return real.matchRfqCustomer(...args); } };
});

import { panelOnDemand } from "@/components/ui/on-demand";
import { FIRST_ROWS, RowsInParts } from "@/components/ui/rows-in-parts";
import { StillBehind } from "@/components/quotes/still-behind";
import { useRfqCustomerMatches, type RfqCustomerMatches } from "@/components/rfq/customer-match";
import { markQuotes } from "@/lib/quotes/quote-marks";
import type { QuoteRow } from "@/lib/quotes/quote-model";
import { JOBS_AT_ONCE, orderJobIds, ordersWithJobs, readOrderJobs } from "@/lib/sales-orders/order-jobs";
import { everyRow } from "@/lib/rfq/every-row";

let root: Root;
let host: HTMLElement;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
const draw = async (element: Parameters<Root["render"]>[0]) => { await act(async () => root.render(element)); };
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); host = document.body.appendChild(document.createElement("div")); root = createRoot(host); read.asked = []; read.refuse = ""; read.matched = 0; });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); });

describe("a part whose code comes on its own", () => {
  const Part = ({ text }: { text: string }) => createElement("p", null, text);

  it("can't be fetched: says so in its place, the typing around it stays, and Try again brings it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let tries = 0;
    const Later = panelOnDemand<{ text: string }>(async () => { tries += 1; if (tries === 1) throw new Error("Loading chunk 7 failed"); return Part; }, { height: "min-h-20" });
    const Form = () => { const [value, setValue] = useState("half typed"); return createElement("form", null, createElement("input", { value, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setValue(e.target.value) }), createElement(Later, { text: "Here" })); };
    await draw(createElement(Form));
    await settle();
    expect(host.querySelector("[role='alert']")!.textContent).toContain("couldn't be loaded");
    expect(host.querySelector("input")!.value).toBe("half typed");
    await act(async () => host.querySelector("button")!.click());
    await settle();
    expect(host.textContent).toBe("Here");
    expect(host.querySelector("input")!.value).toBe("half typed");
  });

  it("a dialog's code isn't fetched until it is opened, and it stays on the page after it is closed", async () => {
    const fetchCode = vi.fn(async (): Promise<ComponentType<{ text: string }>> => Part);
    const Later = panelOnDemand(fetchCode, { openWhen: ({ text }) => text !== "" });
    await draw(createElement(Later, { text: "" }));
    await settle();
    expect(fetchCode).not.toHaveBeenCalled();
    await draw(createElement(Later, { text: "Open" }));
    await settle();
    expect(host.textContent).toBe("Open");
    await draw(createElement(Later, { text: "" }));
    expect(host.querySelector("p")).toBeTruthy();
    expect(fetchCode).toHaveBeenCalledTimes(1);
  });
});

describe("a long list drawn in two steps", () => {
  it("the first rows at once, then every row, in order", async () => {
    const drawn: number[] = [];
    const rows = Array.from({ length: 90 }, (_, i) => i);
    const props = { rows, children: (part: readonly number[]) => { drawn.push(part.length); return part.map((n) => createElement("i", { key: n }, n)); } };
    await draw(createElement(RowsInParts<number>, props));
    expect(drawn[0]).toBe(FIRST_ROWS);
    expect([...host.querySelectorAll("i")].map((el) => Number(el.textContent))).toEqual(rows);
  });
});

describe("the list behind an open form", () => {
  it("isn't drawn again while only the form changes; is when its own data changes, or the form closes", async () => {
    let drawn = 0;
    const List = () => { drawn += 1; return null; };
    const at = (covered: boolean, data: unknown) => { const props = { covered, watch: [data], children: createElement(List) }; return createElement(StillBehind, props); };
    await draw(at(true, 1));
    await draw(at(true, 1));
    expect(drawn).toBe(1);
    await draw(at(true, 2));
    expect(drawn).toBe(2);
    await draw(at(false, 2));
    await draw(at(false, 2));
    expect(drawn).toBe(4);
  });
});

describe("marks on quotes", () => {
  const row = (id: string, over: Partial<QuoteRow> = {}) => ({ id, ref: id, rawStatus: "sent", sentAt: "2026-12-01T00:00:00Z", ...over }) as QuoteRow;
  it("marks only the quotes they are for, and a quote saved meanwhile keeps its change", () => {
    const asRead = [row("a"), row("b")];
    const now = [row("a", { rawStatus: "rejected" }), asRead[1], row("new")];
    const marked = markQuotes(now, { notDelivered: new Set(["a"]), replies: [] }, asRead);
    expect(marked[0]).toMatchObject({ rawStatus: "rejected", notDelivered: true });
    expect(marked[1]).toBe(asRead[1]);
    expect(marked[2]).toBe(now[2]);
  });
});

describe("the jobs of converted orders", () => {
  const client = () => ({ from: (table: string) => ({ select: () => ({ in: async (_column: string, ids: string[]) => {
    read.asked.push({ table, ids });
    return ids.includes(read.refuse) ? { data: null, error: { message: "boom" } } : { data: ids.map((id) => ({ id, job_no: `J-${id}`, status: "open", stage: "setup", finished_at: null, inspected_at: null })), error: null };
  } }) }) }) as unknown as Parameters<typeof readOrderJobs>[0];

  it("are asked for in groups; a group that fails leaves its orders \"Linked\", never without a job", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rows = Array.from({ length: 250 }, (_, i) => ({ id: `o${i}`, converted_to_job_id: `${i}` }));
    read.refuse = "150";
    const jobs = await readOrderJobs(client(), orderJobIds([...rows, rows[0], { id: "x", converted_to_job_id: null }]));
    expect(read.asked.map((asked) => asked.ids.length)).toEqual([JOBS_AT_ONCE, JOBS_AT_ONCE, 50]);
    const orders = ordersWithJobs(rows, jobs);
    expect([orders[0].convertedJob, orders[0].jobState]).toEqual(["J-0", "open"]);
    expect([orders[150].convertedJob, orders[150].jobState]).toEqual(["Linked", undefined]);
  });
});

describe("every row of a read", () => {
  it("gives all of them past one answer's limit, or the error, never part of them", async () => {
    const rows = Array.from({ length: 2300 }, (_, i) => ({ id: String(i) }));
    const page = (failAt = Infinity) => async (from: number, to: number) => (from >= failAt ? { data: null, error: { message: "boom" } } : { data: rows.slice(from, to + 1), error: null });
    expect((await everyRow(page())).data).toHaveLength(2300);
    expect(await everyRow(page(900))).toEqual({ data: null, error: { message: "boom" } });
  });
});

describe("the saved customer an RFQ matches", () => {
  it("is worked out once for each RFQ, and again when the customers have been read again", async () => {
    read.customers = [{ id: "a", name: "Acme", email: "buyer@acme.example" }];
    const seen: { matches: RfqCustomerMatches | null } = { matches: null };
    const Page = () => { seen.matches = useRfqCustomerMatches(true); return null; };
    await draw(createElement(Page));
    await settle();
    const rfq = { id: "r1", customer: "Acme", email: "buyer@acme.example" };
    for (let i = 0; i < 5; i += 1) { seen.matches!.matchFor(rfq); seen.matches!.quoteHref(rfq); }
    expect(read.matched).toBe(1);
    expect(seen.matches!.matchFor(rfq)).toMatchObject({ kind: "email" });
    read.customers = [];
    await act(async () => { await seen.matches!.reload(); });
    expect(seen.matches!.matchFor(rfq)).toMatchObject({ kind: "none" });
    expect(read.matched).toBe(2);
  });
});
