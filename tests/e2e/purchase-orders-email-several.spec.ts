/**
 * Emailing the ticked purchase orders, and downloading them in one .zip (module 4, Purchase orders). What an office user does:
 *   1. Ticks two orders for one supplier and a draft, and presses "Email selected": one box with both orders' PDFs; the draft is left out by name.
 *      Send sends ONE email and marks both as sent.
 *   2. Ticks orders for three suppliers, one with no address: a review lists one email for each supplier. "Send 2 emails" sends two, and no supplier
 *      gets another supplier's order.
 *   3. Downloads the ticked orders in one .zip: nothing is sent or marked.
 * The browser suite's server sends through the local mock provider, which records what would have gone. Synthetic data only (tenant alpha).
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

const recorded = async () => ((await (await fetch(`http://127.0.0.1:${E2E_MOCK_PORT}/__emails`)).json()) as RecordedEmail[]).map((email) => email.body as Sent);
const sentTo = async (address: string) => (await recorded()).filter((body) => [body.to].flat().some((to) => String(to).includes(address)));
const pdfText = async (content: string) => (await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(content, "base64"))), { mergePages: true })).text;

/** A supplier (with an address on file, or none) and one order for each status. */
async function supplierWithOrders(label: string, statuses: string[], address = true) {
  const org = w.tenants.alpha.id;
  const name = `Porders ${label} ${w.runId} Ltd`;
  const email = address ? `porders.${label.toLowerCase()}.${w.runId}@example.test` : "";
  const service = adminClient();
  expect((await service.from("suppliers").insert({ organization_id: org, name, email: email || null })).error).toBeNull();
  const orders: Seeded[] = [];
  for (const [index, status] of statuses.entries()) {
    const ref = `PO-BQ-${label}-${w.runId}-${index + 1}`;
    const { data, error } = await service.from("purchase_orders").insert({ organization_id: org, po_ref: ref, supplier: name, total_value: 100, status, order_date: `2026-10-0${index + 1}`, expected_delivery: "2026-10-20" }).select("id").single();
    expect(error).toBeNull();
    orders.push({ id: data!.id as string, ref });
  }
  return { name, email, orders };
}

async function markedSent(orders: Seeded[]) {
  const { data, error } = await adminClient().from("purchase_orders").select("id, sent_at").in("id", orders.map((order) => order.id));
  expect(error).toBeNull();
  return orders.map((order) => Boolean(data!.find((row) => row.id === order.id)?.sent_at));
}

const tick = (page: Page, ref: string) => page.getByRole("checkbox", { name: `Select ${ref}`, exact: true });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Selection and export" });

test("two orders for one supplier go in one email, after the box was read; a draft is left out", async ({ page }) => {
  const ours = await supplierWithOrders("Mail", ["issued", "issued", "draft"]);
  const [first, second, draft] = ours.orders;
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/purchase-orders");
  for (const order of ours.orders) await tick(page, order.ref).check();
  await toolbar(page).getByRole("button", { name: "Email selected" }).click();
  const box = page.getByRole("dialog", { name: "Send by e-mail" });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(`${draft.ref}: It is still a draft. Issue it first.`)).toBeVisible();
  await expect(box.getByLabel("To", { exact: true })).toHaveValue(ours.email);
  await expect(box.getByTestId("attached-pdfs").getByRole("listitem")).toHaveCount(2);
  expect(await box.getByLabel("Message").inputValue()).not.toContain(draft.ref);
  expect(await sentTo(ours.email)).toHaveLength(0);
  expect(await markedSent(ours.orders)).toEqual([false, false, false]);

  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("status").filter({ hasText: BOX_SENT_MATCH })).toBeVisible();
  const emails = await sentTo(ours.email);
  expect(emails).toHaveLength(1);
  expect(emails[0].attachments.map((file) => file.filename).sort()).toEqual([`purchase-order-${first.ref}.pdf`, `purchase-order-${second.ref}.pdf`]);
  await expect.poll(() => markedSent(ours.orders)).toEqual([true, true, false]);
});

test("three suppliers are reviewed first; none gets another's order and the one with no address is skipped", async ({ page }, testInfo) => {
  const one = await supplierWithOrders("One", ["issued", "issued"]);
  const two = await supplierWithOrders("Two", ["issued"]);
  const none = await supplierWithOrders("None", ["issued"], false);
  const all = [...one.orders, ...two.orders, ...none.orders];
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/purchase-orders");
  for (const order of all) await tick(page, order.ref).check();
  await toolbar(page).getByRole("button", { name: "Email selected" }).click();
  const box = page.getByRole("dialog", { name: "Review and send emails" });
  const card = (name: string) => box.getByTestId("bulk-email").filter({ hasText: name });
  await expect(box.getByTestId("bulk-email")).toHaveCount(3, { timeout: 60_000 });
  await expect(box.getByLabel(`To, ${two.name}`)).toHaveValue(two.email);
  await expect(card(none.name)).toContainText(`No email address on file for ${none.name}`);
  await page.screenshot({ path: testInfo.outputPath("review.png") });
  expect(await sentTo(one.email)).toHaveLength(0);
  expect(await sentTo(two.email)).toHaveLength(0);

  await box.getByRole("button", { name: "Send 2 emails" }).click();
  await expect(card(one.name)).toHaveAttribute("data-status", "sent");
  await expect(card(two.name)).toHaveAttribute("data-status", "sent");
  await expect(card(none.name)).toHaveAttribute("data-status", "skipped");
  await expect.poll(() => markedSent(all)).toEqual([true, true, true, false]);
  for (const [mine, other] of [[one, two], [two, one]]) {
    const emails = await sentTo(mine.email);
    expect(emails).toHaveLength(1);
    expect(emails[0].attachments.map((file) => file.filename).sort()).toEqual(mine.orders.map((order) => `purchase-order-${order.ref}.pdf`));
    for (const file of emails[0].attachments) {
      const text = await pdfText(file.content);
      expect(text).toContain(mine.name);
      expect(text).not.toContain(other.name);
    }
  }
});

test("the ticked orders in one .zip, for any suppliers; nothing is sent or marked", async ({ page }) => {
  const one = await supplierWithOrders("ZipA", ["issued"]);
  const two = await supplierWithOrders("ZipB", ["draft"]);
  const both = [...one.orders, ...two.orders];
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/purchase-orders");
  for (const order of both) await tick(page, order.ref).check();
  const [download] = await Promise.all([page.waitForEvent("download"), toolbar(page).getByRole("button", { name: "Download PDFs (.zip)" }).click()]);
  const files = unzipSync(readFileSync(await download.path()));
  expect(Object.keys(files).sort()).toEqual(both.map((order) => `purchase-order-${order.ref}.pdf`));
  expect(await markedSent(both)).toEqual([false, false]);
  expect(await sentTo(one.email)).toHaveLength(0);
});
