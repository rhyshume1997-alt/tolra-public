/**
 * RFQ Control: correcting a saved RFQ, moving it on, and copying its quote with the link kept. Each test has its own made-up company.
 * That a copy for another customer is not linked is in tests/unit/quote-copy-rfq-link.test.ts.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

import { adminClient, createSoloTenant, signedInClient } from "../support/fixtures";
import { signIn, world } from "./helpers";

async function company(page: Page, status: string) {
  const tag = randomUUID().slice(0, 8);
  const org = await createSoloTenant(world().runId, `rfq-edit-${tag}`);
  const db = adminClient();
  const customer = `Northbank ${tag} Ltd`;
  expect((await db.from("customers").insert({ organization_id: org.id, name: customer })).error).toBeNull();
  const { data: rfq, error } = await db.from("rfqs").insert({ organization_id: org.id, customer, description: `Shafts ${tag}`, material: "EN24T bar", status }).select("id").single();
  expect(error).toBeNull();
  await signIn(page, org.admin);
  const stored = async () => (await db.from("rfqs").select("description, quantity, material, status").eq("id", rfq!.id).single()).data;
  return { tag, org, db, customer, rfqId: rfq!.id as string, stored, card: () => page.locator('[data-slot="card"]', { hasText: customer }) };
}

for (const [device, width, height] of [["desktop", 1280, 900], ["phone", 390, 844]] as const) {
  test(`edit an RFQ, then move it on from its card (${device})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { tag, customer, stored, card } = await company(page, "new");
    await page.goto("/rfq");
    await card().getByRole("button", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit RFQ" });
    await expect(dialog.getByLabel("Material")).toHaveValue("EN24T bar");
    await expect(dialog.getByLabel("Quantity")).toHaveValue("");
    await dialog.getByLabel("Description").fill(`Stepped shafts ${tag}`);
    await dialog.getByLabel("Quantity").fill("12");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("RFQ updated")).toBeVisible();
    await expect(card()).toContainText(`Stepped shafts ${tag}`);
    expect(await stored()).toEqual({ description: `Stepped shafts ${tag}`, quantity: 12, material: "EN24T bar", status: "new" });

    const move = card().getByRole("combobox", { name: `Move RFQ from ${customer}` });
    await move.selectOption("clarification");
    await expect(page.getByText("Moved to Clarification")).toBeVisible();
    await expect(card().getByRole("button", { name: "Clarify" })).toBeVisible();
    await move.selectOption("ready");
    await expect(page.getByText("Moved to Ready")).toBeVisible();
    await expect(card().getByRole("button", { name: "Clarify" })).toHaveCount(0);
    expect((await stored())!.status).toBe("ready");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  });
}

test("someone else saved first: the typed words stay and their change is not lost", async ({ page }) => {
  const { org, rfqId, stored, card } = await company(page, "new");
  await page.goto("/rfq");
  await card().getByRole("button", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit RFQ" });
  await dialog.getByLabel("Description").fill("Mine");
  // A signed-in person's change, as in real use: the database moves the version on for people, not for the service account.
  const theirs = await (await signedInClient(org.admin)).from("rfqs").update({ description: "Theirs" }).eq("id", rfqId).select("id");
  expect(theirs.error).toBeNull();
  expect(theirs.data).toHaveLength(1);
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Someone else has changed this RFQ. Close this and open it again to see their change.");
  await expect(dialog.getByLabel("Description")).toHaveValue("Mine");
  expect((await stored())!.description).toBe("Theirs");
});

test("a save whose answer is lost: pressing Save again says it is saved", async ({ page }) => {
  const { stored, card } = await company(page, "new");
  await page.goto("/rfq");
  await card().getByRole("button", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit RFQ" });
  await dialog.getByLabel("Description").fill("Mine");
  let lost = 0;
  await page.route("**/rest/v1/rfqs*", async (route) => {
    if (route.request().method() !== "PATCH" || lost) return route.fallback();
    lost += 1;
    await route.fetch();
    await route.abort("connectionreset");
  });
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Can't reach the server.");
  expect((await stored())!.description).toBe("Mine");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("RFQ updated")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(card()).toContainText("Mine");
});

test("a copied quote stays linked to its RFQ while the box is ticked", async ({ page }) => {
  const { tag, org, db, customer, rfqId } = await company(page, "ready");
  const ref = `QUO-CP-${tag}`;
  const { data: quote, error } = await db.from("quotes").insert({ organization_id: org.id, quote_ref: ref, customer, description: `Shafts ${tag}`, status: "draft", total_value: 0, rfq_id: rfqId }).select("id").single();
  expect(error).toBeNull();
  expect((await db.from("quote_line_items").insert({ organization_id: org.id, quote_id: quote!.id, position: 0, description: "Shaft", quantity: 1, unit_price: 50, vat_pct: 20 })).error).toBeNull();
  const copies = async () => (await db.from("quotes").select("customer, rfq_id").eq("organization_id", org.id).neq("id", quote!.id).order("created_at")).data;
  const openCopy = async () => {
    await page.goto(`/quotes?quote=${quote!.id}`);
    const details = page.getByRole("dialog", { name: /quote details/ });
    await details.getByRole("button", { name: "Copy", exact: true }).click();
    return page.getByRole("dialog", { name: `Copy of ${ref}` });
  };
  const box = (builder: ReturnType<Page["getByRole"]>) => builder.getByRole("checkbox", { name: /^Keep the link to the RFQ from / });

  const kept = await openCopy();
  await expect(box(kept)).toBeChecked();
  await kept.getByRole("button", { name: "Save Quote" }).click();
  await expect(kept).toBeHidden();
  expect(await copies()).toEqual([{ customer, rfq_id: rfqId }]);

  const unticked = await openCopy();
  await box(unticked).uncheck();
  await unticked.getByRole("button", { name: "Save Quote" }).click();
  await expect(unticked).toBeHidden();
  expect(await copies()).toEqual([{ customer, rfq_id: rfqId }, { customer, rfq_id: null }]);
});
