/**
 * Needs Approval: an office user throws away e-mails nobody wants sent, one or several together. They are asked once, the drafts are deleted for
 * good, the rest stay after a reload, nothing is sent, and the activity log has a line for each. Its own made-up company.
 */
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import type { RecordedEmail } from "../support/mock-providers";
import { adminClient, createSoloTenant, withDb } from "../support/fixtures";
import { signIn, world } from "./helpers";
import { E2E_MOCK_PORT } from "./paths";

for (const [device, width, height] of [["desktop", 1280, 900], ["phone", 390, 844]] as const) {
  test(`throw away one draft, then two together (${device})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const tag = randomUUID().slice(0, 8);
    const org = await createSoloTenant(world().runId, `throw-away-${tag}`);
    const db = adminClient();
    const names = [1, 2, 3, 4].map((n) => `Throw ${tag} ${n} Ltd`);
    expect((await db.from("email_history").insert(names.map((to_name, i) => ({ organization_id: org.id, to_email: `throw${i + 1}.${tag}@example.test`, to_name, subject: `Note ${i + 1} ${tag}`, body: "Hello", status: "drafted", related_to_type: "general" })))).error).toBeNull();
    const left = async () => ((await db.from("email_history").select("to_name").eq("organization_id", org.id).order("to_name")).data ?? []).map((row) => row.to_name);
    await signIn(page, org.admin);
    await page.goto("/approval");
    const card = (n: number) => page.locator('[data-slot="card"]').filter({ hasText: names[n - 1] });

    page.once("dialog", (dialog) => void dialog.dismiss());
    await card(1).getByRole("button", { name: "Throw away" }).click();
    expect(await left()).toEqual(names);
    let question = "";
    page.once("dialog", (dialog) => { question = dialog.message(); void dialog.accept(); });
    await card(1).getByRole("button", { name: "Throw away" }).click();
    await expect(page.getByText("Thrown away. Nothing was sent.")).toBeVisible();
    expect(question).toBe(`Throw away the email to ${names[0]}? "Note 1 ${tag}" will be deleted and will not be sent. This can't be undone.`);
    await expect(card(1)).toHaveCount(0);

    for (const n of [2, 3]) await page.getByRole("checkbox", { name: new RegExp(`^Select the email to ${names[n - 1]}`) }).check();
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Throw away selected" }).click();
    await expect(page.getByText("2 thrown away. Nothing was sent.")).toBeVisible();
    await page.reload();
    await expect(card(4)).toBeVisible();
    expect(await left()).toEqual([names[3]]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);

    const logged = async () => (await withDb((client) => client.query("select 1 from security_audit.audit_log where organization_id = $1 and entity_table = 'email_history' and action = 'DELETE'", [org.id]))).rowCount;
    await expect.poll(logged).toBe(3);
    const sent = (await (await fetch(`http://127.0.0.1:${E2E_MOCK_PORT}/__emails`)).json()) as RecordedEmail[];
    expect(sent.filter((email) => JSON.stringify(email.body).includes(tag))).toEqual([]);
  });
}

test("one corrected meanwhile stays, and one whose answer is lost is said as gone and logged", async ({ page }) => {
  const tag = randomUUID().slice(0, 8);
  const org = await createSoloTenant(world().runId, `throw-lost-${tag}`);
  const db = adminClient();
  const names = [1, 2].map((n) => `Lost ${tag} ${n} Ltd`);
  expect((await db.from("email_history").insert(names.map((to_name, i) => ({ organization_id: org.id, to_email: `lost${i + 1}.${tag}@example.test`, to_name, subject: `Note ${i + 1} ${tag}`, body: "Hello", status: "drafted", related_to_type: "general" })))).error).toBeNull();
  const left = async () => ((await db.from("email_history").select("to_name").eq("organization_id", org.id).order("to_name")).data ?? []).map((row) => row.to_name);
  await signIn(page, org.admin);
  await page.goto("/approval");
  const card = (n: number) => page.locator('[data-slot="card"]').filter({ hasText: names[n - 1] });
  await expect(card(1)).toBeVisible();
  page.on("dialog", (dialog) => void dialog.accept());

  expect((await db.from("email_history").update({ body: "Corrected words" }).eq("organization_id", org.id).eq("to_name", names[0])).error).toBeNull();
  await card(1).getByRole("button", { name: "Throw away" }).click();
  await expect(page.getByText("1 couldn't be thrown away: it has been sent, changed or already removed.")).toBeVisible();
  await expect(card(1)).toContainText("Corrected words");
  expect(await left()).toEqual(names);

  await page.route("**/rest/v1/email_history*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    await route.fetch();
    await route.abort("connectionreset");
  });
  await card(2).getByRole("button", { name: "Throw away" }).click();
  await expect(page.getByText("Thrown away. Nothing was sent.")).toBeVisible();
  await expect(card(2)).toHaveCount(0);
  expect(await left()).toEqual([names[0]]);
  const logged = async () => (await withDb((client) => client.query("select 1 from security_audit.audit_log where organization_id = $1 and entity_table = 'email_history' and action = 'DELETE'", [org.id]))).rowCount;
  await expect.poll(logged).toBe(1);
});
