/**
 * BOUNDARY (module 3, Sales Orders). Despatch through the browser: it asks first and Cancel saves nothing; Despatch Selected asks once for them all;
 * a despatched order can be put back to open and is then offered again for a delivery note.
 */
import { expect, test } from "@playwright/test";

import { adminClient } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();
const status = async (id: string) => (await adminClient().from("sales_orders").select("status").eq("id", id).single()).data?.status;

test("Despatch asks first, Despatch Selected asks once, and an order can be put back to open", async ({ page }) => {
  const refs = [1, 2].map((n) => `PO-DSP${n}-${w.runId}`);
  const ids: string[] = [];
  for (const ref of refs) {
    const { data, error } = await adminClient().from("sales_orders").insert({ organization_id: w.tenants.alpha.id, so_number: ref, customer_po: ref, customer: "E2E Despatch Co", total_value: 100, status: "open", order_date: new Date().toISOString().slice(0, 10) }).select("id").single();
    expect(error).toBeNull();
    ids.push(data!.id);
  }
  await signIn(page, w.tenants.alpha.users.admin);
  await page.goto("/sales-orders");
  const row = (ref: string) => page.getByRole("row").filter({ hasText: ref });

  await row(refs[0]).getByRole("button", { name: "Despatch", exact: true }).click();
  const one = page.getByRole("dialog", { name: `Mark ${refs[0]} as despatched?` });
  await expect(one).toContainText("nothing is emailed");
  await one.getByRole("button", { name: "Cancel" }).click();
  await expect(one).toBeHidden();
  expect(await status(ids[0])).toBe("open");

  for (const ref of refs) await page.getByRole("checkbox", { name: `Select ${ref}` }).check();
  await page.getByRole("button", { name: "Despatch Selected" }).click();
  const both = page.getByRole("dialog", { name: "Mark 2 sales orders as despatched?" });
  for (const ref of refs) await expect(both).toContainText(ref);
  await both.getByRole("button", { name: "Mark despatched" }).click();
  await expect(both).toBeHidden();
  await expect.poll(async () => [await status(ids[0]), await status(ids[1])]).toEqual(["despatched", "despatched"]);

  await row(refs[0]).getByRole("button", { name: "Put back to open" }).click();
  const back = page.getByRole("dialog", { name: `Put ${refs[0]} back to open?` });
  await back.getByRole("button", { name: "Put back to open" }).click();
  await expect(back).toBeHidden();
  await expect(row(refs[0]).getByRole("button", { name: "Despatch", exact: true })).toBeVisible(); // under Open again
  expect(await status(ids[0])).toBe("open");
  expect(await status(ids[1])).toBe("despatched");
});
