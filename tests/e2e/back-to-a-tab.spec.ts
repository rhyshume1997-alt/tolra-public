/**
 * Going back to a tab later in the day. What an office user sees on Quotes, Invoicing, Job Board, Machine Schedule and Needs Approval:
 *   1. Has looked at the page, does something else for 20 minutes and clicks its tab: what was there before is on screen at once, with "Updating the
 *      list…" (or board) over it, however slow the database is. Nothing on it can be pressed.
 *   2. When the fresh answer is in, the note goes, a record added meanwhile is there and everything can be pressed.
 * Synthetic data only, in a company of its own.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Route } from "@playwright/test";

import { createSoloTenant, withDb } from "../support/fixtures";
import { signIn, world } from "./helpers";

type Tab = {
  label: string; path: string;
  /** Adds one record; its text is what the page shows for it. */
  add: (org: string, text: string) => Promise<unknown>;
  /** Something on the page that acts on what is listed. */
  press: string;
};

const run = (sql: string, values: unknown[]) => withDb((db) => db.query(sql, values));
const TABS: Tab[] = [
  { label: "Quotes", path: "/quotes", press: "View", add: (org, text) => run("insert into public.quotes (organization_id, quote_ref, customer, description, total_value, status, valid_until) values ($1, $2, 'Bolt and Co', 'Brackets', 10, 'sent', '2099-12-31')", [org, text]) },
  { label: "Invoicing", path: "/invoices", press: "Email selected", add: (org, text) => run("insert into public.invoices (organization_id, invoice_ref, customer, description, quantity, unit_price, subtotal, vat, total, status, sent_date, due_date, invoice_date) values ($1, $2, 'Bolt and Co', 'Brackets', 1, 100, 100, 20, 120, 'sent', now(), '2099-12-31', now()::date)", [org, text]) },
  { label: "Job Board", path: "/jobs", press: "Print Workshop Pack", add: (org, text) => run("insert into public.jobs (organization_id, job_no, customer, description, quantity_required, stage, status) values ($1, $2, 'Bolt and Co', 'Brackets', 5, 'not_started', 'not_started')", [org, text]) },
  { label: "Machine Schedule", path: "/schedule", press: "Edit", add: (org, text) => run("insert into public.machines (organization_id, name, hours_per_day, active) values ($1, $2, 8, true)", [org, text]) },
  { label: "Needs Approval", path: "/approval", press: "Approve and send", add: (org, text) => run("insert into public.email_history (organization_id, to_email, to_name, subject, body, status, related_to_type, drafted_at) values ($1, 'c@example.test', 'Bolt and Co', $2, 'Hello', 'drafted', 'general', now())", [org, text]) },
];

test("20 minutes later the page is there at once, can't be pressed until it is fresh, and then can", async ({ page }) => {
  test.setTimeout(180_000);
  const id = randomUUID().slice(0, 6);
  const solo = await createSoloTenant(world().runId, `back-${id}`);
  const before = (tab: Tab) => `B4-${tab.label.slice(0, 3).toUpperCase()}-${id}`;
  const after = (tab: Tab) => `AF-${tab.label.slice(0, 3).toUpperCase()}-${id}`;
  for (const tab of TABS) await tab.add(solo.id, before(tab));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install();
  await signIn(page, solo.admin);
  const main = page.locator("main");
  const open = (label: string) => page.locator("aside").getByRole("navigation").getByRole("link", { name: new RegExp(`^${label}( \\d+)?$`) }).click();
  for (const tab of TABS) {
    await open(tab.label);
    await expect(main.getByText(before(tab)).first(), tab.label).toBeVisible({ timeout: 30_000 });
    await expect(main.locator("[inert]"), tab.label).toHaveCount(0);
  }
  await open("Suppliers");
  await expect(page).toHaveURL(/\/suppliers$/);
  await page.clock.fastForward(20 * 60_000);
  for (const tab of TABS) await tab.add(solo.id, after(tab));

  // The database now answers only when it is let go.
  let held: Route[] | null = null;
  await page.route("**/rest/v1/**", async (route) => { if (held && route.request().method() === "GET") held.push(route); else await route.continue().catch(() => undefined); });
  for (const tab of TABS) {
    held = [];
    await open(tab.label);
    await expect(page, tab.label).toHaveURL(new RegExp(`${tab.path}$`));
    const kept = main.locator("[inert]").filter({ hasText: before(tab) });
    await expect(kept, tab.label).toBeVisible();
    await expect(main.getByText(/^Updating the (list|board)…$/), tab.label).toBeVisible();
    await expect(main.getByText(after(tab)), tab.label).toHaveCount(0);
    const press = kept.getByText(tab.press, { exact: true }).first();
    await expect(press, tab.label).toBeVisible();
    expect(await press.click({ trial: true, timeout: 1_000 }).then(() => "pressed", () => "can't be pressed"), tab.label).toBe("can't be pressed");

    const waiting = held;
    held = null;
    await Promise.all(waiting.map((route) => route.continue().catch(() => undefined)));
    await expect(main.getByText(after(tab)).first(), tab.label).toBeVisible({ timeout: 30_000 });
    await expect(main.locator("[inert]"), tab.label).toHaveCount(0);
    await main.getByText(tab.press, { exact: true }).first().click({ trial: true });
  }
});
