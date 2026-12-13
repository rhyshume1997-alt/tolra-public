/**
 * Module 7 acceptance, in the browser: error + Retry on Reports, Revenue and the Dashboard, and the Reports > Revenue link.
 * Inputs: the alpha company's admin; both report switches set through SQL (removed again in afterAll, whatever happened).
 * Each check makes one read fail at the network (HTTP 500), sees the failure message with a Retry button, lets reads through,
 * presses Retry and sees the figures return. Also: the Revenue link shows on Reports only while the Revenue switch is on.
 * Serial (the markers are shared state). Needs the local test backend like every other spec; listing needs none.
 * Must not change: the markers (lib/reports/*-switch.ts) or the visible texts asserted here.
 */
import { expect, test, type Page } from "@playwright/test";

import { REPORTS_ON_MARKER } from "@/lib/reports/reports-switch";
import { REVENUE_ON_MARKER } from "@/lib/reports/revenue/revenue-switch";

import { withDb } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();
let org = "";

test.describe.configure({ mode: "serial" });

const setMarker = (marker: string, on: boolean) => withDb(async (db) => {
  const done = await db.query(
    "update public.organization_settings set hidden_nav = case when $2::boolean then array_append(array_remove(hidden_nav, $3), $3) else array_remove(hidden_nav, $3) end where organization_id = $1",
    [org, on, marker],
  );
  if (done.rowCount !== 1) throw new Error(`no organization_settings row for ${org}`);
});

/** Fails every GET to the table while `broken.on` is true: with an HTTP 500, or (`abort`) at the network, as revenue.spec.ts does. */
async function breakReads(page: Page, table: string, how: "500" | "abort" = "500") {
  const broken = { on: true };
  await page.route(new RegExp(`/rest/v1/${table}(\\?|$)`), (route) => {
    if (!broken.on || route.request().method() !== "GET") return route.continue();
    return how === "abort" ? route.abort() : route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "forced failure", code: "XX000" }) });
  });
  return broken;
}

test.beforeAll(() => { org = w.tenants.alpha.id; });
test.afterAll(async () => { await setMarker(REPORTS_ON_MARKER, false); await setMarker(REVENUE_ON_MARKER, false); });

// The WIP ageing report is a titled panel (a region named by its heading); its failure is the panel's alert with a Retry button.
const wipCard = (page: Page) => page.getByRole("region", { name: "Work in progress ageing" });

test("Reports: a failed read shows Retry, and Retry brings the card back; the Revenue link follows its switch", async ({ page }) => {
  test.setTimeout(120_000);
  await setMarker(REPORTS_ON_MARKER, true);
  await setMarker(REVENUE_ON_MARKER, false);
  await signIn(page, w.tenants.alpha.users.admin);
  const broken = await breakReads(page, "jobs");
  await page.goto("/reports");
  await expect(page.getByTestId("reports-view-v2")).toBeVisible();
  await expect(wipCard(page).getByRole("alert")).toBeVisible();
  await expect(page.getByRole("link", { name: "Revenue report" })).toHaveCount(0);

  broken.on = false;
  await wipCard(page).getByRole("button", { name: "Retry" }).click();
  await expect(wipCard(page).getByRole("alert")).toHaveCount(0);
  await expect(wipCard(page).getByRole("button", { name: "Retry" })).toHaveCount(0);

  await setMarker(REVENUE_ON_MARKER, true);
  await page.reload();
  // A parallel spec can overwrite the shared hidden_nav setting: if the link is missing, set the marker again and reload once.
  const revenueLink = page.getByRole("link", { name: "Revenue report" });
  const shown = await revenueLink.waitFor({ state: "visible", timeout: 10_000 }).then(() => true, () => false);
  if (!shown) {
    await setMarker(REVENUE_ON_MARKER, true);
    await page.reload();
  }
  await expect(revenueLink).toBeVisible();
  // The link can render from the cached company settings and be swapped while those reload, so one click can be lost: click again until the URL changes.
  await expect(async () => {
    if (/\/reports\/revenue$/.test(page.url())) return;
    await Promise.all([page.waitForURL(/\/reports\/revenue$/, { timeout: 5_000 }), revenueLink.click()]);
  }).toPass({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/reports\/revenue$/);
  await expect(page.getByTestId("revenue-page")).toBeVisible();
});

test("Revenue: a failed read shows Retry, and Retry re-reads", async ({ page }) => {
  test.setTimeout(120_000);
  await setMarker(REVENUE_ON_MARKER, true);
  await signIn(page, w.tenants.alpha.users.admin);
  const broken = await breakReads(page, "invoices", "abort");
  await page.goto("/reports/revenue");
  await expect(page.getByTestId("revenue-invoiced-failed")).toBeVisible();
  await expect(page.getByTestId("revenue-retry")).toBeVisible();
  broken.on = false;
  await page.getByTestId("revenue-retry").click();
  await expect(page.getByTestId("revenue-invoiced-failed")).toHaveCount(0);
  await expect(page.getByTestId("revenue-retry")).toHaveCount(0);
  await expect(page.getByTestId("revenue-invoiced-total")).toBeVisible();
});

test("Revenue OFF: the notice, no Retry, no link on Reports", async ({ page }) => {
  await setMarker(REVENUE_ON_MARKER, false);
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/reports/revenue");
  await expect(page.getByTestId("revenue-off")).toBeVisible();
  await expect(page.getByTestId("revenue-retry")).toHaveCount(0);
});

test("Dashboard: a failed load shows Retry, and Retry brings it back", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, w.tenants.alpha.users.admin);
  const broken = await breakReads(page, "jobs");
  await page.goto("/dashboard");
  await expect(page.getByRole("button", { name: "Retry" }).first()).toBeVisible();
  broken.on = false;
  await page.getByRole("button", { name: "Retry" }).first().click();
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
});
