/**
 * Emailing several invoices to one customer at once, and marking several as sent (module 4, Invoices). What an office user does:
 *   1. Opens Invoices and picks the customer in the Customer box (and, to look back, the invoice dates): only those invoices are listed, each with its
 *      date, newest first.
 *   2. Ticks some of them and sees them added up. Presses "Email selected": the box shows the customer's address, a message with each price and the
 *      total, and every PDF that goes. Nothing has gone yet.
 *   3. Presses Send. The customer gets ONE e-mail with each invoice as its own PDF, and those invoices (no others) show as sent.
 *   4. For invoices that went another way: ticks them, presses "Mark as sent" and confirms. They show as sent and nobody is e-mailed.
 * The browser suite's server sends through the local mock provider, which records what would have gone. Synthetic data only (tenant alpha).
 */
import { expect, test, type Page } from "@playwright/test";

import type { RecordedEmail } from "../support/mock-providers";
import { adminClient } from "../support/fixtures";
import { BOX_SENT_MATCH, signIn, world } from "./helpers";
import { E2E_MOCK_PORT } from "./paths";

const w = world();
type Seeded = { id: string; ref: string; total: number };

const sentTo = async (address: string) =>
  ((await (await fetch(`http://127.0.0.1:${E2E_MOCK_PORT}/__emails`)).json()) as RecordedEmail[]).filter((email) => JSON.stringify(email.body).includes(address));

/** A customer with an address on file and one issued invoice for each net price. */
async function customerWithInvoices(label: string, prices: number[], { refs, dates, dueDate = "2099-01-31" }: { refs?: string; dates?: string[]; dueDate?: string } = {}) {
  const org = w.tenants.alpha.id;
  const name = `Several ${label} ${w.runId} Ltd`;
  const email = `several.${label.toLowerCase()}.${w.runId}@example.test`;
  const service = adminClient();
  expect((await service.from("customers").insert({ organization_id: org, name, email })).error).toBeNull();
  const invoices: Seeded[] = [];
  for (const [index, price] of prices.entries()) {
    const ref = refs ? `${refs}${index + 1}` : `INV-SV-${label}-${w.runId}-${index + 1}`;
    const total = price * 1.2;
    const { data, error } = await service.from("invoices").insert({ organization_id: org, invoice_ref: null, customer: name, status: "draft", subtotal: price, vat: price * 0.2, total, vat_enabled: true, due_date: dueDate, ...(dates ? { invoice_date: dates[index] } : {}), description: "Bush" }).select("id").single();
    expect(error).toBeNull();
    expect((await service.from("invoice_line_items").insert({ organization_id: org, invoice_id: data!.id, position: 0, description: "Bush", quantity: 1, unit_price: price, vat_pct: 20 })).error).toBeNull();
    expect((await service.from("invoices").update({ invoice_ref: ref, status: "issued" }).eq("id", data!.id)).error).toBeNull();
    invoices.push({ id: data!.id as string, ref, total });
  }
  return { name, email, invoices };
}

async function sentDates(invoices: Seeded[]) {
  const { data, error } = await adminClient().from("invoices").select("id, sent_date").in("id", invoices.map((invoice) => invoice.id));
  expect(error).toBeNull();
  return invoices.map((invoice) => Boolean(data!.find((row) => row.id === invoice.id)?.sent_date));
}

const tick = (page: Page, ref: string) => page.getByRole("checkbox", { name: `Select ${ref}`, exact: true });
const customerBox = (page: Page) => page.getByRole("combobox", { name: "Customer", exact: true });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Selection and export" });

