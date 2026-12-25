/**
 * BOUNDARY (module 5, Customers): how often, and how much of, the customer list lib/customers.ts reads.
 * Inputs: the real library against an in-memory customers table that applies ilike as PostgreSQL does. Output: pass/fail; nothing reaches a network.
 * Must not change: a customer is found by exactly findCustomer's rule whatever the name holds; a picker never offers a list it couldn't check;
 * one company's read is never handed to another; what documents are sent with is read afresh each time.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  rows: [] as Row[],
  archived: [] as Row[],
  /** Columns the database doesn't have. */
  missing: [] as string[],
  failing: new Set<string>(),
  held: {} as Record<string, Promise<void> | undefined>,
  reads: [] as Array<{ table: string; columns: string; pattern?: string }>,
}));

/** ILIKE as PostgreSQL reads a pattern: % any run, _ any one character, \ takes the next one as it is. */
function like(value: string, pattern: string): boolean {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === "%") source += "[\\s\\S]*";
    else if (char === "_") source += "[\\s\\S]";
    else source += (char === "\\" ? pattern[++i] : char).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "i").test(value);
}

vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: (table: string) => {
      let columns = "";
      let pattern: string | undefined;
      let range: [number, number] | null = null;
      const answer = async () => {
        const absent = h.missing.find((column) => columns.includes(column));
        h.reads.push({ table, columns, pattern });
        await h.held[table];
        if (h.failing.has(table)) return { data: null, error: { code: "57014", message: "timeout" } };
        if (absent) return { data: null, error: { code: "42703", message: `column customers.${absent} does not exist` } };
        let found = table === "customers" ? h.rows.filter((row) => pattern === undefined || like(String(row.name), pattern)) : h.archived;
        if (columns !== "*" && table === "customers") found = found.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => columns.split(", ").includes(key))));
        if (range) found = found.slice(range[0], range[1] + 1);
        return { data: found, error: null };
      };
      const query: Record<string, unknown> = {};
      for (const name of ["eq", "order", "limit"]) query[name] = () => query;
      query.select = (wanted: string) => { columns = wanted; return query; };
      query.ilike = (_column: string, wanted: string) => { pattern = wanted; return query; };
      query.range = (from: number, to: number) => { range = [from, to]; return query; };
      query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => answer().then(resolve, reject);
      return query;
    },
    rpc: async () => ({ data: null, error: null }),
  },
}));

import { customerNamePattern, fetchCustomers, fetchPickerCustomers, findCustomer, resolveCustomer } from "@/lib/customers";
import { forgetKeptLists } from "@/lib/kept-lists";
import { setPageCompany } from "@/lib/page-company";

const row = (id: string, name: string, patch: Row = {}): Row => ({ id, name, contact_name: "", email: `${id}@customer.example`, phone: "", address: "", notes: "", mobile: "", updated_at: "t0", traceable_default: false, ...patch });
const customerReads = () => h.reads.filter((read) => read.table === "customers");
function hold(table: string) {
  let release!: () => void;
  h.held[table] = new Promise<void>((resolve) => { release = resolve; });
  return () => { h.held[table] = undefined; release(); };
}

