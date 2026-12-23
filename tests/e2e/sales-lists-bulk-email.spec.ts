/**
 * BOUNDARY (module 3, Quotes / Sales Orders / RFQs): the ticked quotes and orders, and looking RFQs up. Inputs: made-up records in the synthetic company
 * alpha. Output: pass / fail only. What an office user does:
 *   1. Quotes: ticks two quotes of one customer and presses "Email selected": one e-mail with both PDFs. With a second customer's quote ticked too, every
 *      e-mail is listed first and "Send 2 emails" sends each customer only their own. Only those show as sent.
 *   2. Quotes: "Mark selected as sent" names the quotes, e-mails nobody and moves only the drafts. "Download PDFs (.zip)" gives one PDF for each.
 *   3. Sales Orders: the same for order acknowledgements, under our own numbers.
 *   4. RFQs: picks a customer and the dates it was received between.
 * The browser suite's server sends through the local mock provider, which records what would have gone.
 * Must not change: nothing has gone before the person presses Send, and what was sent and saved is checked in the mock provider and the database.
 */
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { extractText, getDocumentProxy } from "unpdf";

import type { RecordedEmail } from "../support/mock-providers";
import { adminClient } from "../support/fixtures";
import { BOX_SENT_MATCH, signIn, world } from "./helpers";
import { E2E_MOCK_PORT } from "./paths";

const w = world();
type Seeded = { id: string; ref: string };
type Sent = { to: string | string[]; subject: string; attachments: Array<{ filename: string; content: string }> };

const recorded = async () => (await (await fetch(`http://127.0.0.1:${E2E_MOCK_PORT}/__emails`)).json()) as RecordedEmail[];
const sentTo = async (address: string) => (await recorded()).map((email) => email.body as Sent).filter((body) => [body.to].flat().some((to) => String(to).includes(address)));

async function pdfText(bytes: Uint8Array): Promise<string> {
  expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe("%PDF-");
  return (await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: true })).text;
}

async function customer(label: string) {
  const name = `Salesmail ${label} ${w.runId} Ltd`;
  const email = `salesmail.${label.toLowerCase()}.${w.runId}@example.test`;
  const { data, error } = await adminClient().from("customers").insert({ organization_id: w.tenants.alpha.id, name, email }).select("id").single();
  expect(error).toBeNull();
  return { id: data!.id as string, name, email };
}

/** Draft quotes, one line each; `null` for a quote with no valid-until date. */
async function quotesFor(name: string, label: string, dates: Array<string | null>): Promise<Seeded[]> {
  const service = adminClient();
  const organization_id = w.tenants.alpha.id;
  const quotes: Seeded[] = [];
  for (const [index, valid_until] of dates.entries()) {
    const ref = `QUO-SM-${label}-${w.runId}-${index + 1}`;
    const { data, error } = await service.from("quotes").insert({ organization_id, quote_ref: ref, customer: name, description: "Bush", total_value: 120, status: "draft", valid_until, vat_enabled: true }).select("id").single();
    expect(error).toBeNull();
    expect((await service.from("quote_line_items").insert({ organization_id, quote_id: data!.id, position: 0, description: "Bush", quantity: 1, unit_price: 100, vat_pct: 20, vat_exempt: false })).error).toBeNull();
    quotes.push({ id: data!.id as string, ref });
  }
  return quotes;
}

async function ordersFor(party: { id: string; name: string }, label: string, count: number): Promise<Seeded[]> {
  const orders: Seeded[] = [];
  for (let index = 1; index <= count; index++) {
    const ref = `SO-SM-${label}-${w.runId}-${index}`;
    const { data, error } = await adminClient().from("sales_orders").insert({ organization_id: w.tenants.alpha.id, so_number: ref, customer: party.name, customer_id: party.id, total_value: 100, status: "open", order_date: `2026-11-0${index}` }).select("id").single();
    expect(error).toBeNull();
    orders.push({ id: data!.id as string, ref });
  }
  return orders;
}

async function statuses(quotes: Seeded[]) {
  const { data, error } = await adminClient().from("quotes").select("id, status, valid_until").in("id", quotes.map((quote) => quote.id));
  expect(error).toBeNull();
  return quotes.map((quote) => data!.find((row) => row.id === quote.id)!.status as string);
}

const tick = (page: Page, ref: string) => page.getByRole("checkbox", { name: `Select ${ref}`, exact: true });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Selection and export" });
const press = (page: Page, name: string) => toolbar(page).getByRole("button", { name, exact: true }).click();

