/**
 * BOUNDARY (module 3, Quotes): a company with 1,482 quotes. Inputs: made-up quotes in a company of its own (in a shared one they would push the
 * other checks' quotes past the first 100 cards). Output: pass / fail only. What an office user sees:
 *   1. Opens Quotes: 100 cards, drafts first and then sent, newest first, the full number in each heading, and a bar under them to show more.
 *   2. Ticks "Select all": every quote is ticked, not just the ones drawn.
 *   3. Chooses List: the table alone, with no cards built behind it. On a window narrower than 768px, or a phone, the cards with the same bar.
 * Must not change: a heading's number and "Select all" count every filtered quote, however few are drawn.
 */
import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

import { adminClient, createSoloTenant } from "../support/fixtures";
import { signIn, world } from "./helpers";

test("1,482 quotes: 100 at a time in every view, on a computer and on a phone", async ({ page }) => {
  test.setTimeout(180_000);
  const solo = await createSoloTenant(world().runId, `quotes-${randomUUID().slice(0, 6)}`);
  const rows = Array.from({ length: 1_482 }, (_, i) => ({
    organization_id: solo.id, quote_ref: `QUO-LL-${String(i + 1).padStart(4, "0")}`, customer: i % 2 ? "Acme" : "Bolt and Co", description: "Brackets", total_value: 10,
    status: (i + 1) % 25 === 0 ? "draft" : "sent", valid_until: "2099-12-31", created_at: new Date(Date.UTC(2026, 0, 1, 12) + i * 3_600_000).toISOString(),
  }));
  for (let start = 0; start < rows.length; start += 500) expect((await adminClient().from("quotes").insert(rows.slice(start, start + 500))).error).toBeNull();

  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, solo.admin);
  await page.goto("/quotes");
  const cards = page.locator('section[aria-label$=" quotes"] [data-slot="card"]');
  const bar = page.getByTestId("quotes-pagination");
  const table = page.getByRole("table", { name: "Quotes" });
  await expect(bar).toContainText("Showing 100 of 1,482 quotes", { timeout: 60_000 });
  await expect(cards).toHaveCount(100);
  await expect(page.getByRole("heading", { name: "Drafts (59)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sent (1423)" })).toBeVisible();
  await expect(cards.first()).toContainText("QUO-LL-1475");
  await expect(cards.nth(59)).toContainText("QUO-LL-1482");
  await page.getByRole("button", { name: "Select all 1482 filtered" }).click();
  await expect(page.getByRole("toolbar", { name: "Selection and export" })).toContainText("1482 selected of 1482 filtered records");
  await bar.getByRole("button", { name: "Show 100 more" }).click();
  await expect(cards).toHaveCount(200);
  await expect(bar).toContainText("Showing 200 of 1,482 quotes");

  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.reload();
  await expect(table.locator("tbody tr")).toHaveCount(100, { timeout: 60_000 });
  await expect(cards).toHaveCount(0);
  await expect(bar).toHaveCount(1);
  await expect(bar).toContainText("Showing 100 of 1,482 quotes");

  for (const width of [767, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(cards).toHaveCount(100);
    await expect(cards.first(), `${width}px wide`).toBeVisible();
    await expect(table, `${width}px wide`).toBeHidden();
    await bar.scrollIntoViewIfNeeded();
    await expect(bar.getByRole("button", { name: "Show 100 more" }), `${width}px wide`).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${width}px wide`).toBe(true);
  }
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(table).toBeVisible();
  await expect(cards).toHaveCount(0);
});
