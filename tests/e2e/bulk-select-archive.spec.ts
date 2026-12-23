/**
 * BOUNDARY (modules 3 and 4, list pages): ticking many rows at once and archiving them. Inputs: made-up records in a company of its own, so the counts
 * are exactly this spec's. Output: pass / fail only. What an office user does:
 *   1. On Invoices, ticks one row and Shift-clicks another: those two and every row between them are ticked, no others. The same again unticks a range.
 *   2. On a list longer than 100, "Select this page" ticks only the 100 rows shown; "Select all filtered" ticks every one.
 *   3. Presses "Archive selected". It asks first and Cancel changes nothing. Confirming archives exactly those: they leave Open and are under Archived.
 *   4. Ticks them under Archived and presses "Restore selected": they are back under Open. The same on Quotes and Purchase Orders.
 * A workshop user and a viewer tick the same rows and are offered no archive button.
 * Must not change: what was archived is checked in the database, not only on screen, and the records themselves are never changed or deleted.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { generatePassword } from "@/lib/password";

import { adminClient, createSoloTenant, SEEN_TOUR_METADATA, type Role, type SyntheticUser } from "../support/fixtures";
import { signIn, world } from "./helpers";

const INVOICES = 120;
const DAY = 86_400_000;
type Seeded = { id: string; ref: string };

let org = "";
const users = {} as Record<Exclude<Role, "admin">, SyntheticUser>;
/** Newest first, as the lists show them. */
let invoices: Seeded[] = [];
let quotes: Seeded[] = [];
let orders: Seeded[] = [];
const NOTE = "DN-BK-1";
const JOB = "J-BK-1";

async function seed(table: string, refColumn: string, rows: Record<string, unknown>[]): Promise<Seeded[]> {
  const { data, error } = await adminClient().from(table).insert(rows.map((row) => ({ organization_id: org, ...row }))).select(`id, ${refColumn}`);
  expect(error, table).toBeNull();
  const saved = data as unknown as Record<string, string>[];
  return rows.map((row) => ({ id: saved.find((one) => one[refColumn] === row[refColumn])!.id, ref: String(row[refColumn]) }));
}

test.beforeAll(async () => {
  const { runId } = world();
  const admin = adminClient();
  // A fresh label each time: a worker started again after a failure runs this again, and a company's address and its people's e-mails must be new.
  const label = `bulk-${randomUUID().slice(0, 6)}`;
  org = (await createSoloTenant(runId, label)).id;
  for (const role of ["office", "workshop", "viewer"] as const) {
    const email = `${role}.${label}.${runId}@example.test`;
    const password = generatePassword(16);
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { ...SEEN_TOUR_METADATA, full_name: `Bulk ${role}` } });
    expect(error, role).toBeNull();
    const added = await admin.rpc("add_member", { p_org: org, p_email: email, p_role: role });
    expect(added.error, role).toBeNull();
    users[role] = { id: data.user!.id, email, password, role };
  }
  const day = (n: number) => new Date(Date.UTC(2026, 5, 30) - n * DAY).toISOString().slice(0, 10);
  const number = (n: number) => String(n + 1).padStart(3, "0");
  invoices = await seed("invoices", "invoice_ref", Array.from({ length: INVOICES }, (_, n) => ({
    invoice_ref: `INV-BK-${number(n)}`, customer: "Acme Bulk Ltd", status: "sent", invoice_date: day(n), due_date: "2099-01-31", subtotal: 100, vat: 20, total: 120, vat_enabled: true,
  })));
  quotes = await seed("quotes", "quote_ref", Array.from({ length: 4 }, (_, n) => ({
    quote_ref: `QUO-BK-${number(n)}`, customer: "Acme Bulk Ltd", description: "Brackets", total_value: 120, status: "sent", valid_until: "2099-12-31", created_at: `${day(n)}T12:00:00Z`,
  })));
  orders = await seed("purchase_orders", "po_ref", Array.from({ length: 4 }, (_, n) => ({ po_ref: `PO-BK-${number(n)}`, po_number: `PO-BK-${number(n)}`, supplier: "Bulk Steel Ltd", order_date: day(n) })));
  await seed("delivery_notes", "dn_number", [{ dn_number: NOTE, customer: "Acme Bulk Ltd", delivery_date: day(0), status: "pending" }]);
  await seed("jobs", "job_no", [{ job_no: JOB, customer: "Acme Bulk Ltd", description: "Brackets", due_date: "2099-01-05", date_required: "2099-01-05" }]);
});

