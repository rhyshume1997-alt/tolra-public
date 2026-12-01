/**
 * Settings > Costing, stage A2 (per-supplier bought-in percent, per-customer markup, company-wide fallback), behind pricing-costs:on and the one designated person.
 * The CI database has no p176 tables (a proposal, rehearsed on scratch only), so every costing and rates request is answered from the browser (page.route) with
 * made-up example data. Proves: nobody but the confirmed designated person gets the editors; every box starts EMPTY with an "Enter ..." hint; the save sends only what
 * changed in one call; a markup outside 15 to 200 is refused on screen with no request; more than 50 suppliers shows "Showing the first 50"; a real load error shows
 * an error with Try again (never an empty list); a missing table reads "not available yet"; no sideways scroll at 360/390/768/1024.
 * Own company per test group (createSoloTenant); the marker is cleared in afterAll. Selectors are scoped to the section or row.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { PRICING_COSTS_ON_MARKER } from "@/lib/costing/costing-switch";

import { createSoloTenant, withDb } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();
let solo: Awaited<ReturnType<typeof createSoloTenant>>;

async function setMarker(on: boolean) {
  await withDb(async (db) => {
    const done = await db.query(
      "update public.organization_settings set hidden_nav = case when $2 then array_append(array_remove(hidden_nav, $3), $3) else array_remove(hidden_nav, $3) end where organization_id = $1",
      [solo.id, on, PRICING_COSTS_ON_MARKER],
    );
    expect(done.rowCount).toBe(1);
  });
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { solo = await createSoloTenant(w.runId, `rates-${randomUUID().slice(0, 6)}`, undefined, { salesOrders: false }); });
test.afterAll(async () => { if (solo) await setMarker(false); });

async function noSideways(page: Page) {
  for (const width of [360, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(wide, `sideways scroll at ${width}`).toBe(false);
  }
}

const party = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: randomUUID(), name: `${prefix} ${String(i + 1).padStart(3, "0")}` }));

/** Answers the costing figures, the designation and the rates from the browser. `designated` = this admin is the one who can see profit. */
async function mockCosting(page: Page, opts: { designated: boolean; suppliers?: { id: string; name: string }[]; customers?: { id: string; name: string }[]; settings?: () => unknown; saved?: { body: unknown } }) {
  const suppliers = opts.suppliers ?? party("Example supplier", 2);
  const customers = opts.customers ?? party("Example customer", 2);
  await page.route(/\/rest\/v1\/company_pricing_costs/, (route) => route.fulfill({ json: opts.designated ? [{ version: 1, men: null, hours_per_week: null, weeks_per_year: null, hourly_cost: null, yearly_target: null, profit_target_pct: null, running_costs: [] }] : [] }));
  await page.route(/\/rest\/v1\/rpc\/pricing_costs_overview/, (route) => route.fulfill({ json: { viewer: { id: opts.designated ? solo.admin.id : randomUUID(), name: "Example admin" }, candidates: [{ id: solo.admin.id, name: "Example admin" }] } }));
  await page.route(/\/rest\/v1\/suppliers\?.*select=id%2Cname/, (route) => route.fulfill({ json: suppliers.slice(0, route.request().url().includes("limit=") ? Number(new URL(route.request().url()).searchParams.get("limit")) : suppliers.length) }));
  await page.route(/\/rest\/v1\/customers\?.*select=id%2Cname/, (route) => route.fulfill({ json: customers.slice(0, Number(new URL(route.request().url()).searchParams.get("limit") ?? customers.length)) }));
  await page.route(/\/rest\/v1\/company_pricing_rate_settings/, (route) => (opts.settings ? route.fulfill(opts.settings() as never) : route.fulfill({ json: [] })));
  await page.route(/\/rest\/v1\/supplier_bought_in_rates/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/rest\/v1\/customer_markup_rates/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/rest\/v1\/rpc\/save_pricing_rates/, (route) => { if (opts.saved) opts.saved.body = route.request().postDataJSON(); return route.fulfill({ json: { version: 1 } }); });
  return { suppliers, customers };
}

