// Settings audit fixes D1 and D2: the "database update 184 / 197" notes show only when the update is really missing.
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state: { result: { error: { code?: string; message?: string } | null } | "throw" } = { result: { error: null } };
let calls: string[] = [];
vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: (table: string) => ({
      select: (cols: string) => ({
        limit: async () => {
          calls.push(`${table}.${cols}`);
          if (state.result === "throw") throw new Error("Failed to fetch");
          return state.result;
        },
      }),
    }),
  },
}));

import { inboxUpdate184Missing } from "@/components/integrations/inbox-flow-card";
import { databaseHas197 } from "@/lib/db-features";

const read = (f: string) => readFileSync(path.resolve(__dirname, "../..", f), "utf8");
beforeEach(() => { calls = []; });

describe("update 184 note", () => {
  it("shows (missing) only for the database's missing-object answer", async () => {
    state.result = { error: { code: "42703", message: "column inbound_emails.kind does not exist" } };
    expect(await inboxUpdate184Missing()).toBe(true);
    state.result = { error: { code: "PGRST204", message: "Could not find the 'kind' column of 'inbound_emails' in the schema cache" } };
    expect(await inboxUpdate184Missing()).toBe(true);
    expect(calls[0]).toBe("inbound_emails.kind");
  });
  it("hidden when 184 is applied, and for any other failure (not an answer)", async () => {
    state.result = { error: null };
    expect(await inboxUpdate184Missing()).toBe(false);
    state.result = { error: { code: "42501", message: "permission denied" } };
    expect(await inboxUpdate184Missing()).toBe(false);
    state.result = "throw";
    expect(await inboxUpdate184Missing()).toBe(false);
  });
  it("the note is gated on the probe and the switch is never hidden", () => {
    const card = read("components/integrations/inbox-flow-card.tsx");
    expect(card).toContain("{missing184 ? <p");
    expect(card).toContain('role="switch"');
  });
});

describe("update 197 note", () => {
  it("databaseHas197 is false only when quote_line_items.setup_hours is missing", async () => {
    state.result = { error: { code: "42703", message: "column quote_line_items.setup_hours does not exist" } };
    expect(await databaseHas197()).toBe(false);
    expect(calls[0]).toBe("quote_line_items.setup_hours");
    state.result = { error: null };
    expect(await databaseHas197()).toBe(true);
  });
  it("the card uses databaseHas197, shows the note only when it is false, and never hides the switch", () => {
    const card = read("components/costing/book-from-costing-card.tsx");
    expect(card).toContain("databaseHas197()");
    expect(card).toContain("setMissing197(!has)");
    expect(card).toContain("{missing197 ? <p");
    expect(card).toContain('role="switch"');
  });
});
