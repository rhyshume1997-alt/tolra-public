/**
 * Taking a purchase order back from its View box, as an office user: cancel an issued order with a reason, reopen it, and delete a draft.
 * A part received order with no goods receipt says so. Nothing is e-mailed by any of it, and a cancelled order can't be e-mailed even by a box left open somewhere else.
 */
import { expect, test } from "@playwright/test";

import { adminClient } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();

test("cancel with a reason, then reopen: the status, notes, history and late list follow, and no e-mail can go", async ({ page }) => {
  const ref = `PO-CXL-${w.runId.slice(0, 6)}`;
  const service = adminClient();
  const { data: made, error } = await service.from("purchase_orders")
    .insert({ organization_id: w.tenants.alpha.id, po_ref: ref, supplier: "Cancel Steel Ltd", total_value: 250, status: "issued", notes: "Ring first", order_date: "2026-10-01", expected_delivery: "2026-10-09" }).select("id").single();
  expect(error).toBeNull();
  // Another late order, which stays on the late list: once it is there, the list has been read.
  const other = `PO-CXO-${w.runId.slice(0, 6)}`;
  expect((await service.from("purchase_orders").insert({ organization_id: w.tenants.alpha.id, po_ref: other, supplier: "Cancel Steel Ltd", total_value: 10, status: "issued", order_date: "2026-10-01", expected_delivery: "2026-10-09" })).error).toBeNull();
  const stored = async () => (await service.from("purchase_orders").select("status, notes").eq("id", made!.id).single()).data!;
  const mails = async () => (await service.from("email_history").select("id", { count: "exact" }).eq("organization_id", w.tenants.alpha.id)).count;
  const mailsBefore = await mails();

  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/purchase-orders?filter=late");
  const row = page.getByRole("row").filter({ hasText: ref });
  await expect(row).toBeVisible();
  await page.goto("/purchase-orders");
  await row.getByRole("button", { name: "View" }).click();
  const box = page.getByRole("dialog", { name: ref, exact: true });
  await box.getByRole("button", { name: "Cancel order" }).click();
  const question = page.getByRole("dialog", { name: `Cancel ${ref}?` });
  await expect(question.getByRole("button", { name: "Cancel order" })).toBeDisabled();
  await question.getByLabel(/^Why\?/).fill("Ordered twice");
  await question.getByRole("button", { name: "Keep order" }).click();
  await expect(question).toHaveCount(0);
  expect(await stored()).toEqual({ status: "issued", notes: "Ring first" });
  await box.getByRole("button", { name: "Cancel order" }).click();
  await question.getByLabel(/^Why\?/).fill("Ordered twice");
  await question.getByRole("button", { name: "Cancel order" }).click();
  await expect(page.getByText(`${ref} cancelled. Tell the supplier if they already have it.`)).toBeVisible();
  const cancelled = await stored();
  expect(cancelled.status).toBe("cancelled");
  expect(cancelled.notes).toMatch(/^Ring first\nCancelled \d{2}\/\d{2}\/\d{4}: Ordered twice$/);
  await box.getByRole("button", { name: /^Activity/ }).click();
  await expect(box.getByText("Status changed to cancelled").first()).toBeVisible();
  await expect(box.getByRole("button", { name: "Email to supplier" })).toHaveCount(0);

  // As an e-mail box left open on another screen would.
  const refused = await page.evaluate(async (id) => {
    const res = await fetch("/api/email/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "purchase_order", record_id: id, to: ["orders@supplier.test"], subject: "Order", text: "Hello", idempotency_key: "po-cancel-fixture-1" }) });
    return { status: res.status, error: ((await res.json()) as { error?: string }).error };
  }, made!.id);
  expect(refused).toEqual({ status: 409, error: "This purchase order was cancelled, so it can't be sent." });

  // A note added under the cancel line, as Edit allows on a cancelled order: reopening keeps it and still takes the cancel line off.
  expect((await service.from("purchase_orders").update({ notes: `${cancelled.notes}\nSupplier rang` }).eq("id", made!.id)).error).toBeNull();
  await page.goto("/purchase-orders?filter=late");
  await expect(page.getByRole("row").filter({ hasText: other })).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.goto("/purchase-orders");
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "All" }).click();
  await page.getByRole("group", { name: "Filters" }).getByRole("button", { name: "Cancelled" }).click();
  await expect(row.getByRole("button", { name: "Mark Received" })).toBeDisabled();
  await row.getByRole("button", { name: "View" }).click();
  await box.getByRole("button", { name: "Reopen order" }).click();
  await page.getByRole("dialog", { name: `Reopen ${ref}?` }).getByRole("button", { name: "Reopen order" }).click();
  await expect(page.getByText(`${ref} is open again`)).toBeVisible();
  expect(await stored()).toEqual({ status: "issued", notes: "Ring first\nSupplier rang" });
  expect(await mails()).toBe(mailsBefore);
});

test("a part received order with no goods receipt, as an import leaves it, isn't told to void one", async ({ page }) => {
  const ref = `PO-PRT-${w.runId.slice(0, 6)}`;
  expect((await adminClient().from("purchase_orders")
    .insert({ organization_id: w.tenants.alpha.id, po_ref: ref, supplier: "Cancel Steel Ltd", total_value: 250, status: "partial_received", order_date: "2026-12-01" })).error).toBeNull();
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/purchase-orders");
  await page.getByRole("row").filter({ hasText: ref }).getByRole("button", { name: "View" }).click();
  const box = page.getByRole("dialog", { name: ref, exact: true });
  await expect(box.getByTestId("po-undo-part-received")).toHaveText("This order is marked part received but has no goods receipt in Tolra, so it can't be cancelled here.");
  await expect(box.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
});

test("Delete draft removes the draft and closes its box", async ({ page }) => {
  const ref = `PO-DEL-${w.runId.slice(0, 6)}`;
  const service = adminClient();
  const { data: made, error } = await service.from("purchase_orders")
    .insert({ organization_id: w.tenants.alpha.id, po_ref: ref, supplier: "Cancel Steel Ltd", total_value: 250, status: "draft", order_date: "2026-10-01" }).select("id").single();
  expect(error).toBeNull();
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/purchase-orders");
  const row = page.getByRole("row").filter({ hasText: ref });
  await row.getByRole("button", { name: "View" }).click();
  await page.getByRole("dialog", { name: ref, exact: true }).getByRole("button", { name: "Delete draft" }).click();
  await page.getByRole("dialog", { name: `Delete draft ${ref}?` }).getByRole("button", { name: "Delete draft" }).click();
  await expect(page.getByText(`Draft ${ref} deleted`)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect((await service.from("purchase_orders").select("id").eq("id", made!.id)).data).toEqual([]);
});