test("Quotes: two for one customer go in one email with both PDFs, and only those become sent", async ({ page }, testInfo) => {
  const ours = await customer("One");
  const quotes = await quotesFor(ours.name, "One", ["2099-01-31", null, "2099-01-31"]);
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/quotes");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await tick(page, quotes[0].ref).check();
  await tick(page, quotes[1].ref).check();
  await press(page, "Email selected");

  const box = page.getByRole("dialog", { name: "Send by e-mail" });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await expect(box.getByLabel("To", { exact: true })).toHaveValue(ours.email);
  expect(await box.getByLabel("Message").inputValue()).toContain("Please find attached 2 quotes");
  await expect(box.getByTestId("attached-pdfs").getByRole("listitem")).toHaveText([`quote-${quotes[0].ref}.pdf`, `quote-${quotes[1].ref}.pdf`]);
  await page.screenshot({ path: testInfo.outputPath("one-customer.png") });
  expect(await sentTo(ours.email)).toHaveLength(0);
  expect(await statuses(quotes)).toEqual(["draft", "draft", "draft"]);

  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("status")).toHaveText(BOX_SENT_MATCH);
  const [email, ...more] = await sentTo(ours.email);
  expect(more).toHaveLength(0);
  expect(email.attachments.map((file) => file.filename)).toEqual([`quote-${quotes[0].ref}.pdf`, `quote-${quotes[1].ref}.pdf`]);
  for (const [index, file] of email.attachments.entries()) expect(await pdfText(Buffer.from(file.content, "base64"))).toContain(quotes[index].ref);
  await expect.poll(() => statuses(quotes)).toEqual(["sent", "sent", "draft"]);
  // The one with no date was given one as it was sent.
  const { data } = await adminClient().from("quotes").select("valid_until").eq("id", quotes[1].id).single();
  expect(data!.valid_until).toMatch(/^\d{4}-\d\d-\d\d$/);
});

test("Quotes: two customers are reviewed first; each gets only their own", async ({ page }, testInfo) => {
  const [one, two] = [await customer("RevA"), await customer("RevB")];
  const [first, second] = [await quotesFor(one.name, "RevA", ["2099-01-31"]), await quotesFor(two.name, "RevB", ["2099-01-31"])];
  const all = [...first, ...second];
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/quotes");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  for (const quote of all) await tick(page, quote.ref).check();
  await press(page, "Email selected");
  const review = page.getByRole("dialog", { name: "Review and send emails" });
  await expect(review.getByTestId("bulk-email")).toHaveCount(2, { timeout: 60_000 });
  await expect(review.getByLabel(`To, ${one.name}`)).toHaveValue(one.email);
  await expect(review.getByLabel(`To, ${two.name}`)).toHaveValue(two.email);
  await page.screenshot({ path: testInfo.outputPath("review.png") });
  for (const party of [one, two]) expect(await sentTo(party.email)).toHaveLength(0);
  expect(await statuses(all)).toEqual(["draft", "draft"]);

  await review.getByRole("button", { name: "Send 2 emails" }).click();
  await expect(review.locator('[data-testid="bulk-email"][data-status="sent"]')).toHaveCount(2, { timeout: 60_000 });
  for (const [party, quotes] of [[one, first], [two, second]] as const) {
    const emails = await sentTo(party.email);
    expect(emails.map((email) => email.attachments.map((file) => file.filename))).toEqual([[`quote-${quotes[0].ref}.pdf`]]);
  }
  await expect.poll(() => statuses(all)).toEqual(["sent", "sent"]);
});

