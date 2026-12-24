/**
 * Cancelling an order or a job, and putting it back, in the browser (components/jobs/cancel-order-dialog.tsx, lib/jobs/cancel-order.ts).
 * The order closes, the job shows Cancelled under Archived and leaves the late list; Put back returns both. A reason that can't be saved
 * changes nothing. Workshop has neither button. Rows carry the run id, so the run's own teardown removes them.
 * Must not change: the reason box, the refusal sentences and the button names asserted here.
 */
import { expect, test, type Page } from "@playwright/test";

import { adminClient } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();
const REASON = "Customer rang, they no longer need the parts";
// Set in a hook: there is no test company yet when the specs are only listed.
let org: string;
let tag: string;
test.beforeAll(() => { org = w.tenants.alpha.id; tag = w.runId.slice(0, 6); });

async function lateJob(key: string, withOrder: boolean) {
  const db = adminClient();
  const jobNo = `J-CX${key}-${tag}`;
  let order: string | null = null;
  if (withOrder) {
    const made = await db.from("sales_orders").insert({ organization_id: org, so_number: `SO-CX${key}-${tag}`, customer_po: `PO-CX${key}-${tag}`, customer: "Example Ltd", status: "converted", total_value: 500, order_date: "2026-10-01" }).select("id").single();
    if (made.error) throw new Error(made.error.message);
    order = made.data.id;
  }
  const job = await db.from("jobs").insert({ organization_id: org, job_no: jobNo, customer: "Example Ltd", description: "Bracket", stage: "material", status: "on_track", date_required: "2026-01-05", converted_from_sales_order_id: order }).select("id").single();
  if (job.error) throw new Error(job.error.message);
  if (order) {
    const linked = await db.from("sales_orders").update({ converted_to_job_id: job.data.id }).eq("id", order);
    if (linked.error) throw new Error(linked.error.message);
  }
  return { jobNo, job: job.data.id as string, order };
}
const statusOf = async (table: "jobs" | "sales_orders", id: string) => (await adminClient().from(table).select("status").eq("id", id).single()).data!.status;

/** Phone width: the board is cards there, with every control on the card itself. */
async function openBoard(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/jobs");
}
const card = (page: Page, jobNo: string) => page.locator(`[data-testid="job-card"][data-job-no="${jobNo}"]`);

