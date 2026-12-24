/**
 * Marking a purchase order's goods as received survives a reload and is stored in the right company: the other company's
 * order, even with the same reference, is left alone.
 */
import { expect, test } from "@playwright/test";

import { adminClient } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();

test("goods received: the status and time are stored for this company, survive a reload, and nothing else changes", async ({ page }) => {
  const ref = `PO-RCV-${w.runId.slice(0, 6)}`;
  const service = adminClient();
  const row = (org: string) => ({ organization_id: org, po_ref: ref, supplier: "Receipt Steel Ltd", total_value: 250, status: "issued", order_date: "2026-10-01", expected_delivery: "2026-10-09" });
  const { data: mine, error } = await service.from("purchase_orders").insert(row(w.tenants.alpha.id)).select("id").single();
  expect(error).toBeNull();
  const { data: theirs } = await service.from("purchase_orders").insert(row(w.tenants.beta.id)).select("id").single();

  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/purchase-orders");
  const received = page.getByRole("row").filter({ hasText: ref });
  page.once("dialog", (d) => { expect(d.message()).toContain("IN FULL"); void d.accept(); }); // marking received asks first
  await received.getByRole("button", { name: "Mark Received" }).click();
  await expect(page.getByText("1 purchase order(s) moved to Received")).toBeVisible();

  const stored = async (id: string) => (await service.from("purchase_orders").select("status, received_at, organization_id").eq("id", id).single()).data!;
  expect(await stored(mine!.id)).toMatchObject({ status: "received", organization_id: w.tenants.alpha.id });
  expect((await stored(mine!.id)).received_at).toBeTruthy();
  expect(await stored(theirs!.id)).toMatchObject({ status: "issued", received_at: null, organization_id: w.tenants.beta.id });

  // After a reload the order is still received: it has left the open list, and shows under Received with the button off.
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: ref })).toHaveCount(0);
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "All" }).click();
  const again = page.getByRole("row").filter({ hasText: ref });
  await expect(again).toContainText("received");
  await expect(again.getByRole("button", { name: "Mark Received" })).toBeDisabled();
  expect((await stored(mine!.id)).status).toBe("received");
});

test("an order marked received by mistake is put back: open and late again, its history kept, and it can be received again", async ({ page }) => {
  const ref = `PO-BACK-${w.runId.slice(0, 6)}`;
  const service = adminClient();
  const { data: made, error } = await service.from("purchase_orders")
    .insert({ organization_id: w.tenants.alpha.id, po_ref: ref, supplier: "Receipt Steel Ltd", total_value: 250, status: "sent", order_date: "2026-10-01", expected_delivery: "2026-10-09" }).select("id").single();
  expect(error).toBeNull();
  const stored = async () => (await service.from("purchase_orders").select("status, received_at, received_by, total_value").eq("id", made!.id).single()).data!;

  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/purchase-orders");
  const row = page.getByRole("row").filter({ hasText: ref });
  page.once("dialog", (d) => void d.accept());
  await row.getByRole("button", { name: "Mark Received" }).click();
  await expect(page.getByText("1 purchase order(s) moved to Received")).toBeVisible();
  expect((await stored()).status).toBe("received");

  await row.getByRole("button", { name: "View" }).click();
  await page.getByRole("button", { name: "Not received: put back" }).click();
  const question = page.getByRole("dialog", { name: `Put ${ref} back to not received?` });
  await question.getByRole("button", { name: "Leave as received" }).click();
  await expect(question).toHaveCount(0);
  expect((await stored()).status).toBe("received");
  await page.getByRole("button", { name: "Not received: put back" }).click();
  await question.getByRole("button", { name: "Put back" }).click();
  await expect(page.getByText(`${ref} is open again`)).toBeVisible();
  expect(await stored()).toEqual({ status: "sent", received_at: null, received_by: null, total_value: 250 });

  // The View box stays open on the order as it now is, with both changes in its history.
  const box = page.getByRole("dialog", { name: ref, exact: true });
  await expect(box.getByRole("button", { name: "Cancel order" })).toBeVisible();
  await box.getByRole("button", { name: /^Activity/ }).click();
  await expect(box.getByText("Status changed to sent").first()).toBeVisible();
  await expect(box.getByText("Status changed to received").first()).toBeVisible();

  await page.goto("/purchase-orders?filter=late");
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: "Mark Received" })).toBeEnabled();
});
