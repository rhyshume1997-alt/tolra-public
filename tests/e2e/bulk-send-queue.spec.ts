/**
 * Emailing the ticked invoices of several customers from one review, the .zip and the statement of account (module 4). What an office user does:
 *   1. Ticks invoices for three customers, one of them with no address, and presses "Email selected". A box lists one email for each customer with its
 *      address, subject and PDFs. The one with no address is skipped. Nothing has gone yet.
 *   2. Presses "Send 2 emails". One of them is refused: the other still goes. "Retry failed" sends the refused one. Each customer gets only their own
 *      invoices, and only invoices whose email went show as sent.
 *   3. Ticks invoices and downloads them in one .zip. A ticked invoice the filters no longer show is left out, and the page says so.
 *   4. On Customers, downloads a statement of account and emails it, after reading it first.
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

const recorded = async () => (await (await fetch(`http://127.0.0.1:${E2E_MOCK_PORT}/__emails`)).json()) as RecordedEmail[];
const sentTo = async (address: string) => (await recorded()).map((email) => email.body as Sent).filter((body) => [body.to].flat().some((to) => String(to).includes(address)));
/** Everything recorded since the run began that names this test's invoices or customers, whoever it went to. */
const naming = async (label: string) => (await recorded()).filter((email) => JSON.stringify(email.body).includes(label));

async function pdfText(bytes: Uint8Array): Promise<string> {
  expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe("%PDF-");
  return (await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: true })).text;
}

/** A customer (with an address on file, or none) and one issued invoice for each net price. */
async function customerWithInvoices(label: string, prices: number[], { address = true, dueDates = [] as string[] } = {}) {
  const org = w.tenants.alpha.id;
  const name = `Aqueue ${label} ${w.runId} Ltd`;
  const email = address ? `queue.${label.toLowerCase()}.${w.runId}@example.test` : "";
  const service = adminClient();
  expect((await service.from("customers").insert({ organization_id: org, name, email: email || null })).error).toBeNull();
  const invoices: Seeded[] = [];
  for (const [index, price] of prices.entries()) {
    const ref = `INV-BQ-${label}-${w.runId}-${index + 1}`;
    const { data, error } = await service.from("invoices").insert({ organization_id: org, invoice_ref: null, customer: name, status: "draft", subtotal: price, vat: price * 0.2, total: price * 1.2, vat_enabled: true, due_date: dueDates[index] ?? "2099-01-31", description: "Bush" }).select("id").single();
    expect(error).toBeNull();
    expect((await service.from("invoice_line_items").insert({ organization_id: org, invoice_id: data!.id, position: 0, description: "Bush", quantity: 1, unit_price: price, vat_pct: 20 })).error).toBeNull();
    expect((await service.from("invoices").update({ invoice_ref: ref, status: "issued" }).eq("id", data!.id)).error).toBeNull();
    invoices.push({ id: data!.id as string, ref });
  }
  return { name, email, invoices };
}

async function sentDates(invoices: Seeded[]) {
  const { data, error } = await adminClient().from("invoices").select("id, sent_date").in("id", invoices.map((invoice) => invoice.id));
  expect(error).toBeNull();
  return invoices.map((invoice) => Boolean(data!.find((row) => row.id === invoice.id)?.sent_date));
}

const tick = (page: Page, ref: string) => page.getByRole("checkbox", { name: `Select ${ref}`, exact: true });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Selection and export" });