test("Job Board: cancel closes the order and the job, says why it was, and Put back returns both", async ({ page }) => {
  const { jobNo, job, order } = await lateJob("1", true);
  await signIn(page, w.tenants.alpha.users.office);
  await openBoard(page);
  await card(page, jobNo).getByRole("button", { name: `Cancel order: ${jobNo}` }).click();
  const box = page.getByRole("dialog");
  await expect(box.getByText("Nothing is deleted and nothing is e-mailed.")).toBeVisible();
  const confirm = box.getByRole("button", { name: "Cancel order" });
  await expect(confirm).toBeDisabled();
  await box.getByRole("textbox").fill("too short");
  await expect(confirm).toBeDisabled();
  await box.getByRole("textbox").fill(REASON);
  await confirm.click();
  await expect(page.getByText(`Order PO-CX1-${tag} closed and ${jobNo} taken off the board.`)).toBeVisible();
  await expect(card(page, jobNo)).toHaveCount(0);
  expect([await statusOf("jobs", job), await statusOf("sales_orders", order!)]).toEqual(["cancelled", "closed"]);

  await page.getByRole("button", { name: /^Archived/ }).first().click();
  await expect(card(page, jobNo).getByTestId("job-status")).toContainText("Cancelled");
  await expect(card(page, jobNo).getByTestId("due-light")).toHaveCount(0);
  await expect(card(page, jobNo).getByRole("button", { name: "Finish", exact: true })).toHaveCount(0);
  await card(page, jobNo).getByRole("button", { name: `Put back: ${jobNo}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Put back" }).click();
  await expect(page.getByText(`Order PO-CX1-${tag} and ${jobNo} put back.`)).toBeVisible();
  expect([await statusOf("jobs", job), await statusOf("sales_orders", order!)]).toEqual(["on_track", "converted"]);
});

test("Sales Orders: a cancelled order is Closed under Done with no Convert button, and can be put back", async ({ page }) => {
  const ref = `PO-CX2-${tag}`;
  const made = await adminClient().from("sales_orders").insert({ organization_id: org, so_number: `SO-CX2-${tag}`, customer_po: ref, customer: "Example Ltd", status: "open", total_value: 100, order_date: "2026-10-01" }).select("id").single();
  expect(made.error).toBeNull();
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/sales-orders");
  const row = page.getByRole("row").filter({ hasText: ref });
  await row.getByRole("button", { name: `Cancel order: Order ${ref}` }).click();
  await page.getByRole("dialog").getByRole("textbox").fill(REASON);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel order" }).click();
  await expect(page.getByText(`Order ${ref} closed.`)).toBeVisible();
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "All", exact: true }).click();
  await expect(row.getByRole("button", { name: "Convert to Job" })).toHaveCount(0);
  await row.getByRole("button", { name: `Put back: Order ${ref}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Put back" }).click();
  await expect(row.getByRole("button", { name: "Convert to Job" })).toBeVisible();
  expect(await statusOf("sales_orders", made.data!.id)).toBe("open");
});

test("Sales Orders: a tab opened before the cancel can neither convert nor despatch the order", async ({ page }) => {
  const orders: string[] = [];
  for (const key of ["5", "6"]) {
    const made = await adminClient().from("sales_orders").insert({ organization_id: org, so_number: `SO-CX${key}-${tag}`, customer_po: `PO-CX${key}-${tag}`, customer: "Example Ltd", status: "open", total_value: 100, order_date: "2026-10-01" }).select("id").single();
    expect(made.error).toBeNull();
    orders.push(made.data!.id);
  }
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/sales-orders");
  const row = (key: string) => page.getByRole("row").filter({ hasText: `PO-CX${key}-${tag}` });
  await expect(row("5")).toBeVisible();
  expect((await adminClient().from("sales_orders").update({ status: "closed" }).eq("id", orders[0])).error).toBeNull();
  await row("5").getByRole("button", { name: "Convert to Job" }).click();
  await expect(page.getByText("This order was cancelled or closed since you opened the list, so no job was made.")).toBeVisible();
  await expect(row("5")).toHaveCount(0);
  await expect(row("6")).toBeVisible();
  expect((await adminClient().from("sales_orders").update({ status: "closed" }).eq("id", orders[1])).error).toBeNull();
  await row("6").getByRole("button", { name: "Despatch" }).click();
  await page.getByRole("button", { name: "Mark despatched" }).click();
  await expect(page.getByText(`PO-CX6-${tag} wasn't marked as despatched, because it was cancelled, closed or changed since you opened the list.`)).toBeVisible();
  expect([await statusOf("sales_orders", orders[0]), await statusOf("sales_orders", orders[1])]).toEqual(["closed", "closed"]);
  const { data: jobs } = await adminClient().from("jobs").select("id").in("converted_from_sales_order_id", orders);
  expect(jobs).toEqual([]);
});

test("a job finished after it was cancelled says it needs Put back, and stops saying it afterwards", async ({ page }) => {
  const { jobNo, job } = await lateJob("7", false);
  const late = await adminClient().from("jobs").update({ status: "cancelled", stage: "inspection", started_at: "2026-10-01T08:00:00Z", finished_at: "2026-10-02T08:00:00Z" }).eq("id", job);
  expect(late.error).toBeNull();
  await signIn(page, w.tenants.alpha.users.office);
  await openBoard(page);
  await expect(card(page, jobNo).getByTestId("cancel-note")).toHaveText("Finished after it was cancelled: the office needs to press Put back");
  await card(page, jobNo).getByRole("button", { name: `Put back: ${jobNo}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Put back" }).click();
  await expect(card(page, jobNo).getByTestId("cancel-note")).toHaveCount(0);
  await expect(card(page, jobNo)).toBeVisible();
});

test("when the reason can't be saved nothing changes, and the box says so", async ({ page }) => {
  const { jobNo, job } = await lateJob("3", false);
  await signIn(page, w.tenants.alpha.users.admin);
  await openBoard(page);
  // The page's own fetch answers, not page.route: once (CI run 51588709069) the request never reached the route, so the reason was really saved and the job was rightly cancelled.
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => (String(input) === "/api/audit" ? new Response("{}", { status: 500 }) : real(input, init));
  });
  await card(page, jobNo).getByRole("button", { name: `Cancel job: ${jobNo}` }).click();
  await page.getByRole("dialog").getByRole("textbox").fill(REASON);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel job" }).click();
  await expect(page.getByText("The reason couldn't be saved, so nothing was changed.")).toBeVisible();
  expect(await statusOf("jobs", job)).toBe("on_track");
});

test("the workshop sees neither button", async ({ page }) => {
  const { jobNo } = await lateJob("4", false);
  await signIn(page, w.tenants.alpha.users.workshop);
  await openBoard(page);
  await expect(card(page, jobNo)).toBeVisible();
  await expect(page.getByTestId("cancel-order")).toHaveCount(0);
  await expect(page.getByTestId("put-back")).toHaveCount(0);
});
