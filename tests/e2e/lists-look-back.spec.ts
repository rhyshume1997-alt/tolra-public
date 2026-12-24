/**
 * Looking back through quotes, sales orders, purchase orders and delivery notes. What an office user does, the same on each page (as on Invoices):
 *   1. Picks the customer (supplier, on Purchase Orders): only theirs are listed, newest first, each with its date and the month in words, so it can be
 *      matched to its e-mail.
 *   2. Picks a from and a to date: only the records of those days stay, both days included. Anything ticked is unticked, so nothing hidden is acted on.
 *   3. Presses Clear: everything is back. If nothing matches, "Show all" looks in Done and Archived too.
 * Synthetic data only (tenant alpha).
 */
import { expect, test } from "@playwright/test";

import { adminClient } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();

type List = {
  path: string; who: "Customer" | "Supplier"; date: string; status: RegExp;
  seed: (ref: string, name: string, day: string, done: boolean) => { table: string; row: Record<string, unknown> };
};

const LISTS: List[] = [
  {
    path: "/quotes", who: "Customer", date: "Quote date", status: /^\d+ selected of \d+ filtered/,
    // The May quote was made at half past midnight on 1 May in the UK, which is still 30 April in UTC: it is a May quote, and April must not find it.
    seed: (quote_ref, customer, day, done) => ({ table: "quotes", row: { quote_ref, customer, description: "Brackets", total_value: 120, status: done ? "accepted" : "sent", valid_until: "2099-12-31", created_at: day === "2025-05-01" ? "2025-04-30T23:30:00Z" : `${day}T12:00:00Z` } }),
  },
  {
    path: "/sales-orders", who: "Customer", date: "Order date", status: /^\d+ selected of \d+ filtered/,
    seed: (so_number, customer, day, done) => ({ table: "sales_orders", row: { so_number, customer, order_date: day, total_value: 120, status: done ? "closed" : "open", ...(done ? { delivery_date: day } : {}) } }),
  },
  {
    path: "/purchase-orders", who: "Supplier", date: "Order date", status: /^\d+ selected of \d+ filtered/,
    seed: (po_ref, supplier, day, done) => ({ table: "purchase_orders", row: { po_ref, po_number: po_ref, supplier, order_date: day, ...(done ? { status: "received", received_at: "2024-09-09T09:00:00Z" } : {}) } }),
  },
  {
    path: "/delivery-notes", who: "Customer", date: "Delivery date", status: /^\d+ selected of \d+ filtered/,
    seed: (dn_number, customer, day, done) => ({ table: "delivery_notes", row: { dn_number, customer, delivery_date: day, status: done ? "delivered" : "pending" } }),
  },
];

for (const list of LISTS) {
  test(`${list.path}: find by ${list.who.toLowerCase()} and date, newest first, with the month in words`, async ({ page }, testInfo) => {
    const slug = list.path.slice(1, 3).toUpperCase();
    const name = `Look Back ${slug} ${w.runId}`;
    const refs = { march: `${slug}-MAR-${w.runId}`, may: `${slug}-MAY-${w.runId}`, april: `${slug}-APR-${w.runId}`, old: `${slug}-OLD-${w.runId}`, other: `${slug}-OTH-${w.runId}` };
    for (const [ref, who, day, done] of [[refs.march, name, "2025-03-31", false], [refs.may, name, "2025-05-01", false], [refs.april, name, "2025-04-30", false], [refs.old, name, "2024-09-08", true], [refs.other, `${name} Other`, "2025-04-30", false]] as const) {
      const { table, row } = list.seed(ref, who, day, done);
      expect((await adminClient().from(table).insert({ organization_id: w.tenants.alpha.id, ...row })).error, ref).toBeNull();
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await signIn(page, w.tenants.alpha.users.office);
    await page.goto(list.path);
    await page.getByRole("button", { name: "Table", exact: true }).click();

    const box = page.getByRole("combobox", { name: list.who, exact: true });
    const rows = page.getByRole("row").filter({ hasText: name });
    await box.selectOption({ label: `${name} (3)` });
    await expect(rows).toHaveCount(3);
    expect((await rows.allTextContents()).map((text) => text.match(/\d\d\/\d\d\/2025(March|April|May) 2025/)?.[0])).toEqual(["01/05/2025May 2025", "30/04/2025April 2025", "31/03/2025March 2025"]);
    await expect(page.getByRole("button", { name: "Open (3)" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Done|Archived) \(1\)$/ })).toBeVisible();

    await page.getByRole("checkbox", { name: `Select ${refs.may}`, exact: true }).check();
    await page.getByLabel(`${list.date} from`).fill("2025-04-01");
    await page.getByLabel(`${list.date} to`).fill("2025-04-30");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(refs.april);
    await expect(page.getByRole("status").filter({ hasText: list.status })).toContainText("0 selected of 1 filtered");
    await page.screenshot({ path: testInfo.outputPath("look-back.png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // A finished one from September 2024 isn't under Open: Show all finds it without picking the customer and dates again.
    await page.getByLabel(`${list.date} from`).fill("2024-09-01");
    await page.getByLabel(`${list.date} to`).fill("2024-09-30");
    await expect(rows).toHaveCount(0);
    await page.getByRole("button", { name: "Show all", exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(refs.old);
    await expect(rows).toContainText("September 2024");
    // The longest month name stays inside its column, on an office screen and on a big one.
    for (const width of [1280, 1100, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(rows.locator('td[data-label$="Date"]').filter({ hasText: "September 2024" })).toBeVisible();
      expect(await rows.locator('td[data-label$="Date"]').evaluateAll((cells) => cells.filter((cell) => cell.scrollWidth > cell.clientWidth + 1).map((cell) => cell.textContent)), `${width}px wide`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}px wide`).toBe(true);
    }
    if (list.path === "/purchase-orders") await expect(rows).toContainText("Received 09/09/2024");

    await page.getByRole("button", { name: `Clear ${list.who.toLowerCase()} and dates` }).click();
    await expect(box).toHaveValue("");
    await expect(page.getByRole("row").filter({ hasText: refs.other })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await box.scrollIntoViewIfNeeded();
    await box.selectOption(name.toLowerCase());
    await expect(page.getByText("April 2025", { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("phone.png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  });
}