beforeEach(() => {
  Object.assign(h, { rows: [], archived: [], missing: [], failing: new Set(), held: {}, reads: [] });
  forgetKeptLists();
  setPageCompany("org-a");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("the whole list", () => {
  it("is one read, with the mobile and the traceable default in it", async () => {
    h.rows = [row("c1", "Acme Ltd", { mobile: "07000 000000", traceable_default: true }), row("c2", "Beta Ltd")];
    const read = await fetchCustomers();
    expect(read.map((customer) => [customer.name, customer.mobile, customer.traceableDefault])).toEqual([["Acme Ltd", "07000 000000", true], ["Beta Ltd", "", false]]);
    expect(customerReads()).toHaveLength(1);
  });

  it("a database without the traceable default: the same customers, with none offered", async () => {
    h.missing = ["traceable_default"];
    h.rows = [row("c1", "Acme Ltd", { mobile: "07000 000000" })];
    const [customer] = await fetchCustomers();
    expect(customer.name).toBe("Acme Ltd");
    expect(customer.mobile).toBe("07000 000000");
    expect(customer.traceableDefault).toBeUndefined();
  });

  it("a failed read is thrown, never an empty list, and isn't mistaken for an older database", async () => {
    h.failing.add("customers");
    await expect(fetchCustomers()).rejects.toMatchObject({ code: "57014" });
    expect(customerReads()).toHaveLength(1);
  });

  it("goes past 1,000 customers", async () => {
    h.rows = Array.from({ length: 1_205 }, (_, i) => row(`c${i}`, `Customer ${String(i).padStart(5, "0")}`));
    expect(await fetchCustomers()).toHaveLength(1_205);
  });
});

describe("one customer by name", () => {
  const NAMES = ["Acme Ltd", " Acme Two Ltd ", "ACME", "100% Steel", "100 Steel", "A_B Ltd", "AXB Ltd", "Back\\Slash Ltd", "Star*Fab", "Star Fab", "Bracket (UK), Ltd", "Müller GmbH", "Dot.Com", "O'Brien & Sons"];

  it.each([...NAMES, "acme ltd", "  ACME TWO LTD", "a_b ltd", "MÜLLER GMBH", "Acm", "%", "_", "*", "\\", "Nobody Ltd"])("%j: the customer the whole list would give, or none", async (wanted) => {
    h.rows = NAMES.map((name, i) => row(`c${i}`, name));
    const expected = findCustomer(await fetchCustomers(), wanted);
    expect((await resolveCustomer(wanted))?.id).toBe(expected?.id);
  });

  it("asks the database for that name, not for every customer", async () => {
    h.rows = [row("c1", "Acme Ltd"), ...Array.from({ length: 50 }, (_, i) => row(`x${i}`, `Other ${i}`))];
    expect((await resolveCustomer("acme ltd"))?.id).toBe("c1");
    expect(customerReads().map((read) => read.pattern)).toEqual(["%acme ltd%"]);
    expect(h.reads).toHaveLength(1); // one customer of that name: which are archived doesn't matter
  });

  it("the name's own wildcards are taken as they are; letters outside plain ASCII ask for the whole list", () => {
    expect(customerNamePattern("  50%_a\\b ")).toBe("%50\\%\\_a\\\\b%");
    expect(customerNamePattern("Müller GmbH")).toBeUndefined();
  });

  it("no name: none, and nothing is read", async () => {
    expect(await resolveCustomer("   ")).toBeUndefined();
    expect(h.reads).toHaveLength(0);
  });

  it("is read afresh every time: a changed e-mail address is the one used", async () => {
    h.rows = [row("c1", "Acme Ltd")];
    await resolveCustomer("Acme Ltd");
    h.rows = [row("c1", "Acme Ltd", { email: "new@customer.example" })];
    expect((await resolveCustomer("Acme Ltd"))?.email).toBe("new@customer.example");
  });

  it("two of one name: the one that isn't archived", async () => {
    h.rows = [row("c1", "Acme Ltd"), row("c2", "ACME LTD ")];
    h.archived = [{ record_id: "c1" }];
    expect((await resolveCustomer("Acme Ltd"))?.id).toBe("c2");
  });

  it("a failed read finds nobody and is logged", async () => {
    h.failing.add("customers");
    expect(await resolveCustomer("Acme Ltd")).toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("pickers opened together", () => {
  it("share one read while it is on its way; the next one reads afresh", async () => {
    h.rows = [row("c1", "Acme Ltd")];
    const release = hold("customers");
    const both = [fetchPickerCustomers(), fetchPickerCustomers()];
    release();
    for (const names of await Promise.all(both)) expect(names.map((customer) => customer.name)).toEqual(["Acme Ltd"]);
    expect(customerReads()).toHaveLength(1);
    h.rows.push(row("c2", "Beta Ltd"));
    expect(await fetchPickerCustomers()).toHaveLength(2);
  });

  it("which customers are archived can't be read: every one of them gets the failure, and Retry reads again", async () => {
    h.rows = [row("c1", "Acme Ltd")];
    h.failing.add("record_archive_state");
    const both = await Promise.allSettled([fetchPickerCustomers(), fetchPickerCustomers()]);
    expect(both.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    h.failing.clear();
    expect(await fetchPickerCustomers()).toHaveLength(1);
  });

  it("another company, a sign-out, or no known company never gets a read begun for someone else", async () => {
    h.rows = [row("a1", "Company A Customer")];
    const release = hold("customers");
    const first = fetchPickerCustomers();
    setPageCompany("org-b");
    const second = fetchPickerCustomers();
    forgetKeptLists();
    const third = fetchPickerCustomers();
    setPageCompany(null);
    const unknown = [fetchPickerCustomers(), fetchPickerCustomers()];
    await vi.waitFor(() => expect(customerReads()).toHaveLength(5));
    release();
    await Promise.all([first, second, third, ...unknown]);
  });
});
