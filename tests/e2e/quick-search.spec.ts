/**
 * BOUNDARY (module 7, Shell: quick search in a real browser). Inputs: the synthetic companies, with rows made here.
 * Outputs: Ctrl+K from a page, the keyboard, the jump to the record, another company's rows never shown, a phone's way
 * in, and a workshop person getting no finance results and sending no finance query.
 * Must not change: the workshop test checks the requests as well as the screen.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { adminClient, createSoloTenant } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();

async function seed() {
  const admin = adminClient();
  const id = `${w.runId.slice(0, 6)}${randomUUID().slice(0, 4)}`;
  const customer = `Quick, ${id} (Engineering) Ltd`; // a comma and brackets: they must not break the search
  const alpha = w.tenants.alpha.id;
  const quoteRef = `QUO-K${id}`;
  const invoiceRef = `INV-K${id}`;
  const jobNo = `J-K${id}`;
  const quote = { quote_ref: quoteRef, customer, total_value: 100, status: "draft", vat_enabled: false };
  expect((await admin.from("quotes").insert({ ...quote, organization_id: alpha })).error).toBeNull();
  expect((await admin.from("quotes").insert({ ...quote, organization_id: w.tenants.beta.id, quote_ref: `QUO-B${id}` })).error).toBeNull();
  expect((await admin.from("invoices").insert({ organization_id: alpha, invoice_ref: invoiceRef, customer, status: "sent", subtotal: 100, vat: 0, total: 100, vat_enabled: false, due_date: "2099-01-31" })).error).toBeNull();
  expect((await admin.from("jobs").insert({ organization_id: alpha, job_no: jobNo, customer, description: "Test bracket" })).error).toBeNull();
  return { customer, quoteRef, invoiceRef, jobNo };
}

const box = (page: Page) => page.getByTestId("quick-search-input");

/** The listener is there once the page has hydrated, which can be just after its address appears. */
async function openWithKeyboard(page: Page) {
  await expect(async () => {
    await page.keyboard.press("Control+k");
    await expect(box(page)).toBeFocused({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}

test("office: Ctrl+K, search a customer, move with the arrows and open the quote", async ({ page }) => {
  const { customer, quoteRef, invoiceRef, jobNo } = await seed();
  await signIn(page, w.tenants.alpha.users.office);
  await openWithKeyboard(page);
  await page.keyboard.type(customer);
  const results = page.getByTestId("quick-search-result");
  // This company's three records only: the other company has a quote for the same customer.
  await expect(results).toHaveCount(3);
  await expect(results.nth(0)).toContainText(invoiceRef);
  await expect(results.nth(1)).toContainText(quoteRef);
  await expect(results.nth(2)).toContainText(jobNo);
  await expect(page.getByTestId("quick-search")).not.toContainText("100.00");
  await page.keyboard.press("ArrowDown");
  await expect(results.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/quotes/);
  await expect(page.getByRole("dialog", { name: new RegExp(`${quoteRef} quote details`) })).toBeVisible();
});

test("a sales order found by its number opens on the Sales Orders page", async ({ page }) => {
  const id = `${w.runId.slice(0, 6)}${randomUUID().slice(0, 4)}`;
  const soNumber = `SO-K${id}`;
  // A company of its own, with Sales Orders switched on (the fixture's default): the search only looks where the menu goes.
  const solo = await createSoloTenant(w.runId, `quick-${id}`);
  expect((await adminClient().from("sales_orders").insert({ organization_id: solo.id, so_number: soNumber, customer: "Quick Orders Ltd", status: "open", total_value: 100 })).error).toBeNull();
  await signIn(page, solo.admin);
  await openWithKeyboard(page);
  await page.keyboard.type(soNumber);
  await expect(page.getByTestId("quick-search-result")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/sales-orders/);
  await expect(page.getByRole("dialog", { name: soNumber })).toContainText("Quick Orders Ltd");
});

test("a delivery note found by its number opens that note", async ({ page }) => {
  const ref = `DN-K${randomUUID().slice(0, 8)}`;
  const made = await adminClient().from("delivery_notes").insert({ organization_id: w.tenants.alpha.id, dn_number: ref, customer: `Quick note ${ref} Ltd`, status: "pending" });
  expect(made.error).toBeNull();
  await signIn(page, w.tenants.alpha.users.office);
  await openWithKeyboard(page);
  await page.keyboard.type(ref);
  await expect(page.getByTestId("quick-search-result")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/delivery-notes$/);
  await expect(page.getByRole("dialog", { name: ref })).toBeVisible();
});

test("Escape closes it and the focus goes back to where it was", async ({ page }) => {
  await signIn(page, w.tenants.alpha.users.office);
  await openWithKeyboard(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("quick-search")).toHaveCount(0);
  const button = page.getByTestId("quick-search-button");
  await button.focus();
  await page.keyboard.press("Control+k");
  await expect(box(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
});

test("phone: the menu's Search button opens it over the page", async ({ page }) => {
  const { invoiceRef } = await seed();
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, w.tenants.alpha.users.office);
  await page.getByRole("button", { name: "Open menu" }).click();
  // By role: the wide screen's menu is on the page too, hidden, with the same button.
  await page.getByRole("button", { name: "Quick search", exact: true }).click();
  await expect(box(page)).toBeFocused();
  await box(page).fill(invoiceRef);
  await page.getByTestId("quick-search-result").click();
  await expect(page).toHaveURL(/\/invoices/);
  await expect(page.getByRole("dialog", { name: /invoice details/ })).toContainText(invoiceRef);
});

test("workshop: finds the job, sees no finance results and sends no finance query", async ({ page }) => {
  const { customer, jobNo } = await seed();
  await signIn(page, w.tenants.alpha.users.workshop);
  await openWithKeyboard(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith("/rest/v1/") && search.includes("ilike")) asked.push(pathname.replace("/rest/v1/", ""));
  });
  await page.keyboard.type(customer);
  await expect(page.getByTestId("quick-search-result")).toHaveCount(1);
  await expect(page.getByTestId("quick-search-result")).toContainText(jobNo);
  for (const key of ["invoices", "quotes", "purchase_orders", "sales_orders"]) await expect(page.getByTestId(`quick-search-${key}`)).toHaveCount(0);
  expect(new Set(asked)).toEqual(new Set(["jobs", "delivery_notes"]));
});
