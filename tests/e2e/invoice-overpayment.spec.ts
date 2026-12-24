/**
 * A payment above what an invoice owes (proposal p207), in the browser. Update not applied: the old refusal, and no extra button on a paid
 * invoice. Applied: the amber question, Go back, Yes, the credit on the invoice at once, then an extra payment on the paid invoice.
 *
 * p207 is not on this stack (proposals are applied by hand), so its function is answered here (page.route) by writing the same payment and
 * invoice figures through SQL; the page, the list and the Customer credit panel then read the real database. What the function itself
 * refuses is proved in tests/db/invoice-overpayment-207.test.ts. invoice-payments.spec.ts keeps proving the old refusal on the real stack.
 * Must not change: the visible texts asserted here. Tenant alpha: receivables.spec asserts tenant beta's exact money owed.
 */
import { expect, test, type Page } from "@playwright/test";

import { withDb } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();
const RPC = "**/rest/v1/rpc/record_invoice_overpayment*";

const makeInvoice = (ref: string) => withDb(async (db) => {
  const org = w.tenants.alpha.id;
  const { rows } = await db.query(
    `insert into public.invoices (organization_id, invoice_ref, customer, subtotal, vat, total, status, amount_paid, due_date, vat_enabled)
     values ($1, $2, 'Overpaid Example Ltd', 100, 0, 100, 'issued', 0, '2099-01-31', false) returning id`, [org, ref]);
  await db.query("insert into public.invoice_line_items (organization_id, invoice_id, position, description, quantity, unit_price, vat_pct) values ($1, $2, 0, 'Machined bush', 1, 100, 0)", [org, rows[0].id]);
  return rows[0].id as string;
});

/** Answers p207's function: always refuses the empty "is it there?" question, otherwise records the payment as the function does. */
async function withUpdate(page: Page) {
  const calls: Record<string, unknown>[] = [];
  await page.route(RPC, async (route) => {
    const a = route.request().postDataJSON() as Record<string, unknown>;
    if (!a.p_request_id) return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: "22023", message: "A request id is required.", details: null, hint: null }) });
    calls.push(a);
    const saved = await withDb(async (db) => {
      await db.query("begin");
      try {
        await db.query("select set_config('quoteflow.invoice_payment', $1, true)", [a.p_invoice]);
        const { rows } = await db.query("insert into public.invoice_payments (organization_id, invoice_id, amount, paid_on, method, request_id, source) select organization_id, id, $2, $3, $4, $5, 'recorded' from public.invoices where id = $1 returning id", [a.p_invoice, a.p_amount, a.p_paid_on, a.p_method, a.p_request_id]);
        const now = await db.query("update public.invoices set amount_paid = amount_paid + $2, status = 'paid', paid_at = coalesce(paid_at, now()) where id = $1 returning amount_paid::float as paid, total::float as total", [a.p_invoice, a.p_amount]);
        await db.query("commit");
        return { payment_id: rows[0].id, amount_paid: now.rows[0].paid, balance_due: 0, customer_credit: now.rows[0].paid - now.rows[0].total, status: "paid" };
      } catch (err) {
        await db.query("rollback");
        throw err;
      }
    });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(saved) });
  });
  return calls;
}

test("update not applied: more than the balance is refused as before", async ({ page }) => {
  const ref = `INV-OVN-${w.runId}`;
  await makeInvoice(ref);
  // Answered as missing whether or not this stack has it.
  await page.route(RPC, (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ code: "PGRST202", message: "Could not find the function", details: null, hint: null }) }));
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  await page.getByRole("row").filter({ hasText: ref }).getByRole("button", { name: "Record payment" }).click();
  const dialog = page.getByRole("dialog", { name: `Record a payment on ${ref}` });
  await dialog.getByLabel("Amount received").fill("150");
  await dialog.getByRole("button", { name: "Save payment" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("That is more than the balance due (£100.00).");
  await expect(dialog.getByRole("button", { name: /^Yes, record/ })).toHaveCount(0);
});

test("update applied: asked, saved once, shown as customer credit; then an extra payment on the paid invoice", async ({ page }) => {
  const ref = `INV-OVY-${w.runId}`;
  await makeInvoice(ref);
  const calls = await withUpdate(page);
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  await page.getByRole("row").filter({ hasText: ref }).getByRole("button", { name: "Record payment" }).click();
  const dialog = page.getByRole("dialog", { name: `Record a payment on ${ref}` });
  await dialog.getByLabel("Amount received").fill("150");
  // A real double click on Save payment only asks.
  await dialog.getByRole("button", { name: "Save payment" }).dblclick();
  const question = dialog.getByRole("alert", { name: "More than is owed" });
  await expect(question).toContainText(`That is £50.00 more than ${ref} owes (£100.00).`);
  await expect(question.getByRole("button", { name: "Go back" })).toBeFocused();
  expect(calls).toHaveLength(0);
  await question.getByRole("button", { name: "Go back" }).click();
  await expect(question).toHaveCount(0);
  await dialog.getByRole("button", { name: "Save payment" }).click();
  await question.getByRole("button", { name: "Yes, record £150.00" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`${ref} paid in full - £150.00 received, £50.00 kept as customer credit`)).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ p_amount: 150, p_credit: 50, p_seen_paid: 0 });

  // The invoice is open with its credit; office can apply it, only an admin can refund it.
  const details = page.getByRole("dialog", { name: `${ref} invoice details` });
  await expect(details.getByRole("region", { name: "Customer credit" })).toContainText("Customer credit £50.00");

  await details.getByRole("button", { name: "Record extra payment" }).click();
  const extra = page.getByRole("dialog", { name: `Record a payment on ${ref}` });
  await expect(extra.getByLabel("Amount received")).toHaveValue("");
  await expect(extra.getByRole("button", { name: "Pay balance in full" })).toHaveCount(0);
  await extra.getByLabel("Amount received").fill("20");
  await extra.getByRole("button", { name: "Save payment" }).click();
  await extra.getByRole("button", { name: "Yes, record £20.00" }).click();
  await expect(page.getByText(`£20.00 recorded on ${ref} and kept as customer credit`)).toBeVisible();
  expect(calls[1]).toMatchObject({ p_amount: 20, p_credit: 20, p_seen_paid: 150 });
});

test("fits a phone: the question and both answers are on screen", async ({ page }) => {
  const ref = `INV-OVP-${w.runId}`;
  await makeInvoice(ref);
  await withUpdate(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/invoices");
  await page.getByText(ref).first().scrollIntoViewIfNeeded();
  await page.locator("tr, li, article").filter({ hasText: ref }).first().getByRole("button", { name: "Record payment" }).click();
  const dialog = page.getByRole("dialog", { name: `Record a payment on ${ref}` });
  await dialog.getByLabel("Amount received").fill("150");
  await dialog.getByRole("button", { name: "Save payment" }).click();
  for (const name of ["Go back", "Yes, record £150.00"]) await expect(dialog.getByRole("button", { name })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
