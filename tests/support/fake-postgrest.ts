/**
 * BOUNDARY (tests): the real supabase-js client over a few in-memory tables, so a test sees the exact request the app makes.
 * Inputs: the tables. Outputs: the client, the tables as they stand, and every request (method, table, filters, body); `writes` are the changes and deletes.
 * Only what these tests use: GET, PATCH and DELETE with eq and in filters (others are ignored), .range() and .single(). `failing` refuses a table, or
 * one "METHOD table"; `losing` does what one "METHOD table" asks and then loses the answer, as a dropped connection does; `before` runs before a request is answered, for a change made meanwhile by someone else. No network.
 */
import { createClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;
export type FakeRequest = { method: string; table: string; query: Record<string, string>; body: unknown };

let made = 0;

export function fakePostgrest(tables: Record<string, Row[]>) {
  const requests: FakeRequest[] = [];
  const removed: string[][] = [];
  const state = { tables, requests, removed, failing: new Set<string>(), losing: new Set<string>(), before: null as null | ((request: FakeRequest) => void) };
  const client = createClient("https://fake.example.test", "local-test-key", {
    auth: { persistSession: false, autoRefreshToken: false, storageKey: `fake-${made++}` },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const text = await request.text();
        const body = text ? JSON.parse(text) : null;
        if (url.pathname.startsWith("/storage/v1/object/")) {
          removed.push(body.prefixes);
          return state.failing.has("storage") ? Response.json({ message: "refused" }, { status: 400 }) : Response.json([]);
        }
        const table = url.pathname.split("/").pop()!;
        const query = Object.fromEntries(url.searchParams);
        const seen: FakeRequest = { method: request.method, table, query, body };
        requests.push(seen);
        state.before?.(seen);
        if (state.failing.has(table) || state.failing.has(`${request.method} ${table}`)) return Response.json({ code: "XX000", message: "boom" }, { status: 500 });
        const matches = (row: Row) => Object.entries(query).every(([column, test]) => {
          if (test.startsWith("eq.")) return String(row[column]) === test.slice(3);
          if (test.startsWith("in.(")) return test.slice(4, -1).split(",").map((value) => value.replace(/^"|"$/g, "")).includes(String(row[column]));
          return true;
        });
        const rows = (tables[table] ??= []).filter(matches);
        if (request.method === "PATCH") for (const row of rows) Object.assign(row, body);
        if (request.method === "DELETE") tables[table] = tables[table].filter((row) => !rows.includes(row));
        if (state.losing.has(`${request.method} ${table}`)) throw new TypeError("Failed to fetch");
        if (!request.headers.get("accept")?.includes("pgrst.object")) return Response.json(rows.slice(Number(query.offset ?? 0)).slice(0, Number(query.limit ?? rows.length)));
        return rows.length === 1 ? Response.json(rows[0]) : Response.json({ code: "PGRST116", message: "not one row" }, { status: 406 });
      },
    },
  });
  return { client, state, writes: () => requests.filter((request) => request.method === "PATCH" || request.method === "DELETE") };
}
