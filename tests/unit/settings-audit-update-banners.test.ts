// Settings wiring audit (agent A): the "database update 184" (Inbox card) and "database update 197" (Book from the quote's costing card)
// notes on the Settings page. These pin what the code does today, so the audit matrix's verdict on each banner stays true:
//  - neither note ever hides a warning or the switch itself (the switch is rendered whatever the note says);
//  - a "database update needed" message in the app is driven only by the database's own "missing object" answer (db-missing), never by
//    a guess, and the 197 probe only remembers a YES (a tab opened before 197 is applied notices it afterwards);
//  - KNOWN GAP (see docs/audit/settings-wiring-matrix.md, defects D1 and D2): the two Settings notes are static text and do not
//    consult a probe, so they are also shown after the update is applied. This file does not pin that gap.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { MISSING_DB_OBJECT_CODES, missingDbObject } from "@/lib/db-missing";

const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");

describe("missingDbObject: the only trigger for a 'needs a database update' message", () => {
  it("true for each missing function/table/column code and message", () => {
    for (const code of ["PGRST202", "PGRST204", "PGRST205", "42883", "42P01", "42703"]) {
      expect(MISSING_DB_OBJECT_CODES.has(code)).toBe(true);
      expect(missingDbObject({ code })).toBe(true);
    }
    expect(missingDbObject({ message: "column quote_line_items.setup_hours does not exist" })).toBe(true);
    expect(missingDbObject({ message: "Could not find the 'kind' column of 'inbound_emails' in the schema cache" })).toBe(true);
  });
  it("false for a real error, a permission refusal, a timeout or no error", () => {
    expect(missingDbObject(null)).toBe(false);
    expect(missingDbObject(undefined)).toBe(false);
    expect(missingDbObject({ code: "42501", message: "permission denied" })).toBe(false);
    expect(missingDbObject({ code: "57014", message: "canceling statement due to statement timeout" })).toBe(false);
    expect(missingDbObject({ message: "Failed to fetch" })).toBe(false);
  });
});

describe("update 184 (Inbox)", () => {
  const card = read("components/integrations/inbox-flow-card.tsx");
  const page = read("components/integrations/inbox-page.tsx");
  const inbox = read("lib/integrations/microsoft/inbox.ts");

  it("the Settings note says what happens until it is applied, and the switch is rendered regardless of the note", () => {
    expect(card).toContain("Labels need database update 184. Until it is applied, e-mails are stored exactly as today.");
    expect(card).toContain('role="switch"');
    expect(card).not.toMatch(/\{[^}]*needs[^}]*\?\s*null/i); // nothing hides the switch
  });
  it("the Inbox page shows the 184 message only for the 'needs_update' answer", () => {
    expect(page).toContain('state === "needs_update" ?');
    expect(page).toContain('result.reason === "needs_update" ? "needs_update" : "error"');
    expect(page).toContain("(database update 184)");
  });
  it("the server falls back to the 127 store only when 184 is absent or the company's switch is off in SQL, never on other errors", () => {
    expect(inbox).toContain('return missingDbObject(error) || (error.code === "42501" && error.hint === "switch_off");');
  });
});

describe("update 197 (Book from the quote's costing)", () => {
  const card = read("components/costing/book-from-costing-card.tsx");
  const features = read("lib/db-features.ts");
  const prefill = read("lib/costing/use-costing-hours-prefill.ts");

  it("the Settings note says nothing is kept until applied, and the switch is rendered regardless of the note", () => {
    expect(card).toContain("Needs database update 197. Until it is applied, nothing is kept and the Book job box behaves as today.");
    expect(card).toContain('role="switch"');
  });
  it("the real gate is the probe: only a YES is remembered, and the prefill does nothing until the probe says yes", () => {
    expect(features).toContain("if (present === true) cached197 = true;");
    expect(features).toContain("forgetDatabaseHas197IfMissing");
    expect(prefill).toContain("if (!supabase || !(await databaseHas197())) return;");
    expect(prefill).toContain("if (!switchOn) return;");
  });
});