test("three customers ticked: every email is shown first, one refusal doesn't stop the other, and only what went is marked as sent", async ({ page }, testInfo) => {
  const one = await customerWithInvoices("One", [100, 200]);
  const two = await customerWithInvoices("Two", [50]);
  const none = await customerWithInvoices("None", [30], { address: false });
  const all = [...one.invoices, ...two.invoices, ...none.invoices];

  // The first try for customer One is refused, as a mail provider can. Every other request goes to the real route.
  let refusals = 0;
  const posted: string[] = [];
  await page.route("**/api/email/send", async (route) => {
    const body = route.request().postDataJSON() as { to: string[]; idempotency_key: string };
    posted.push(`${body.to.join()} ${body.idempotency_key}`);
    if (body.to.includes(one.email) && !refusals) {
      refusals += 1;
      await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ status: "failed", error: "The e-mail service refused this e-mail.", code: "provider_error" }) });
      return;
    }
    await route.continue();
  });

  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  for (const invoice of all) await tick(page, invoice.ref).check();
  await toolbar(page).getByRole("button", { name: "Email selected" }).click();

  const box = page.getByRole("dialog", { name: "Review and send emails" });
  const card = (name: string) => box.getByTestId("bulk-email").filter({ hasText: name });
  const pdfs = (name: string) => box.getByRole("list", { name: `PDFs attached, ${name}` }).getByRole("listitem");
  await expect(box.getByTestId("bulk-email")).toHaveCount(3, { timeout: 60_000 });
  await expect(box.getByLabel(`To, ${one.name}`)).toHaveValue(one.email);
  await expect(box.getByLabel(`To, ${two.name}`)).toHaveValue(two.email);
  await expect(box.getByLabel(`To, ${none.name}`)).toHaveValue("");
  await expect(pdfs(one.name)).toContainText([`invoice-${one.invoices[0].ref}.pdf`, `invoice-${one.invoices[1].ref}.pdf`]);
  await expect(pdfs(two.name)).toContainText([`invoice-${two.invoices[0].ref}.pdf`]);
  await expect(pdfs(one.name)).toHaveCount(2);
  await expect(pdfs(two.name)).toHaveCount(1);
  await expect(card(none.name)).toContainText("Will be skipped");
  await expect(card(none.name)).toContainText(`No email address on file for ${none.name}`);
  await expect(box.getByRole("status").last()).toHaveText("2 emails will be sent, 1 skipped.");
  await page.screenshot({ path: testInfo.outputPath("review.png") });
  // Making the PDFs and reading the list sends nothing.
  expect(posted).toEqual([]);
  expect(await naming(w.runId).then((emails) => emails.filter((email) => JSON.stringify(email.body).includes("INV-BQ-")))).toHaveLength(0);
  expect(await sentDates(all)).toEqual([false, false, false, false]);

  await box.getByRole("button", { name: "Send 2 emails" }).click();
  await expect(card(two.name)).toHaveAttribute("data-status", "sent");
  await expect(card(one.name)).toHaveAttribute("data-status", "failed");
  await expect(card(none.name)).toHaveAttribute("data-status", "skipped");
  await expect.poll(() => sentDates(all)).toEqual([false, false, true, false]);
  expect(await sentTo(one.email)).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath("one-failed.png") });

  await box.getByRole("button", { name: "Retry failed (1)" }).click();
  await expect(card(one.name)).toHaveAttribute("data-status", "sent");
  await expect.poll(() => sentDates(all)).toEqual([true, true, true, false]);
  // Three requests: the refused one again with its own key, and the one that had gone not sent twice.
  expect(posted).toHaveLength(3);
  expect(posted[2]).toBe(posted[0]);

  for (const [mine, others] of [[one, [two, none]], [two, [one, none]]] as const) {
    const emails = await sentTo(mine.email);
    expect(emails).toHaveLength(1);
    expect([emails[0].to].flat()).toEqual([mine.email]);
    expect(emails[0].attachments.map((file) => file.filename)).toEqual(mine.invoices.map((invoice) => `invoice-${invoice.ref}.pdf`));
    for (const [index, file] of emails[0].attachments.entries()) {
      const text = await pdfText(Buffer.from(file.content, "base64"));
      expect(text).toContain(mine.invoices[index].ref);
      for (const other of others) for (const invoice of other.invoices) expect(text).not.toContain(invoice.ref);
    }
    for (const other of others) expect(JSON.stringify({ ...emails[0], attachments: [] })).not.toContain(other.name);
  }
  expect((await naming(none.invoices[0].ref))).toHaveLength(0);

  await box.getByRole("button", { name: "Close", exact: true }).and(box.locator('[data-slot="button"]')).click();
  await expect(box).toBeHidden();
  await expect(page.getByRole("row").filter({ hasText: one.invoices[0].ref })).toContainText(/Sent \d\d\/\d\d\/\d{4}/);
  await expect(page.getByRole("row").filter({ hasText: none.invoices[0].ref })).not.toContainText(/Sent \d\d\//);
  // What went is no longer ticked, so it doesn't go twice by accident; the skipped one still is.
  await expect(tick(page, one.invoices[0].ref)).not.toBeChecked();
  await expect(tick(page, none.invoices[0].ref)).toBeChecked();
});

