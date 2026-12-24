/**
 * Customers with one name: a second one can't be typed (Customers, the picker on a new sales order), and an admin joins two that are already
 * saved (proposal p202, shown only on a stack that has it). Without p202 the page is as it was. Made-up names only; nothing is sent.
 */
import { expect, test } from "@playwright/test";

import { adminClient } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();
// Read in a hook, not at import: the test companies exist only once the run has started, and the suite is also listed without them.
let org: string;
let tag: string;
test.beforeAll(() => { org = w.tenants.alpha.id; tag = w.runId.slice(0, 8); });
const joinIsThere = async () => (await adminClient().rpc("join_duplicate_customer", { p_keep: null, p_duplicate: null, p_reason: null })).error?.code !== "PGRST202";
const rowsNamed = async (name: string) => (await adminClient().from("customers").select("id, name").eq("organization_id", org).ilike("name", name)).data ?? [];

test("a customer that is already saved can't be added again, on Customers or from a new sales order; an archived one says where it is", async ({ page }) => {
  const admin = adminClient();
  const [name, archived] = [`Join Known ${tag} Ltd`, `Join Archived ${tag} Ltd`];
  const { data, error } = await admin.from("customers").insert([{ organization_id: org, name }, { organization_id: org, name: archived }]).select("id, name");
  expect(error).toBeNull();
  expect((await admin.from("record_archive_state").insert({ organization_id: org, record_table: "customers", record_id: data!.find((c) => c.name === archived)!.id, state: "archived" })).error).toBeNull();
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/customers");
  await page.getByRole("button", { name: /Add customer|New customer/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add customer" });
  await dialog.locator("input[name=name]").fill(` ${name.toUpperCase()} `);
  await dialog.getByRole("button", { name: "Save Customer" }).click();
  await expect(page.getByText(`You already have a customer called ${name}. Open that one instead.`)).toBeVisible();
  await dialog.locator("input[name=name]").fill(archived);
  await dialog.getByRole("button", { name: "Save Customer" }).click();
  await expect(page.getByText(`You already have a customer called ${archived}, but it is archived.`)).toBeVisible();
  await expect(dialog).toBeVisible();

  await page.goto("/sales-orders");
  await page.getByRole("button", { name: /New sales order/ }).first().click();
  await page.getByRole("dialog", { name: "New Sales Order" }).locator("select[name=customer]").selectOption({ label: "+ Add new customer" });
  const add = page.getByRole("dialog", { name: "Add new customer" });
  await add.locator("input[name=name]").fill(name.toLowerCase());
  await add.getByRole("button", { name: "Add customer" }).click();
  await expect(page.getByText(`You already have a customer called ${name}.`)).toBeVisible();
  expect(await rowsNamed(name)).toHaveLength(1);
  expect(await rowsNamed(archived)).toHaveLength(1);
});

test("without the database function the page shows no line and no button", async ({ page }) => {
  const name = `Join Hidden ${tag} Ltd`;
  expect((await adminClient().from("customers").insert([{ organization_id: org, name }, { organization_id: org, name }])).error).toBeNull();
  await page.route("**/rest/v1/rpc/join_duplicate_customer", (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ code: "PGRST202", message: "Could not find the function", details: null, hint: null }) }));
  await signIn(page, w.tenants.alpha.users.admin);
  const asked = page.waitForResponse("**/rest/v1/rpc/join_duplicate_customer");
  await page.goto("/customers");
  await asked;
  await expect(page.getByRole("rowheader", { name })).toHaveCount(2);
  await expect(page.getByTestId("customer-duplicate")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Join duplicates" })).toHaveCount(0);
});

test("an admin joins two records: the orders and the email address move, the other is renamed and archived; the office only sees the line", async ({ page }) => {
  test.skip(!(await joinIsThere()), "this stack doesn't have p202 applied");
  const admin = adminClient();
  const name = `Join Twice ${tag} Ltd`;
  const { data, error } = await admin.from("customers").insert([{ organization_id: org, name, phone: "01224 000000" }, { organization_id: org, name, email: "first@acme.example" }]).select("id, email");
  expect(error).toBeNull();
  const [keep, other] = [data!.find((c) => !c.email)!.id as string, data!.find((c) => c.email)!.id as string];
  expect((await admin.from("sales_orders").insert({ organization_id: org, so_number: `SO-JOIN-${tag}`, customer: name, customer_id: other, status: "open" })).error).toBeNull();

  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/customers");
  await expect(page.getByRole("row").filter({ hasText: name }).first()).toContainText("Two records have this name. Ask an admin to join them");
  await expect(page.getByRole("button", { name: "Join duplicates" })).toHaveCount(0);

  await page.context().clearCookies();
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/customers");
  await page.getByRole("row").filter({ hasText: name }).first().getByRole("button", { name: "Join duplicates" }).click();
  const dialog = page.getByRole("dialog", { name: `Join two records for ${name}?` });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Join records" })).toBeDisabled();
  await dialog.getByTestId("join-record").filter({ hasText: "01224 000000" }).getByRole("radio").check();
  await dialog.locator("textarea[name=join_reason]").fill("Typed in twice");
  await dialog.getByRole("button", { name: "Join records" }).click();
  await expect(page.getByText(`${name} joined. The other record is archived as '${name} (joined)'.`)).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("row").filter({ hasText: name })).toHaveCount(1);
  await expect(page.getByRole("row").filter({ hasText: name }).getByTestId("customer-duplicate")).toHaveCount(0);

  expect((await admin.from("customers").select("name, email, phone").eq("id", keep).single()).data).toEqual({ name, email: "first@acme.example", phone: "01224 000000" });
  expect((await admin.from("customers").select("name, email").eq("id", other).single()).data).toEqual({ name: `${name} (joined)`, email: null });
  expect((await admin.from("sales_orders").select("customer, customer_id").eq("so_number", `SO-JOIN-${tag}`).eq("organization_id", org).single()).data).toEqual({ customer: name, customer_id: keep });
  await page.getByRole("button", { name: /^Archived \(/ }).click();
  await expect(page.getByRole("rowheader", { name: `${name} (joined)` })).toBeVisible();
});
