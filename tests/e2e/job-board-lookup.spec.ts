/**
 * Finding jobs on the Job Board by customer and by due date. What an office user does:
 *   1. Picks the customer: only their open jobs are listed, however the name was typed on the job.
 *   2. Picks a due date from and to: only jobs due on those days stay, both days included, the same in the List, Table and Cards. A ticked job this
 *      hides is unticked, so nothing hidden is acted on, and the board says how many jobs with no due date are left out.
 *   3. If nothing matches, "Show all" looks in Complete too. Clear brings every job back.
 *   4. On a phone the same boxes fit the screen: nothing scrolls sideways.
 * Synthetic data only (tenant alpha), removed at the end.
 */
import { type Page, expect, test } from "@playwright/test";

import { adminClient } from "../support/fixtures";
import { VIEWPORTS, deviceContext } from "../support/ui-pr1-screenshots";
import { signIn, world } from "./helpers";

const w = world();
// Filled in before the tests: the run's id isn't known while the tests are only being listed.
let NAME = "";
const J = { april: "APR", may: "MAY", none: "NONE", done: "DONE", other: "OTH" };

test.beforeAll(async () => {
  // A fresh name per worker start: a retried worker makes its jobs again.
  const tag = `${w.runId}-${Date.now().toString(36)}`;
  NAME = `Job Lookup Engineering and Fabrication ${tag}`;
  Object.assign(J, { april: `J-LK-APR-${tag}`, may: `J-LK-MAY-${tag}`, none: `J-LK-NONE-${tag}`, done: `J-LK-DONE-${tag}`, other: `J-LK-OTH-${tag}` });
  const seed = async (job_no: string, customer: string, day: string | null, extra: Record<string, unknown> = {}) =>
    expect((await adminClient().from("jobs").insert({ organization_id: w.tenants.alpha.id, job_no, customer, description: "Brackets", due_date: day, date_required: day, ...extra })).error, job_no).toBeNull();
  await seed(J.april, NAME, "2098-04-30");
  await seed(J.may, ` ${NAME.toUpperCase()} `, "2098-05-01");
  await seed(J.none, NAME, null);
  await seed(J.done, NAME, "2098-09-08", { stage: "complete", started_at: "2026-10-01T08:00:00Z", finished_at: "2026-10-02T08:00:00Z", inspected_at: new Date().toISOString() });
  await seed(J.other, `${NAME} Other`, "2098-04-30");
});
test.afterAll(async () => { await adminClient().from("jobs").delete().eq("organization_id", w.tenants.alpha.id).in("job_no", Object.values(J)); });

const customer = (page: Page) => page.getByTestId("job-lookup").getByRole("combobox", { name: "Customer", exact: true });
const tickBox = (page: Page, no: string) => page.getByRole("checkbox", { name: `Select ${no}`, exact: true });
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("find jobs by customer and due date in the List, Table and Cards; hidden ticks are dropped; no bulk Start", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/jobs");
  const views = page.getByRole("group", { name: "View" });
  const bar = page.getByTestId("selection-bar");
  await customer(page).selectOption(NAME.toLowerCase());

  for (const view of ["List", "Table", "Cards"]) {
    await views.getByRole("button", { name: view, exact: true }).click();
    for (const no of [J.april, J.may, J.none]) await expect(tickBox(page, no), `${view}: ${no}`).toBeVisible();
    await expect(page.getByTestId("selection-summary")).toHaveText("0 selected of 3 filtered jobs.");
    for (const no of [J.april, J.may]) await tickBox(page, no).check();
    await page.getByLabel("Due date from").fill("2098-04-01");
    await page.getByLabel("Due date to").fill("2098-04-30");
    await expect(page.getByTestId("selection-summary")).toHaveText("1 selected of 1 filtered job.");
    await expect(tickBox(page, J.april)).toBeChecked();
    await expect(tickBox(page, J.may)).toHaveCount(0);
    await expect(page.getByTestId("job-lookup-undated")).toHaveText("1 job with no due date isn't shown while dates are picked.");
    await expect(bar.getByRole("button", { name: "Finish Selected (1)" })).toBeVisible();
    await expect(bar.getByRole("button", { name: /^Start/ })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`job-lookup-${view}.png`) });
    expect(await sideways(page), view).toBeLessThanOrEqual(1);
    await bar.getByRole("button", { name: "Clear selection" }).click();
    await page.getByLabel("Due date from").fill("");
    await page.getByLabel("Due date to").fill("");
  }

  // A complete job isn't under Open: Show all finds it without picking the customer and dates again.
  await page.getByLabel("Due date from").fill("2098-09-01");
  await page.getByLabel("Due date to").fill("2098-09-30");
  await expect(page.getByTestId("job-lookup-nothing")).toContainText("1 job elsewhere on the board.");
  await page.getByTestId("job-lookup").getByRole("button", { name: "Show all", exact: true }).click();
  await expect(tickBox(page, J.done)).toBeVisible();

  await page.getByRole("button", { name: "Clear customer and dates" }).click();
  await expect(customer(page)).toHaveValue("");
  await expect(tickBox(page, J.other)).toBeVisible();
});

test("on a phone 390 wide the boxes fit, are big enough to press, and nothing scrolls sideways", async ({ browser }, testInfo) => {
  const context = await deviceContext(browser, VIEWPORTS[0], String(testInfo.project.use.baseURL));
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, w.tenants.alpha.users.workshop);
  await page.goto("/jobs");
  await customer(page).selectOption(NAME.toLowerCase());
  await page.getByLabel("Due date from").fill("2098-05-01");
  await page.getByLabel("Due date to").fill("2098-05-01");
  await expect(page.locator(`[data-testid="job-card"][data-job-no="${J.may}"]`)).toBeVisible();
  await expect(page.getByTestId("selection-summary")).toHaveText("0 selected of 1 filtered job.");
  for (const control of [customer(page), page.getByLabel("Due date from"), page.getByLabel("Due date to"), page.getByRole("button", { name: "Clear customer and dates" })]) {
    const box = (await control.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(43.5);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  await page.screenshot({ path: testInfo.outputPath("job-lookup-phone.png") });
  expect(await sideways(page)).toBeLessThanOrEqual(1);
  await context.close();
});