const tick = (page: Page, ref: string) => page.getByRole("checkbox", { name: `Select ${ref}`, exact: true });
const shiftClick = (page: Page, ref: string) => tick(page, ref).click({ modifiers: ["Shift"] });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Selection and export" });
const press = (page: Page, name: string) => toolbar(page).getByRole("button", { name, exact: true }).click();
const show = (page: Page, name: string) => page.getByRole("group", { name: "Show", exact: true }).getByRole("button", { name, exact: true });
const refsOf = (rows: Seeded[]) => rows.map((row) => row.ref);
/** The rows ticked on screen, top to bottom (the header's box is not a row). */
const tickedRows = (page: Page) => page.getByRole("checkbox", { name: /^Select [A-Z]+-BK-\d+$/, checked: true })
  .evaluateAll((boxes) => boxes.map((box) => box.getAttribute("aria-label")!.replace("Select ", "")));
const expectTicked = (page: Page, refs: string[]) => expect.poll(() => tickedRows(page)).toEqual(refs);

/** The archive choices the database holds for this company's records of one kind, in id order. */
async function choices(table: string) {
  const { data, error } = await adminClient().from("record_archive_state").select("record_id, state").eq("organization_id", org).eq("record_table", table);
  expect(error).toBeNull();
  return data!.map((row) => `${row.record_id} ${row.state}`).sort();
}
const archivedChoices = (rows: Seeded[]) => rows.map((row) => `${row.id} archived`).sort();
async function records(table: string) {
  const { data, error } = await adminClient().from(table).select("*").eq("organization_id", org).order("id");
  expect(error).toBeNull();
  return data!;
}

test("Invoices: Shift-click ticks exactly the rows between two clicks, and unticks them the same way", async ({ page }) => {
  await signIn(page, users.office);
  await page.goto("/invoices");
  await tick(page, invoices[2].ref).click();
  await expectTicked(page, [invoices[2].ref]);
  await shiftClick(page, invoices[6].ref);
  await expectTicked(page, refsOf(invoices.slice(2, 7)));
  await expect(toolbar(page).getByRole("status")).toContainText(`5 selected of ${INVOICES} filtered records`);

  // Unticks from the fourth to the sixth, clicked from the bottom up; the ticks either side stay.
  await tick(page, invoices[5].ref).click();
  await expectTicked(page, refsOf([invoices[2], invoices[3], invoices[4], invoices[6]]));
  await shiftClick(page, invoices[3].ref);
  await expectTicked(page, refsOf([invoices[2], invoices[6]]));
  await expect(toolbar(page).getByRole("status")).toContainText(`2 selected of ${INVOICES} filtered records`);
  expect(await choices("invoices")).toEqual([]);
});

test("Invoices: Select this page takes the 100 rows shown, Select all filtered takes every one", async ({ page }) => {
  await signIn(page, users.office);
  await page.goto("/invoices");
  const bar = page.getByTestId("invoices-pagination");
  await expect(bar).toContainText(`Showing 100 of ${INVOICES} invoices`);
  await press(page, "Select this page (100)");
  await expect(toolbar(page).getByRole("status")).toContainText(`100 selected of ${INVOICES} filtered records`);
  await expect(page.getByTestId("bulk-note")).toContainText("100 rows are ticked");
  // The rows that were not shown come up unticked.
  await bar.getByRole("button", { name: "Show 20 more" }).click();
  await expect(tick(page, invoices[INVOICES - 1].ref)).toBeVisible();
  await expectTicked(page, refsOf(invoices.slice(0, 100)));

  // Back to 100 rows shown: ticking all takes the 20 that are not drawn as well.
  await page.reload();
  await expect(bar).toContainText(`Showing 100 of ${INVOICES} invoices`);
  await press(page, `Select all ${INVOICES} filtered`);
  await expect(toolbar(page).getByRole("status")).toContainText(`${INVOICES} selected of ${INVOICES} filtered records`);
  await bar.getByRole("button", { name: "Show 20 more" }).click();
  await expectTicked(page, refsOf(invoices));
  await press(page, "Clear selection");
  await expectTicked(page, []);
});