test("Quotes: Mark selected as sent names them, emails nobody and leaves the rest; the .zip has one PDF for each", async ({ page }, testInfo) => {
  const ours = await customer("Mark");
  const quotes = await quotesFor(ours.name, "Mark", ["2099-01-31", null, "2099-01-31", "2020-01-01"]);
  expect((await adminClient().from("quotes").update({ status: "sent" }).eq("id", quotes[2].id)).error).toBeNull();
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/quotes");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByRole("combobox", { name: "Customer", exact: true }).selectOption(ours.name.toLowerCase());
  await page.getByRole("group", { name: "Show", exact: true }).getByRole("button", { name: /^All/ }).click();
  for (const quote of quotes) await tick(page, quote.ref).check();

  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), press(page, "Download PDFs (.zip)")]);
  expect(download.suggestedFilename()).toMatch(/^Quotes \d{4}-\d\d-\d\d\.zip$/);
  expect(Object.keys(unzipSync(new Uint8Array(readFileSync((await download.path())!)))).sort()).toEqual(quotes.map((quote) => `quote-${quote.ref}.pdf`).sort());

  await press(page, "Mark selected as sent");
  const ask = page.getByRole("dialog", { name: "Mark 2 quotes as sent?" });
  await expect(ask).toContainText("No email goes out");
  await expect(ask.getByRole("list", { name: "Quotes to mark as sent" }).getByRole("listitem")).toHaveCount(2);
  await expect(ask).toContainText(`${quotes[2].ref}: It is already marked as sent.`);
  await page.screenshot({ path: testInfo.outputPath("mark.png") });
  await ask.getByRole("button", { name: "Cancel" }).click();
  expect(await statuses(quotes)).toEqual(["draft", "draft", "sent", "draft"]);

  await press(page, "Mark selected as sent");
  await ask.getByRole("button", { name: "Mark 2 as sent" }).click();
  await expect(page.getByText("2 quotes recorded as sent")).toBeVisible();
  expect(await statuses(quotes)).toEqual(["sent", "sent", "sent", "draft"]);
  expect(await sentTo(ours.email)).toHaveLength(0);
});

test("Sales Orders: one customer's acknowledgements share an email; two customers are reviewed first; the .zip has them all", async ({ page }, testInfo) => {
  const [one, two] = [await customer("OrdA"), await customer("OrdB")];
  const [first, second] = [await ordersFor(one, "OrdA", 2), await ordersFor(two, "OrdB", 1)];
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/sales-orders");
  for (const order of first) await tick(page, order.ref).check();
  await press(page, "Email selected");
  const box = page.getByRole("dialog", { name: "Send by e-mail" });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await expect(box.getByLabel("To", { exact: true })).toHaveValue(one.email);
  await expect(box.getByTestId("attached-pdfs").getByRole("listitem")).toHaveText(first.map((order) => `sales-order-${order.ref}.pdf`));
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  expect(await sentTo(one.email)).toHaveLength(0);

  await tick(page, second[0].ref).check();
  await press(page, "Email selected");
  const review = page.getByRole("dialog", { name: "Review and send emails" });
  await expect(review.getByTestId("bulk-email")).toHaveCount(2, { timeout: 60_000 });
  await page.screenshot({ path: testInfo.outputPath("orders.png") });
  await review.getByRole("button", { name: "Send 2 emails" }).click();
  await expect(review.locator('[data-testid="bulk-email"][data-status="sent"]')).toHaveCount(2, { timeout: 60_000 });
  for (const [party, orders] of [[one, first], [two, second]] as const) {
    const emails = await sentTo(party.email);
    expect(emails.map((email) => email.attachments.map((file) => file.filename))).toEqual([orders.map((order) => `sales-order-${order.ref}.pdf`)]);
  }
  await review.getByRole("button", { name: "Close", exact: true }).and(review.locator('[data-slot="button"]')).click();

  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), press(page, "Download PDFs (.zip)")]);
  expect(download.suggestedFilename()).toMatch(/^Sales orders \d{4}-\d\d-\d\d\.zip$/);
  expect(Object.keys(unzipSync(new Uint8Array(readFileSync((await download.path())!))))).toHaveLength(3);
});

test("RFQs: find by customer and by the day it was received", async ({ page }, testInfo) => {
  const name = `Salesmail Rfq ${w.runId}`;
  for (const [description, created_at] of [["April bracket", "2025-04-30T12:00:00Z"], ["May bracket", "2025-04-30T23:30:00Z"]]) {
    expect((await adminClient().from("rfqs").insert({ organization_id: w.tenants.alpha.id, customer: name, description: `${description} ${w.runId}`, status: "new", created_at })).error).toBeNull();
  }
  const card = (month: string) => page.getByText(`${month} bracket ${w.runId}`).filter({ visible: true });
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/rfq");
  await page.getByRole("combobox", { name: "Customer", exact: true }).selectOption({ label: `${name} (2)` });
  await expect(page.getByRole("button", { name: "Outstanding (2)" })).toBeVisible();
  await expect(card("April")).toHaveCount(1);
  // Half past midnight on 1 May in the UK is still 30 April in UTC: it was received in May.
  await page.getByLabel("Received date to").fill("2025-04-30");
  await expect(card("May")).toHaveCount(0);
  await expect(card("April")).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("rfqs.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  await page.getByRole("button", { name: "Clear customer and dates" }).click();
  await expect(page.getByRole("combobox", { name: "Customer", exact: true })).toHaveValue("");
});