test("pick a customer, tick two invoices, email them once with both PDFs and the total", async ({ page }, testInfo) => {
  const ours = await customerWithInvoices("Mail", [100, 200, 50]);
  const other = await customerWithInvoices("Other", [10]);
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  await expect(tick(page, other.invoices[0].ref)).toBeVisible();

  await customerBox(page).selectOption({ label: `${ours.name} (3)` });
  await expect(tick(page, other.invoices[0].ref)).toHaveCount(0);
  for (const invoice of ours.invoices) await expect(tick(page, invoice.ref)).toBeVisible();
  await expect(toolbar(page).getByRole("button", { name: "Select all 3 filtered" })).toBeVisible();

  const [first, second, third] = ours.invoices;
  await tick(page, first.ref).check();
  await tick(page, second.ref).check();
  await expect(toolbar(page).getByRole("status")).toHaveText("2 selected of 3 filtered records, £360.00 in total");
  await page.screenshot({ path: testInfo.outputPath("ticked.png") });

  await toolbar(page).getByRole("button", { name: "Email selected" }).click();
  const box = page.getByRole("dialog", { name: "Send by e-mail" });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await expect(box.getByLabel("To", { exact: true })).toHaveValue(ours.email);
  const message = await box.getByLabel("Message").inputValue();
  expect(message).toContain("Please find attached 2 invoices");
  for (const [invoice, price] of [[first, "£120.00"], [second, "£240.00"]] as const) {
    expect(message).toMatch(new RegExp(`^${invoice.ref}, dated \\d\\d/\\d\\d/\\d{4}: ${price}, due on 31/01/2099$`, "m"));
  }
  expect(message).toContain("Total: £360.00");
  expect(message).not.toContain(third.ref);
  await expect(box.getByTestId("attached-pdfs").getByRole("listitem")).toHaveText([`invoice-${first.ref}.pdf`, `invoice-${second.ref}.pdf`]);
  await page.screenshot({ path: testInfo.outputPath("send-box.png") });
  // Making the PDFs and opening the box sends nothing.
  expect(await sentTo(ours.email)).toHaveLength(0);
  expect(await sentDates(ours.invoices)).toEqual([false, false, false]);

  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("status")).toHaveText(BOX_SENT_MATCH);
  const emails = await sentTo(ours.email);
  expect(emails).toHaveLength(1);
  const sent = emails[0].body as { subject: string; text?: string; attachments: Array<{ filename: string; content: string }> };
  expect(sent.attachments.map((file) => file.filename)).toEqual([`invoice-${first.ref}.pdf`, `invoice-${second.ref}.pdf`]);
  for (const file of sent.attachments) expect(Buffer.from(file.content, "base64").subarray(0, 5).toString()).toBe("%PDF-");
  expect(sent.attachments[0].content).not.toBe(sent.attachments[1].content);
  expect(JSON.stringify(sent)).toContain("Total: £360.00");

  await expect.poll(() => sentDates(ours.invoices)).toEqual([true, true, false]);
  expect(await sentDates(other.invoices)).toEqual([false]);
  await box.getByRole("button", { name: "Close", exact: true }).and(box.locator('[data-slot="button"]')).click();
  // The list says which ones have gone, and they are no longer ticked, so nothing goes twice by accident.
  await expect(page.getByRole("row").filter({ hasText: first.ref })).toContainText(/Sent \d\d\/\d\d\/\d{4}/);
  await expect(page.getByRole("row").filter({ hasText: third.ref })).not.toContainText(/Sent \d\d\//);
  await expect(toolbar(page).getByRole("status")).toHaveText("0 selected of 3 filtered records");
});

test("look back: the list shows each invoice's date, newest first, and only the invoices between the dates picked", async ({ page }, testInfo) => {
  const ours = await customerWithInvoices("Back", [10, 20, 30, 40], { dates: ["2025-03-31", "2025-05-01", "2025-04-01", "2025-04-30"] });
  const [march, may, firstOfApril, lastOfApril] = ours.invoices;
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  await customerBox(page).selectOption({ label: `${ours.name} (4)` });
  const rows = page.getByRole("row").filter({ hasText: ours.name });
  await expect(rows).toHaveCount(4);
  expect((await rows.allTextContents()).map((text) => text.match(/\d\d\/\d\d\/2025/)?.[0])).toEqual(["01/05/2025", "30/04/2025", "01/04/2025", "31/03/2025"]);
  // Which month's invoice it is can be read straight off, in words.
  expect((await rows.allTextContents()).map((text) => text.match(/(March|April|May) 2025/)?.[0])).toEqual(["May 2025", "April 2025", "April 2025", "March 2025"]);

  await tick(page, may.ref).check();
  await page.getByLabel("Invoice date from").fill("2025-04-01");
  await page.getByLabel("Invoice date to").fill("2025-04-30");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(lastOfApril.ref);
  await expect(rows.nth(1)).toContainText(firstOfApril.ref);
  // An invoice that is no longer listed is no longer ticked, and the Customer box counts what the dates show.
  await expect(toolbar(page).getByRole("status")).toHaveText("0 selected of 2 filtered records");
  await expect(customerBox(page).locator("option:checked")).toHaveText(`${ours.name} (2)`);
  await page.screenshot({ path: testInfo.outputPath("look-back.png") });

  await page.getByLabel("Invoice date from").fill("2024-01-01");
  await page.getByLabel("Invoice date to").fill("2024-01-31");
  await expect(page.getByText("Nothing for this customer and these dates in Show: Open")).toBeVisible();
  await page.getByRole("button", { name: "Clear customer and dates" }).click();
  await expect(customerBox(page)).toHaveValue("");
  await expect(tick(page, march.ref)).toBeVisible();
});