test("the ticked invoices in one .zip, without the ones the filters no longer show", async ({ page }) => {
  const ours = await customerWithInvoices("Zip", [10, 20, 40], { dueDates: ["2025-01-31", "2025-02-28", "2099-01-31"] });
  const [first, second, notDue] = ours.invoices;
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  await page.getByRole("combobox", { name: "Customer", exact: true }).selectOption({ label: `${ours.name} (3)` });
  for (const invoice of ours.invoices) await tick(page, invoice.ref).check();
  await page.getByRole("group", { name: "Filters" }).getByRole("button", { name: "Overdue" }).click();
  await expect(tick(page, notDue.ref)).toHaveCount(0);
  await expect(toolbar(page)).toContainText("1 more ticked record is hidden by the filters: still in exports, left out of every other bulk action.");

  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), toolbar(page).getByRole("button", { name: "Download PDFs (.zip)" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^Invoices \d{4}-\d\d-\d\d\.zip$/);
  const files = unzipSync(new Uint8Array(readFileSync((await download.path())!)));
  expect(Object.keys(files).sort()).toEqual([`invoice-${first.ref}.pdf`, `invoice-${second.ref}.pdf`]);
  for (const invoice of [first, second]) expect(await pdfText(files[`invoice-${invoice.ref}.pdf`])).toContain(invoice.ref);
  // A download is not a send.
  expect(await sentTo(ours.email)).toHaveLength(0);
  expect(await sentDates(ours.invoices)).toEqual([false, false, false]);
});

test("a customer's statement of account: downloaded, then read and emailed with its PDF", async ({ page }, testInfo) => {
  const ours = await customerWithInvoices("Statement", [100, 50], { dueDates: ["2025-01-31"] });
  const other = await customerWithInvoices("Neighbour", [70]);
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/customers");

  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), page.getByRole("button", { name: `Download statement for ${ours.name}` }).click()]);
  const text = await pdfText(new Uint8Array(readFileSync((await download.path())!)));
  for (const invoice of ours.invoices) expect(text).toContain(invoice.ref);
  expect(text).toContain("£180.00");
  expect(text).not.toContain(other.invoices[0].ref);

  await page.getByRole("button", { name: `Email statement to ${ours.name}` }).click();
  const box = page.getByRole("dialog", { name: `Email statement to ${ours.name}` });
  await expect(box.getByLabel("To", { exact: true })).toHaveValue(ours.email);
  await expect(box.getByTestId("statement-summary")).toContainText("Total due £180.00");
  await page.screenshot({ path: testInfo.outputPath("statement.png") });
  // Opening the box sends nothing.
  expect(await sentTo(ours.email)).toHaveLength(0);

  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByText(BOX_SENT_MATCH)).toBeVisible({ timeout: 60_000 });
  const emails = await sentTo(ours.email);
  expect(emails).toHaveLength(1);
  expect(emails[0].attachments).toHaveLength(1);
  expect(emails[0].attachments[0].filename).toBe(download.suggestedFilename());
  const sent = await pdfText(Buffer.from(emails[0].attachments[0].content, "base64"));
  for (const invoice of ours.invoices) expect(sent).toContain(invoice.ref);
  expect(sent).not.toContain(other.invoices[0].ref);
  // A statement isn't the invoice itself.
  expect(await sentDates(ours.invoices)).toEqual([false, false]);
});