const LISTS = [
  { path: "/invoices", table: "invoices", many: "invoices", rows: () => invoices, view: null },
  { path: "/quotes", table: "quotes", many: "quotes", rows: () => quotes, view: "Table" },
  { path: "/purchase-orders", table: "purchase_orders", many: "purchase orders", rows: () => orders, view: "Table" },
];

for (const list of LISTS) {
  test(`${list.path}: Archive selected asks first, archives exactly the ticked ones, and Restore selected brings them back`, async ({ page }) => {
    const all = list.rows();
    const chosen = all.slice(1, 3);
    const total = all.length;
    const before = await records(list.table);
    expect(before).toHaveLength(total);
    await signIn(page, users.office);
    await page.goto(list.path);
    if (list.view) await page.getByRole("button", { name: list.view, exact: true }).click();
    await expect(show(page, `Open (${total})`)).toBeVisible();
    await expect(toolbar(page).getByRole("button", { name: "Archive selected", exact: true })).toBeDisabled();
    await tick(page, chosen[0].ref).click();
    await shiftClick(page, chosen[1].ref);
    await expectTicked(page, refsOf(chosen));

    const ask = page.getByRole("dialog", { name: `Archive 2 ${list.many}?` });
    await press(page, "Archive selected (2)");
    await expect(ask).toContainText("Nothing is deleted");
    await expect(ask.getByTestId("archive-labels")).toHaveText(refsOf(chosen).join(", "));
    await ask.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(ask).toHaveCount(0);
    await expectTicked(page, refsOf(chosen));
    await expect(show(page, `Open (${total})`)).toBeVisible();
    expect(await choices(list.table)).toEqual([]);

    await press(page, "Archive selected (2)");
    await ask.getByRole("button", { name: `Archive 2 ${list.many}`, exact: true }).click();
    await expect(page.getByText(`2 ${list.many} archived. Nothing is deleted`)).toBeVisible();
    await expect(ask).toHaveCount(0);
    expect(await choices(list.table)).toEqual(archivedChoices(chosen));
    await expect(show(page, `Open (${total - 2})`)).toBeVisible();
    await expect(show(page, "Archived (2)")).toBeVisible();
    for (const row of chosen) await expect(tick(page, row.ref)).toHaveCount(0);
    for (const row of [all[0], all[3]]) await expect(tick(page, row.ref)).toBeVisible();
    await expect(toolbar(page).getByRole("status")).toContainText(`0 selected of ${total - 2} filtered records`);

    // Opened again, so what is under Archived comes from the database.
    await page.reload();
    await show(page, "Archived (2)").click();
    for (const row of chosen) await expect(tick(page, row.ref)).toBeVisible();
    await expect(tick(page, all[0].ref)).toHaveCount(0);
    await press(page, "Select all 2 filtered");
    await expectTicked(page, refsOf(chosen));
    await press(page, "Restore selected (2)");
    const back = page.getByRole("dialog", { name: `Restore 2 ${list.many}?` });
    await back.getByRole("button", { name: `Restore 2 ${list.many}`, exact: true }).click();
    await expect(page.getByText(`2 ${list.many} restored.`)).toBeVisible();
    // Archived by hand, so restoring removes the choice.
    expect(await choices(list.table)).toEqual([]);
    await expect(show(page, "Archived (0)")).toBeVisible();
    await show(page, `Open (${total})`).click();
    for (const row of chosen) await expect(tick(page, row.ref)).toBeVisible();
    expect(await records(list.table)).toEqual(before);
  });
}

test("a workshop user and a viewer can tick rows but get no archive button; office gets one on the same rows", async ({ browser }) => {
  const CASES = [
    { path: "/delivery-notes", ref: NOTE, who: ["office", "workshop"] },
    { path: "/jobs", ref: JOB, who: ["office", "viewer"] },
  ] as const;
  for (const { path, ref, who } of CASES) {
    for (const role of who) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      await signIn(page, users[role]);
      await page.goto(path);
      await tick(page, ref).click();
      await expect(toolbar(page).getByRole("status"), `${role} ${path}`).toContainText("1 selected of 1 filtered");
      await expect(page.getByRole("button", { name: /^(Archive|Restore) selected/ }), `${role} ${path}`).toHaveCount(role === "office" ? 1 : 0);
      await context.close();
    }
  }
});
