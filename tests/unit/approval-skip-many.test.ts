/**
 * Needs Approval: ticking several drafts and skipping them together. What an office user does: ticks the reminders they don't want now (or Select
 * all), presses "Skip selected", confirms once, and those drafts leave the list for 7 days. Nothing is sent and nothing is deleted. The browser
 * journey is tests/e2e/approvals-skip-many.spec.ts.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SkipManyBar, TickedDraft } from "@/components/approval/skip-many";
import { skipDrafts } from "@/lib/approval-queue";

const NOW = Date.parse("2026-12-23T12:00:00Z");

/** Answers each update with the ids it named, less `gone` (already sent or skipped by someone else). */
function database(gone: string[] = [], refuse = false) {
  const requests: Array<{ ids: string[]; status: string | null; body: unknown }> = [];
  const client = createClient("https://approvals.example.test", "local-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const query = new URL(request.url).searchParams;
        expect([request.method, new URL(request.url).pathname]).toEqual(["PATCH", "/rest/v1/email_history"]);
        const ids = String(query.get("id")).replace(/^in\.\(|\)$/g, "").split(",");
        requests.push({ ids, status: query.get("status"), body: await request.json() });
        return refuse ? Response.json({ code: "42501", message: "write refused" }, { status: 403 }) : Response.json(ids.filter((id) => !gone.includes(id)).map((id) => ({ id })));
      },
    },
  });
  return { client, requests };
}

describe("skipping several drafts", () => {
  it("hides exactly the ticked drafts for 7 days, in one save, and only while they are still waiting", async () => {
    const { client, requests } = database();
    expect(await skipDrafts(client, ["a", "b", "c"], 7, NOW)).toEqual({ skipped: ["a", "b", "c"], error: null });
    expect(requests).toEqual([{ ids: ["a", "b", "c"], status: "eq.drafted", body: { skipped_until: "2026-12-30T12:00:00.000Z" } }]);
  });

  it("returns only the ones the database changed, so one already sent is never called skipped", async () => {
    expect(await skipDrafts(database(["b"]).client, ["a", "b"], 7, NOW)).toEqual({ skipped: ["a"], error: null });
    const refused = await skipDrafts(database([], true).client, ["a"], 7, NOW);
    expect(refused.skipped).toEqual([]);
    expect(refused.error).toMatchObject({ code: "42501" });
  });

  it("a long list goes a hundred at a time", async () => {
    const { client, requests } = database();
    const ids = Array.from({ length: 130 }, (_, i) => `d${i}`);
    expect((await skipDrafts(client, ids, 7, NOW)).skipped).toEqual(ids);
    expect(requests.map((request) => request.ids.length)).toEqual([100, 30]);
  });
});

describe("the ticks and the bar", () => {
  const bar = (ticked: number, saving = false) => renderToStaticMarkup(createElement(SkipManyBar, { total: 3, ticked, saving, onAll: () => {}, onClear: () => {}, onSkip: () => {} }));
  const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? "";

  it("Skip selected works once something is ticked, and not while a save is running", () => {
    expect(button(bar(0), "Skip selected")).toContain("disabled");
    expect(button(bar(2), "Skip selected")).not.toMatch(/ disabled=""/);
    expect(button(bar(2, true), "Skip selected")).toMatch(/ disabled=""/);
    expect(bar(2)).toContain("2 selected</strong> of 3");
    expect(button(bar(3), "Select all 3")).toMatch(/ disabled=""/);
  });

  it("each tick box says whose e-mail it is; a draft on its own has none (it has its own Skip)", () => {
    const draft = (tickable: boolean) => renderToStaticMarkup(createElement(TickedDraft, { tickable, label: "Select the email to Acme Ltd: Invoice INV-1 is overdue", checked: true, onChange: () => {}, children: "card" }));
    expect(draft(true)).toMatch(/aria-label="Select the email to Acme Ltd: Invoice INV-1 is overdue"/);
    expect(draft(true)).toContain("card");
    expect(draft(false)).not.toContain("checkbox");
    expect(draft(false)).toContain("card");
  });
});

describe("the page", () => {
  const page = readFileSync("app/(dashboard)/approval/page.tsx", "utf8");
  const fn = page.slice(page.indexOf("function skipMany()"), page.indexOf("function openApprove"));

  it("asks once, then saves; it never sends", () => {
    expect(fn.indexOf("window.confirm(")).toBeGreaterThan(0);
    expect(fn.indexOf("window.confirm(")).toBeLessThan(fn.indexOf("skipDrafts("));
    expect(fn).not.toMatch(/fetch\(|\/api\//);
  });
});