test("designated person: empty boxes with Enter hints, one save with only what changed, and no sideways scroll", async ({ page }) => {
  await setMarker(true);
  const saved: { body: unknown } = { body: null };
  const { suppliers, customers } = await mockCosting(page, { designated: true, saved });
  await signIn(page, solo.admin);
  await page.goto("/settings");
  const editor = page.getByTestId("rates-editor");
  await expect(editor).toBeVisible({ timeout: 30_000 });
  const fallback = page.getByTestId("rates-fallback");
  await expect(fallback.getByLabel("Company-wide bought-in percent (%)")).toHaveValue("");
  await expect(fallback.getByLabel("Company-wide bought-in percent (%)")).toHaveAttribute("placeholder", "Enter percent");
  const supplierRows = page.getByTestId("rates-suppliers").getByTestId("rate-row");
  await expect(supplierRows).toHaveCount(2);
  const first = supplierRows.first().getByRole("textbox");
  await expect(first).toHaveValue("");
  await expect(first).toHaveAttribute("placeholder", "Enter bought-in %");
  const customerRow = page.getByTestId("rates-customers").getByTestId("rate-row").first();
  await expect(customerRow.getByRole("textbox")).toHaveAttribute("placeholder", "Enter markup %");
  // A markup outside 15 to 200 is refused on screen, and nothing is sent.
  await customerRow.getByRole("textbox").fill("201");
  await editor.getByRole("button", { name: "Save rates" }).click();
  await expect(customerRow).toContainText("can't be more than 200");
  expect(saved.body).toBeNull();
  await customerRow.getByRole("textbox").fill("25");
  await supplierRows.first().getByRole("textbox").fill("18");
  await fallback.getByLabel("Company-wide bought-in percent (%)").fill("12.5");
  await editor.getByRole("button", { name: "Save rates" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => saved.body).toEqual({
    p_base_version: 0,
    p_values: { fallbackBoughtInPct: 12.5, suppliers: [{ id: suppliers[0].id, pct: 18 }], customers: [{ id: customers[0].id, pct: 25 }] },
  });
  await noSideways(page);
});

test("an admin who is not the designated person: no rate editors and no rates request", async ({ page }) => {
  await setMarker(true);
  const seen: string[] = [];
  page.on("request", (r) => { if (/\/rest\/v1\/(company_pricing_rate_settings|supplier_bought_in_rates|customer_markup_rates)/.test(r.url())) seen.push(r.url()); });
  await mockCosting(page, { designated: false });
  await signIn(page, solo.admin);
  await page.goto("/settings");
  await expect(page.getByTestId("costing-hidden")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("rates-editor")).toHaveCount(0);
  expect(seen).toEqual([]);
});

test("more than 50 suppliers: shows the first 50 with a search hint, never silently cut", async ({ page }) => {
  await setMarker(true);
  await mockCosting(page, { designated: true, suppliers: party("Example supplier", 80) });
  await signIn(page, solo.admin);
  await page.goto("/settings");
  const section = page.getByTestId("rates-suppliers");
  await expect(section.getByTestId("rate-row")).toHaveCount(50, { timeout: 30_000 });
  await expect(page.getByTestId("rates-suppliers-more")).toContainText("Showing the first 50. Search by name to find others.");
  await section.getByRole("button", { name: "Show more" }).click();
  await expect(section.getByTestId("rate-row")).toHaveCount(80);
  await expect(page.getByTestId("rates-suppliers-more")).toHaveCount(0);
});

test("a real load error shows an error with Try again, not an empty list; a missing table reads not available yet", async ({ page }) => {
  await setMarker(true);
  let fail = true;
  await mockCosting(page, { designated: true, settings: () => (fail ? { status: 500, json: { code: "57014", message: "canceling statement due to statement timeout" } } : { json: [] }) });
  await signIn(page, solo.admin);
  await page.goto("/settings");
  const card = page.getByTestId("pricing-costs-card");
  await expect(card.getByText("Rates didn't load")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("rates-editor")).toHaveCount(0);
  fail = false;
  await card.getByRole("button", { name: "Try again" }).last().click();
  await expect(page.getByTestId("rates-editor")).toBeVisible();
  await noSideways(page);
});

test("p176 not applied: the figures still work and the rates say not available yet", async ({ page }) => {
  await setMarker(true);
  await mockCosting(page, { designated: true, settings: () => ({ status: 404, json: { code: "PGRST205", message: "Could not find the table 'public.company_pricing_rate_settings' in the schema cache" } }) });
  await signIn(page, solo.admin);
  await page.goto("/settings");
  await expect(page.getByTestId("rates-not-available")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("costing-figures")).toBeVisible();
});
