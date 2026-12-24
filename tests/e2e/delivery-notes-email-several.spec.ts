/**
 * Emailing the ticked delivery notes, and downloading them in one .zip (module 4, Delivery notes). What an office user does:
 *   1. Ticks two notes for one customer and presses "Email selected": one box with the address, a message naming both and both PDFs. Send sends ONE email.
 *   2. Ticks notes for three customers, one with no address: a review lists one email for each customer. "Send 2 emails" sends two; each customer
 *      gets only their own notes, and only those show as emailed.
 *   3. Ticks one note: the same box as "Email Customer".
 *   4. Downloads the ticked notes in one .zip, as workshop staff can too; they are never offered the email button.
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

/** A customer (with an address on file, or none) and so many delivery notes, each with one item. */
async function customerWithNotes(label: string, count: number, address = true) {
  const org = w.tenants.alpha.id;
  const name = `Dnotes ${label} ${w.runId} Ltd`;
  const email = address ? `dnotes.${label.toLowerCase()}.${w.runId}@example.test` : "";
  const service = adminClient();
  expect((await service.from("customers").insert({ organization_id: org, name, email: email || null })).error).toBeNull();
  const notes: Seeded[] = [];
  for (let n = 1; n <= count; n += 1) {
    const ref = `DN-BQ-${label}-${w.runId}-${n}`;
    const { data, error } = await service.from("delivery_notes").insert({ organization_id: org, dn_number: ref, customer: name, status: "pending", delivery_date: `2026-10-0${n}` }).select("id").single();
    expect(error).toBeNull();
    expect((await service.from("delivery_note_items").insert({ organization_id: org, delivery_note_id: data!.id, position: 0, description: "Bracket", quantity: 2 })).error).toBeNull();
    notes.push({ id: data!.id as string, ref });
  }
  return { name, email, notes };
}

async function emailed(notes: Seeded[]) {
  const { data, error } = await adminClient().from("delivery_notes").select("id, emailed_at").in("id", notes.map((note) => note.id));
  expect(error).toBeNull();
  return notes.map((note) => Boolean(data!.find((row) => row.id === note.id)?.emailed_at));
}

const tick = (page: Page, ref: string) => page.getByRole("checkbox", { name: `Select ${ref}`, exact: true });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Selection and export" });

test("two notes for one customer go in one email, after the box was read", async ({ page }) => {
  const ours = await customerWithNotes("Mail", 3);
  const [first, second, third] = ours.notes;
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/delivery-notes");
  await tick(page, first.ref).check();
  await tick(page, second.ref).check();
  await toolbar(page).getByRole("button", { name: "Email selected" }).click();
  const box = page.getByRole("dialog", { name: "Send by e-mail" });
  await expect(box).toBeVisible({ timeout: 60_000 });
  await expect(box.getByLabel("To", { exact: true })).toHaveValue(ours.email);
  await expect(box.getByTestId("attached-pdfs").getByRole("listitem")).toHaveCount(2);
  await expect(box).toContainText("Cert packs don't go with several delivery notes");
  const message = await box.getByLabel("Message").inputValue();
  expect(message).toContain(first.ref);
  expect(message).toContain(second.ref);
  expect(message).not.toContain(third.ref);
  expect(await sentTo(ours.email)).toHaveLength(0);
  expect(await emailed(ours.notes)).toEqual([false, false, false]);

  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("status").filter({ hasText: BOX_SENT_MATCH })).toBeVisible();
  const emails = await sentTo(ours.email);
  expect(emails).toHaveLength(1);
  expect(emails[0].attachments.map((file) => file.filename).sort()).toEqual([`delivery-note-${first.ref}.pdf`, `delivery-note-${second.ref}.pdf`]);
  await expect.poll(() => emailed(ours.notes)).toEqual([true, true, false]);
  await box.getByRole("button", { name: "Close", exact: true }).and(box.locator('[data-slot="button"]')).click();
  await expect(page.getByRole("row").filter({ hasText: first.ref })).toContainText("Emailed");
  await expect(tick(page, first.ref)).not.toBeChecked();
});

test("three customers are reviewed first; each gets only their own notes and the one with no address is skipped", async ({ page }, testInfo) => {
  const one = await customerWithNotes("One", 2);
  const two = await customerWithNotes("Two", 1);
  const none = await customerWithNotes("None", 1, false);
  const all = [...one.notes, ...two.notes, ...none.notes];
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/delivery-notes");
  for (const note of all) await tick(page, note.ref).check();
  await toolbar(page).getByRole("button", { name: "Email selected" }).click();
  const box = page.getByRole("dialog", { name: "Review and send emails" });
  const card = (name: string) => box.getByTestId("bulk-email").filter({ hasText: name });
  await expect(box.getByTestId("bulk-email")).toHaveCount(3, { timeout: 60_000 });
  await expect(box.getByLabel(`To, ${one.name}`)).toHaveValue(one.email);
  await expect(card(none.name)).toContainText(`No email address on file for ${none.name}`);
  await page.screenshot({ path: testInfo.outputPath("review.png") });
  expect(await sentTo(one.email)).toHaveLength(0);
  expect(await sentTo(two.email)).toHaveLength(0);

  await box.getByRole("button", { name: "Send 2 emails" }).click();
  await expect(card(one.name)).toHaveAttribute("data-status", "sent");
  await expect(card(two.name)).toHaveAttribute("data-status", "sent");
  await expect(card(none.name)).toHaveAttribute("data-status", "skipped");
  await expect.poll(() => emailed(all)).toEqual([true, true, true, false]);
  for (const [mine, other] of [[one, two], [two, one]]) {
    const emails = await sentTo(mine.email);
    expect(emails).toHaveLength(1);
    expect(emails[0].attachments.map((file) => file.filename).sort()).toEqual(mine.notes.map((note) => `delivery-note-${note.ref}.pdf`));
    for (const file of emails[0].attachments) {
      const text = await pdfText(file.content);
      expect(text).toContain(mine.name);
      expect(text).not.toContain(other.name);
    }
  }
});

test("one ticked note opens the same box as Email Customer", async ({ page }) => {
  const ours = await customerWithNotes("Single", 1);
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/delivery-notes");
  await tick(page, ours.notes[0].ref).check();
  await toolbar(page).getByRole("button", { name: "Email selected" }).click();
  const box = page.getByRole("dialog", { name: "Send by e-mail" });
  await expect(box.getByLabel("To", { exact: true })).toHaveValue(ours.email);
  await expect(box.getByLabel(/^Attach delivery-note-/)).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  expect(await sentTo(ours.email)).toHaveLength(0);
});

test("workshop staff download the ticked notes in one .zip and are never offered the email button", async ({ page }) => {
  const ours = await customerWithNotes("Zip", 2);
  await signIn(page, w.tenants.alpha.users.workshop);
  await page.goto("/delivery-notes");
  for (const note of ours.notes) await tick(page, note.ref).check();
  await expect(toolbar(page).getByRole("button", { name: "Email selected" })).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent("download"), toolbar(page).getByRole("button", { name: "Download PDFs (.zip)" }).click()]);
  const files = unzipSync(readFileSync(await download.path()));
  expect(Object.keys(files).sort()).toEqual(ours.notes.map((note) => `delivery-note-${note.ref}.pdf`));
  expect(await emailed(ours.notes)).toEqual([false, false]);
});