test("invoices for two customers never share an email: each gets its own to review; Mark as sent takes both and emails nobody (compact list)", async ({ page }, testInfo) => {
  const one = await customerWithInvoices("MarkA", [100, 40]);
  const two = await customerWithInvoices("MarkB", [30]);
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  await page.getByRole("button", { name: "Compact list" }).click();
  await tick(page, one.invoices[0].ref).check();
  await tick(page, two.invoices[0].ref).check();
  // Ticking a row never opens the invoice.
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await toolbar(page).getByRole("button", { name: "Email selected" }).click();
  const review = page.getByRole("dialog", { name: "Review and send emails" });
  await expect(review.getByTestId("bulk-email")).toHaveCount(2, { timeout: 60_000 });
  for (const [mine, theirs] of [[one, two], [two, one]]) {
    const email = review.getByTestId("bulk-email").filter({ hasText: mine.name });
    await expect(email.getByRole("list", { name: /^PDFs attached/ })).toContainText(mine.invoices[0].ref);
    await expect(email).not.toContainText(theirs.invoices[0].ref);
  }
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await sentTo(one.email)).toHaveLength(0);
  expect(await sentTo(two.email)).toHaveLength(0);

  await toolbar(page).getByRole("button", { name: "Mark as sent" }).click();
  const ask = page.getByRole("dialog", { name: "Mark 2 invoices as sent?" });
  await expect(ask).toContainText("No email goes out");
  await expect(ask.getByRole("list", { name: "Invoices to mark as sent" }).getByRole("listitem")).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("mark-as-sent.png") });
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toBeHidden();
  expect(await sentDates([...one.invoices, ...two.invoices])).toEqual([false, false, false]);

  await toolbar(page).getByRole("button", { name: "Mark as sent" }).click();
  await ask.getByRole("button", { name: "Mark 2 as sent" }).click();
  await expect(page.getByText("2 invoices marked as sent")).toBeVisible();
  await expect(ask).toBeHidden();
  expect(await sentDates([...one.invoices, ...two.invoices])).toEqual([true, false, true]);
  await expect(page.getByRole("row").filter({ hasText: one.invoices[0].ref })).toContainText(/Sent \d\d\/\d\d\/\d{4}/);
  expect(await sentTo(one.email)).toHaveLength(0);
  expect(await sentTo(two.email)).toHaveLength(0);

  // Marked already: said so, and nothing is asked or changed again.
  await tick(page, two.invoices[0].ref).check();
  await toolbar(page).getByRole("button", { name: "Mark as sent" }).click();
  await expect(page.getByText("Those invoices are already marked as sent.")).toBeVisible();
});

test("the compact list still fits an office screen with its tick boxes, and Select all takes the whole filtered list", async ({ page }) => {
  const dueDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const ours = await customerWithInvoices("Fit", [1234.5, 80], { refs: `INV-${w.runId.slice(0, 4)}`, dueDate });
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  await page.getByRole("button", { name: "Compact list" }).click();
  await customerBox(page).selectOption({ label: `${ours.name} (2)` });
  await page.getByRole("checkbox", { name: "Select all 2 filtered invoices" }).check();
  await expect(toolbar(page).getByRole("status")).toHaveText("2 selected of 2 filtered records, £1,577.40 in total");
  for (const invoice of ours.invoices) await expect(tick(page, invoice.ref)).toBeChecked();
  expect(await page.getByTestId("compact-invoice-list").evaluate((list) => list.scrollWidth - list.clientWidth)).toBeLessThanOrEqual(1);
});

test("on a phone the Customer box and the buttons fit the screen", async ({ page }, testInfo) => {
  const ours = await customerWithInvoices("Phone", [100]);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  await customerBox(page).selectOption({ label: `${ours.name} (1)` });
  await expect(toolbar(page).getByRole("button", { name: "Email selected" })).toBeVisible();
  await toolbar(page).getByRole("button", { name: "Mark as sent" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("phone.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  await page.getByRole("button", { name: "Clear customer and dates" }).click();
  await expect(customerBox(page)).toHaveValue("");
});
