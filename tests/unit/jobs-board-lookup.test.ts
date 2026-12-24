// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Jobs): finding jobs by customer and by due date on the real Job Board page, on a small in-memory database.
 * Pins: the same jobs in the List, Table and Cards and on a phone; both days of a range included; the UK day; what is said about jobs with no due
 * date; a customer whose name was written another way or changed; the workshop filters all still there and working together with it; ticks on
 * jobs it hides are dropped, so bulk actions never reach them; no bulk Start. No network, made-up names only.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({ jobs: [] as Record<string, unknown>[], calls: [] as string[], person: null as unknown }));

vi.mock("@/lib/supabase", () => {
  const query = (answer: (range: [number, number] | null) => unknown) => {
    let range: [number, number] | null = null;
    const chain: unknown = new Proxy({}, {
      get(_target, key) {
        if (key === "then") return (ok: (value: unknown) => unknown, bad: (reason: unknown) => unknown) => Promise.resolve(answer(range)).then(ok, bad);
        if (key === "range") return (from: number, to: number) => { range = [from, to]; return chain; };
        return () => chain;
      },
    });
    return chain;
  };
  return {
    isSupabaseConfigured: true,
    supabase: {
      from: (table: string) => query((range) => ({ data: (table === "jobs" ? h.jobs : []).slice(range?.[0] ?? 0, (range?.[1] ?? 999) + 1), error: null })),
      rpc: (name: string, args: Row = {}) => query(() => { h.calls.push(`${name} ${args.p_id ?? args.p_job ?? ""}`.trim()); return { data: name === "finish_job" ? { changed: true } : [], error: null }; }),
      auth: { getSession: async () => ({ data: { session: null }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) },
    },
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/jobs" }));
vi.mock("@/lib/use-user", () => {
  const useUser = () => (h.person ??= {
    user: { id: "user" }, profile: { id: "user", role: "office", organization_id: "org-a", full_name: "Sam" }, activeRole: "office", hiddenSections: [], session: null,
    loading: false, hasRole: (role: string) => role === "office", hasAnyRole: (roles: string[]) => roles.includes("office"),
  });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("@/lib/audit", async (original) => ({ ...(await original<typeof import("@/lib/audit")>()), auditEvent: async () => undefined }));

import Screen from "@/app/(dashboard)/jobs/page";
import { clearArchiveCache } from "@/lib/archive";
import { clearJobsBoardCache } from "@/lib/jobs/board-cache";
import { jobLookupOf, pickedJobLookup, undatedLeftOut } from "@/lib/jobs/job-lookup";
import { rowToJob } from "@/lib/jobs/row-to-job";
import { DATE_SETTLES_MS } from "@/lib/jobs/use-listed-ticks";
import { NO_LOOKUP, inLookup } from "@/lib/list-lookup";
import { setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend } from "@/lib/offline/store";

const job = (n: number, customer: string | null, due: string | null, extra: Row = {}): Row => ({
  id: `id-${n}`, job_no: `J-${n}`, customer, description: `Part ${n}`, stage: "machining", started_at: "2026-12-10T09:00:00Z", finished_at: null, inspected_at: null, date_required: due, due_date: due, ...extra,
});
const yesterday = () => new Date(Date.now() - 86_400_000).toISOString();

let root: Root | null = null;
let host: HTMLElement;
let phone = false;
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const open = async (address = "/jobs") => {
  window.history.replaceState(null, "", address);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(Screen)); });
  await settle();
};
const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input[aria-label^="Select J-"]')];
const names = (entries: HTMLInputElement[]) => entries.map((entry) => entry.getAttribute("aria-label")!.slice(7));
const listed = () => names(boxes());
const ticked = () => names(boxes().filter((entry) => entry.checked));
const tick = async (n: number, shiftKey = false) => { await act(async () => { boxes().find((entry) => entry.getAttribute("aria-label") === `Select J-${n}`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, shiftKey })); }); };
const button = (words: RegExp, within: ParentNode = document) => [...within.querySelectorAll("button")].find((entry) => words.test((entry.getAttribute("aria-label") ?? entry.textContent!).trim()));
const press = async (words: RegExp, within?: ParentNode) => {
  const found = button(words, within);
  if (!found || found.disabled) throw new Error(`Can't be pressed: ${words}`);
  await act(async () => { found.click(); });
  await settle();
};
const lookup = () => host.querySelector<HTMLElement>('[data-testid="job-lookup"]')!;
const customers = () => lookup().querySelector("select")!;
const options = () => [...customers().options].map((option) => option.textContent);
const put = async (field: HTMLInputElement | HTMLSelectElement, value: string) => {
  const type = field instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(type.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  await settle();
};
const pick = (name: string) => put(customers(), name);
const dates = async (from: string, to: string) => {
  const [first, last] = lookup().querySelectorAll<HTMLInputElement>('input[type="date"]');
  await put(first, from);
  await put(last, to);
};
const said = (id: string) => host.querySelector(`[data-testid="job-lookup-${id}"]`)?.textContent ?? null;
const bar = () => host.querySelector<HTMLElement>('[data-testid="selection-bar"]')!;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  phone = false;
  h.calls = [];
  h.jobs = [
    job(1, "Acme Example", "2099-04-30"),
    job(2, "Beta Example", "2099-04-30"),
    job(3, " ACME example ", "2099-05-01"),
    job(4, "Acme Example", null),
    job(5, "Acme Example", "2099-04-01"),
    job(6, "Acme Example", "2098-02-02", { stage: "complete", finished_at: yesterday(), inspected_at: yesterday() }),
  ];
  window.matchMedia = ((query: string) => ({ matches: /min-width/.test(query) ? !phone : /max-width/.test(query) && phone, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => undefined;
  window.localStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  setOfflineBackend(memoryBackend(new Map()));
  setOfflineScope({ userId: "user", orgId: "org-a" });
  clearJobsBoardCache();
  clearArchiveCache();
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  document.body.innerHTML = "";
  setOfflineScope(null);
  setOfflineBackend(null);
  vi.restoreAllMocks();
});

describe("finding jobs by customer and due date", () => {
  it.each([["List", "table"], ["Table", "table"], ["Cards", '[data-testid="job-card"]']])("lists the same jobs in the %s view, in the board's own order, both days included", async (view, marker) => {
    await open();
    await press(new RegExp(`^${view}$`));
    expect(host.querySelector(marker)).not.toBeNull();
    expect(options()).toEqual(["All customers", "Acme Example (4)", "Beta Example (1)"]);
    await pick("acme example");
    expect(listed()).toEqual(["J-1", "J-3", "J-4", "J-5"]);
    await dates("2099-04-30", "2099-05-01");
    expect(listed()).toEqual(["J-1", "J-3"]);
    expect(options()).toContain("Acme Example (2)");
    await press(/^Clear customer and dates$/);
    expect(listed()).toEqual(["J-1", "J-2", "J-3", "J-4", "J-5"]);
  });

  it("does the same on a phone's cards", async () => {
    phone = true;
    await open();
    expect(host.querySelector("table")).toBeNull();
    await pick("beta example");
    expect(listed()).toEqual(["J-2"]);
  });

  it("grouped by machine, it narrows every group", async () => {
    await open();
    if (!button(/^Machine$/)) await press(/^Filters/);
    await press(/^Machine$/);
    await pick("beta example");
    expect(host.querySelector('[data-testid="machine-group"]')!.textContent).toContain("(1)");
    expect(listed()).toEqual(["J-2"]);
  });

  it("says how many jobs with no due date a date leaves out, and finds them again without one", async () => {
    await open();
    expect(said("undated")).toBeNull();
    await dates("2099-01-01", "");
    expect(listed()).toEqual(["J-1", "J-2", "J-3", "J-5"]);
    expect(said("undated")).toBe("1 job with no due date isn't shown while dates are picked.");
    await pick("beta example");
    expect(said("undated")).toBeNull();
    await dates("", "");
    await pick("acme example");
    expect(listed()).toContain("J-4");
  });

  it("works on top of the workshop filters, which are all still there", async () => {
    await open();
    for (const words of [/^Open \(5\)$/, /^Complete \(1\)$/, /^Archived \(0\)$/, /^On time \(4\)$/, /^At risk \(0\)$/, /^Late \(0\)$/, /^No due date \(1\)$/]) expect(button(words), String(words)).toBeDefined();
    if (!button(/^Machine$/)) await press(/^Filters/);
    for (const words of [/^Customer$/, /^Internal \(0\)$/, /^Machine$/, /^Rework \(0\)$/, /^Machining$/]) expect(button(words), String(words)).toBeDefined();
    await press(/^No due date \(1\)$/);
    await pick("acme example");
    expect(listed()).toEqual(["J-4"]);
  });

  it("says so when nothing is listed, and Show all looks in every other filter for the same customer and dates", async () => {
    await open();
    await pick("acme example");
    await dates("2098-02-01", "2098-02-28");
    expect(listed()).toEqual([]);
    expect(said("nothing")).toContain("No jobs for this customer and these dates in what Show and the other filters are set to. 1 job elsewhere on the board.");
    await press(/^Show all$/, lookup());
    expect(listed()).toEqual(["J-6"]);
    expect(customers().value).toBe("acme example");
    await dates("2097-02-01", "2097-02-28");
    expect(said("nothing")).toContain("No jobs for this customer and these dates on the board.");
    expect(button(/^Show all$/, lookup())).toBeUndefined();
  });

  it("narrows a dashboard link's list, and Show all takes the link's filter off", async () => {
    h.jobs = [job(1, "Acme Example", "2020-01-02"), job(2, "Beta Example", "2020-01-02"), job(3, "Gamma Example", "2099-01-02")];
    await open("/jobs?filter=overdue");
    expect(listed()).toEqual(["J-1", "J-2"]);
    await pick("beta example");
    expect(listed()).toEqual(["J-2"]);
    await pick("gamma example");
    expect(listed()).toEqual([]);
    await press(/^Show all$/, lookup());
    expect(listed()).toEqual(["J-3"]);
  });

  it("going to a related job shows it whatever customer is picked", async () => {
    h.jobs = [job(1, "Acme Example", null, { related_job_id: "id-2" }), job(2, "Beta Example", null)];
    await open();
    await pick("acme example");
    expect(listed()).toEqual(["J-1"]);
    await press(/J-2/);
    expect(listed()).toEqual(["J-1", "J-2"]);
    expect(customers().value).toBe("");
  });
});

describe("ticks and bulk actions", () => {
  it("a tick on a job it hides is dropped and doesn't come back; one still listed stays", async () => {
    await open();
    for (const n of [1, 2]) await tick(n);
    await pick("acme example");
    expect(ticked()).toEqual(["J-1"]);
    expect(bar().textContent).toContain("1 selected of 4 filtered jobs.");
    await press(/^Clear customer and dates$/);
    expect(ticked()).toEqual(["J-1"]);
  });

  it("a year still being typed hides no job and drops no tick; the box keeps what was typed", async () => {
    h.jobs = [job(1, "Acme Example", "2026-04-30"), job(2, "Beta Example", "2027-01-01"), job(3, "Acme Example", null)];
    await open();
    for (const n of [1, 3]) await tick(n);
    const [from, to] = lookup().querySelectorAll<HTMLInputElement>('input[type="date"]');
    for (const box of [from, to]) {
      await put(box, "0002-04-30");
      expect(box.value).toBe("0002-04-30");
      expect(listed()).toEqual(["J-1", "J-2", "J-3"]);
      expect(ticked()).toEqual(["J-1", "J-3"]);
      expect(said("undated")).toBeNull();
      await put(box, "");
    }
    await put(to, "0002-04-30");
    await put(to, "2026-04-30");
    expect(listed()).toEqual(["J-1"]);
    expect(ticked()).toEqual(["J-1"]);
  });

  it("retyping a date's day keeps the ticks its in-between date hides, never acts on them meanwhile, and drops them once the date has settled", async () => {
    await open();
    for (const n of [1, 2]) await tick(n);
    const [, to] = lookup().querySelectorAll<HTMLInputElement>('input[type="date"]');
    await put(to, "2099-05-30");
    // 30, then 1 on the way to 12: a real date that hides both.
    await put(to, "2099-04-01");
    expect(listed()).toEqual(["J-5"]);
    expect(bar().textContent).toContain("0 selected of 1 filtered job.");
    expect(button(/^Finish Selected/, bar())!.disabled).toBe(true);
    await put(to, "2099-04-30");
    expect(ticked()).toEqual(["J-1", "J-2"]);
    // Left on a date that hides them: dropped for good.
    await put(to, "2099-04-01");
    await act(async () => { to.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    await put(to, "2099-04-30");
    expect(listed()).toEqual(["J-1", "J-2", "J-5"]);
    expect(ticked()).toEqual([]);
  });

  it("a date nobody touches for a short while has settled too", async () => {
    await open();
    await tick(1);
    const [, to] = lookup().querySelectorAll<HTMLInputElement>('input[type="date"]');
    await put(to, "2099-04-01");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, DATE_SETTLES_MS + 100)); });
    await put(to, "2099-04-30");
    expect(ticked()).toEqual([]);
  });

  it("Shift-click fills only listed jobs, and Finish Selected changes only those", async () => {
    await open();
    await pick("acme example");
    await tick(1);
    await tick(4, true);
    expect(ticked()).toEqual(["J-1", "J-3", "J-4"]);
    await dates("2099-04-01", "2099-04-30");
    expect(ticked()).toEqual(["J-1"]);
    await press(/^Finish Selected \(1\)$/, bar());
    await press(/^Finish 1 job/, document.querySelector('[role="dialog"]')!);
    expect(h.calls.filter((call) => call.startsWith("finish_job"))).toEqual(["finish_job id-1"]);
  });

  it("Select all takes only the listed jobs, archiving is offered only for those, and there is no bulk Start", async () => {
    await open();
    await press(/^All$/);
    await pick("beta example");
    await press(/^Select all 1 filtered$/);
    expect(ticked()).toEqual(["J-2"]);
    expect(button(/^Archive selected$/, bar())!.disabled).toBe(true);
    await pick("acme example");
    expect(ticked()).toEqual([]);
    await press(/^Select all 5 filtered$/);
    expect(button(/^Archive selected \(1\)$/, bar())!.disabled).toBe(false);
    expect(button(/^Start/, bar())).toBeUndefined();
  });
});

describe("the rules", () => {
  const found = (rows: Row[], pickedNow: Partial<typeof NO_LOOKUP>) => inLookup(rows.map(rowToJob), { ...NO_LOOKUP, ...pickedNow }, jobLookupOf).map((row) => row.job_no);

  it("a due date is the UK calendar day shown on the job, in summer time as well", () => {
    expect(jobLookupOf.date({ customer: "", due_date: "2026-07-01" })).toBe("2026-07-01");
    expect(jobLookupOf.date({ customer: "", due_date: "2026-06-30T23:30:00Z" })).toBe("2026-07-01");
    expect(jobLookupOf.date({ customer: "", due_date: "" })).toBe("");
    expect(found([job(1, "A", "2026-06-30"), job(2, "A", "2026-07-01")], { from: "2026-07-01", to: "2026-07-01" })).toEqual(["J-2"]);
  });

  it("a year before 1900 isn't picked yet; the customer and the other date still are", () => {
    expect(pickedJobLookup({ name: "a", from: "0202-04-30", to: "2026-04-30" })).toEqual({ name: "a", from: "", to: "2026-04-30" });
    expect(pickedJobLookup({ name: "", from: "1900-01-01", to: "1899-12-31" })).toEqual({ name: "", from: "1900-01-01", to: "" });
  });

  it("uses the date required before the due date, as the board shows it", () => {
    expect(found([job(1, "A", "2026-07-01", { due_date: "2026-01-01" })], { from: "2026-07-01" })).toEqual(["J-1"]);
  });

  it("a customer renamed since: capitals and spaces make no difference, and a different name keeps its own jobs", () => {
    const rows = [job(1, "Old Name Example", null), job(2, "old name example ", null), job(3, "New Name Example", null)];
    expect(found(rows, { name: "old name example" })).toEqual(["J-1", "J-2"]);
    expect(found(rows, { name: "new name example" })).toEqual(["J-3"]);
  });

  it("jobs made for the company itself are found under Internal", () => {
    expect(found([job(1, null, null, { is_internal: true }), job(2, "A", null)], { name: "internal" })).toEqual(["J-1"]);
  });

  it("counts jobs with no due date only while a date is picked, and only the picked customer's", () => {
    const rows = [job(1, "A", null), job(2, "B", null), job(3, "A", "2026-07-01")].map(rowToJob);
    expect(undatedLeftOut(rows, NO_LOOKUP)).toBe(0);
    expect(undatedLeftOut(rows, { ...NO_LOOKUP, name: "a" })).toBe(0);
    expect(undatedLeftOut(rows, { ...NO_LOOKUP, from: "2026-01-01" })).toBe(2);
    expect(undatedLeftOut(rows, { name: "a", from: "", to: "2026-12-31" })).toBe(1);
  });
});
