/**
 * Needs Approval, several at once: an office user ticks the payment reminders they don't want now, presses "Skip selected" and confirms once.
 * Those leave the list for 7 days and stay away after a reload; the others stay, words being typed in one of them are kept, and nothing is sent.
 * Its own company with three overdue invoices, whose reminders are drafted the real way ("Chase All Overdue"). Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

import type { RecordedEmail } from "../support/mock-providers";
import { adminClient, createSoloTenant } from "../support/fixtures";
import { signIn, world } from "./helpers";
import { E2E_MOCK_PORT } from "./paths";

type Draft = { id: string; status: string; skipped_until: string | null; to_email: string };

async function threeReminders(page: Page) {
  const tag = randomUUID().slice(0, 8);
  const org = await createSoloTenant(world().runId, `skip-many-${tag}`);
  const db = adminClient();
  const names = [1, 2, 3].map((n) => `Skip ${tag} ${n} Ltd`);
  expect((await db.from("customers").insert(names.map((name, i) => ({ organization_id: org.id, name, email: `skip${i + 1}.${tag}@example.test` })))).error).toBeNull();
  expect((await db.from("invoices").insert(names.map((customer, i) => ({ organization_id: org.id, invoice_ref: `INV-SK-${tag}-${i + 1}`, customer, status: "sent", subtotal: 100, vat: 20, total: 120, amount_paid: 0, vat_enabled: true, due_date: "2026-01-01" })))).error).toBeNull();
  expect((await db.from("chase_steps").insert({ organization_id: org.id, offset_days: 7, tone: "friendly" })).error).toBeNull();
  const drafts = async () => {
    const { data, error } = await db.from("email_history").select("id, status, skipped_until, to_email").eq("organization_id", org.id).order("to_email");
    expect(error).toBeNull();
    return data as Draft[];
  };
  await signIn(page, org.admin);
  await page.goto("/invoices");
  await page.getByRole("button", { name: "Chase All Overdue" }).click();
  await expect.poll(async () => (await drafts()).length).toBe(3);
  await page.goto("/approval");
  await expect(page.getByRole("button", { name: "Approve and send" })).toHaveCount(3);
  return { tag, names, drafts };
}

for (const [device, width, height] of [["desktop", 1280, 900], ["phone", 390, 844]] as const) {
  test(`tick two reminders and skip them together (${device})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const { tag, names, drafts } = await threeReminders(page);
    const bar = page.getByRole("toolbar", { name: "Select drafts to skip" });
    await expect(bar.getByRole("button", { name: "Skip selected" })).toBeDisabled();
    const boxes = page.getByRole("checkbox", { name: /^Select the email to / });
    await expect(boxes).toHaveCount(3);
    const card = (n: number) => page.locator('[data-slot="card"]').filter({ hasText: names[n - 1] });
    const boxFor = async (n: number) => {
      for (const box of await boxes.all()) if ((await box.locator("xpath=ancestor::div[1]").textContent())?.includes(names[n - 1])) return box;
      throw new Error(`No tick box beside ${names[n - 1]}`);
    };

    // Words being typed in the third reminder must survive the other two leaving the list.
    await card(3).getByRole("button", { name: "Edit" }).click();
    await card(3).getByLabel("Message").fill("Half-written words");

    await (await boxFor(1)).check();
    await (await boxFor(2)).check();
    await expect(bar).toContainText("2 selected of 3");
    await page.screenshot({ path: testInfo.outputPath(`skip-many-${device}.png`) });
    // The bar stays in view at the bottom of a long list, so nobody scrolls back up to press it.
    await boxes.last().scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 4000);
    await expect(bar.getByRole("button", { name: "Skip selected" })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath(`skip-many-${device}-scrolled.png`) });

    // Changing your mind at the question changes nothing.
    page.once("dialog", (dialog) => void dialog.dismiss());
    await bar.getByRole("button", { name: "Skip selected" }).click();
    expect((await drafts()).map((draft) => draft.skipped_until)).toEqual([null, null, null]);

    let question = "";
    page.once("dialog", (dialog) => { question = dialog.message(); void dialog.accept(); });
    await bar.getByRole("button", { name: "Skip selected" }).click();
    await expect(page.getByText("2 skipped for 7 days")).toBeVisible();
    expect(question).toBe("Skip these 2 emails? They won't show again for 7 days. Nothing is sent.");
    await expect(card(1)).toHaveCount(0);
    await expect(card(2)).toHaveCount(0);
    await expect(card(3).getByLabel("Message")).toHaveValue("Half-written words");
    // One left: it has its own Skip, so the ticks go.
    await expect(boxes).toHaveCount(0);

    const after = await drafts();
    expect(after.map((draft) => draft.status)).toEqual(["drafted", "drafted", "drafted"]);
    for (const draft of after.slice(0, 2)) {
      const days = (Date.parse(draft.skipped_until!) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThan(7.1);
    }
    expect(after[2].skipped_until).toBeNull();

    await page.reload();
    await expect(card(3)).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve and send" })).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);

    const sent = (await (await fetch(`http://127.0.0.1:${E2E_MOCK_PORT}/__emails`)).json()) as RecordedEmail[];
    expect(sent.filter((email) => JSON.stringify(email.body).includes(tag))).toEqual([]);
  });
}

test("Select all skips every reminder; the page then says nothing is waiting", async ({ page }) => {
  const { drafts } = await threeReminders(page);
  const bar = page.getByRole("toolbar", { name: "Select drafts to skip" });
  await bar.getByRole("button", { name: "Select all 3" }).click();
  await expect(bar).toContainText("3 selected of 3");
  page.once("dialog", (dialog) => void dialog.accept());
  await bar.getByRole("button", { name: "Skip selected" }).click();
  await expect(page.getByText("Nothing waiting")).toBeVisible();
  expect((await drafts()).every((draft) => draft.status === "drafted" && draft.skipped_until)).toBe(true);
});
