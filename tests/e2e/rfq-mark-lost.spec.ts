/**
 * RFQ: Mark as lost and Put back, in the real app against the test database. A new company for each test, so the counts are exact.
 * Made-up customers only. Nothing here sends an e-mail (email_history is checked).
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { adminClient, createSoloTenant } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();
let solo: Awaited<ReturnType<typeof createSoloTenant>>;

// One company per test: a sent quote (and its RFQ) can't be deleted between tests.
test.beforeEach(async () => {
  solo = await createSoloTenant(w.runId, `rfqlost-${randomUUID().slice(0, 6)}`);
});

const add = async (customer: string, description: string, status: string | null = "new") => {
  const { data, error } = await adminClient().from("rfqs").insert({ organization_id: solo.id, customer, description, status }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
};
const statusOf = async (id: string) => (await adminClient().from("rfqs").select("status").eq("id", id).single()).data!.status;
const card = (page: Page, customer: string) => page.locator('[data-slot="card"]', { hasText: customer });
const show = (page: Page, name: string) => page.getByRole("group", { name: "Show" }).getByRole("button", { name });
const confirmation = (page: Page, customer: string) => page.getByRole("dialog", { name: "Mark this RFQ as lost?" }).filter({ hasText: customer });
const open = async (page: Page) => {
  await page.goto("/rfq");
  await expect(show(page, "Outstanding (")).toBeVisible();
};

for (const width of [1280, 390]) {
  test(`mark as lost, see it under Lost and All, put it back (${width} wide)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const id = await add("Fenwick Pumps", "Impeller housings, 40 off");
    await add("Oakridge Tooling", "Drill jigs, 6 off", "ready");
    await signIn(page, solo.admin);
    await open(page);
    await expect(show(page, "Outstanding (2)")).toBeVisible();

    await card(page, "Fenwick Pumps").getByRole("button", { name: "Mark as lost" }).click();
    const dialog = confirmation(page, "Fenwick Pumps");
    await expect(dialog).toContainText("Impeller housings, 40 off");
    await expect(dialog).toContainText("No e-mail is sent");
    expect(await statusOf(id)).toBe("new"); // nothing until it is confirmed
    await dialog.getByRole("button", { name: "Mark as lost" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Fenwick Pumps: marked as lost.")).toBeVisible();

    await expect(card(page, "Fenwick Pumps")).toHaveCount(0);
    await expect(card(page, "Oakridge Tooling")).toBeVisible();
    await expect(show(page, "Outstanding (1)")).toBeVisible();
    expect(await statusOf(id)).toBe("lost");

    await page.reload();
    await show(page, "Lost (1)").click();
    await expect(card(page, "Fenwick Pumps").locator('[data-rfq-field="stage"]')).toHaveText("Lost");
    await expect(card(page, "Fenwick Pumps").locator('[data-rfq-field="status"]')).toHaveCount(0);
    await expect(card(page, "Fenwick Pumps").getByRole("button", { name: "Mark as lost" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await show(page, "All").click();
    await expect(card(page, "Fenwick Pumps")).toBeVisible();

    await card(page, "Fenwick Pumps").getByRole("button", { name: "Put back" }).click();
    await expect(page.getByText("Fenwick Pumps: put back.")).toBeVisible();
    await expect(show(page, "Lost (0)")).toBeVisible();
    await show(page, "Outstanding (2)").click();
    await expect(card(page, "Fenwick Pumps").locator('[data-rfq-field="status"]')).toHaveText("New");
    expect(await statusOf(id)).toBe("new");
    const { count } = await adminClient().from("email_history").select("id", { count: "exact", head: true }).eq("organization_id", solo.id);
    expect(count).toBe(0);
  });
}

test("Cancel and Escape change nothing", async ({ page }) => {
  const id = await add("Fenwick Pumps", "Impeller housings", "clarification");
  await signIn(page, solo.admin);
  await open(page);
  for (const leave of [(p: Page) => confirmation(p, "Fenwick Pumps").getByRole("button", { name: "Cancel" }).click(), (p: Page) => p.keyboard.press("Escape")]) {
    await card(page, "Fenwick Pumps").getByRole("button", { name: "Mark as lost" }).click();
    await expect(confirmation(page, "Fenwick Pumps")).toBeVisible();
    await leave(page);
    await expect(confirmation(page, "Fenwick Pumps")).toBeHidden();
    await expect(show(page, "Outstanding (1)")).toBeVisible();
    expect(await statusOf(id)).toBe("clarification");
  }
});

test("an RFQ with a quote has neither button; a lost one quoted later is Quoted", async ({ page }) => {
  const db = adminClient();
  const quoted = await add("Oakridge Tooling", "Drill jigs", "ready");
  const later = await add("Fenwick Pumps", "Impeller housings", "lost");
  for (const [rfq_id, customer, ref] of [[quoted, "Oakridge Tooling", "A"], [later, "Fenwick Pumps", "B"]]) {
    expect((await db.from("quotes").insert({ organization_id: solo.id, quote_ref: `QUO-L${ref}-${w.runId}`, customer, total_value: 10, status: "sent", rfq_id })).error).toBeNull();
  }
  await signIn(page, solo.admin);
  await open(page);
  await show(page, "Quoted (2)").click();
  for (const customer of ["Oakridge Tooling", "Fenwick Pumps"]) {
    await expect(card(page, customer)).toContainText("Quoted, awaiting reply");
    await expect(card(page, customer).getByRole("button", { name: /Mark as lost|Put back/ })).toHaveCount(0);
  }
});

test("a row changed by someone else since the list loaded is not saved over, and the page says so", async ({ page }) => {
  const id = await add("Fenwick Pumps", "Impeller housings");
  await signIn(page, solo.admin);
  await open(page);
  await card(page, "Fenwick Pumps").getByRole("button", { name: "Mark as lost" }).click();
  // A signed-in colleague's change moves updated_at (037); the test's service client is exempt from that, so it sets it itself.
  await adminClient().from("rfqs").update({ description: "Impeller housings, now 80 off", updated_at: new Date().toISOString() }).eq("id", id);
  await confirmation(page, "Fenwick Pumps").getByRole("button", { name: "Mark as lost" }).click();
  await expect(page.getByText(/^Not saved\. This RFQ was changed/)).toBeVisible();
  expect(await statusOf(id)).toBe("new");
  // The list was read again: it shows the change, and marking it now works.
  await expect(card(page, "Fenwick Pumps")).toContainText("now 80 off");
  await card(page, "Fenwick Pumps").getByRole("button", { name: "Mark as lost" }).click();
  await confirmation(page, "Fenwick Pumps").getByRole("button", { name: "Mark as lost" }).click();
  await expect(card(page, "Fenwick Pumps")).toHaveCount(0);
  expect(await statusOf(id)).toBe("lost");
});

test("an RFQ with a blank status (shown as New) can be marked as lost", async ({ page }) => {
  const id = await add("Fenwick Pumps", "Impeller housings", null);
  await signIn(page, solo.admin);
  await open(page);
  await card(page, "Fenwick Pumps").getByRole("button", { name: "Mark as lost" }).click();
  await confirmation(page, "Fenwick Pumps").getByRole("button", { name: "Mark as lost" }).click();
  await expect(show(page, "Lost (1)")).toBeVisible();
  expect(await statusOf(id)).toBe("lost");
});

test("the dashboard's count of enquiries to quote leaves lost RFQs out, as the RFQ page does", async ({ page }) => {
  await add("Oakridge Tooling", "Drill jigs", "ready");
  await add("Fenwick Pumps", "Impeller housings", "lost");
  await signIn(page, solo.admin);
  await expect(page.getByTestId("leak-count-rfqs-to-quote")).toHaveText("1");
  await expect(page.getByTestId("leak-rfqs-to-quote")).toContainText("RFQs with no quote yet");
});
