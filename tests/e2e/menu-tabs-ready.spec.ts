/**
 * Going between the tabs in the side menu. What an office user does:
 *   1. Moves the mouse to the menu and clicks a tab: its page is there at once, without waiting for the server. The same for the tab after it, and
 *      for going back to the first.
 *   2. Leaves Tolra open and doesn't touch it: the menu asks the server for nothing by itself, so the 12-hour sign-out still counts.
 *   3. Was signed out by the server meanwhile, and clicks a tab: the sign-in page. They sign in again there: the dashboard opens and the tabs work,
 *      and no list kept from before the sign-out is shown.
 *   4. Someone from another company signs in on that page instead: they see their own company's name, not the one before.
 *   5. Was made an admin while Tolra was open, and clicks a tab: the two-step set-up. They type the code: the dashboard opens and the tabs work.
 * Synthetic data only. Each test has its own login, so ending its session disturbs no other spec.
 */
import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { generatePassword } from "@/lib/password";

import { adminClient, withDb, SEEN_TOUR_METADATA } from "../support/fixtures";
import { totpCode } from "../support/totp";
import { signIn, world } from "./helpers";
import { E2E_MFA_PORT } from "./paths";

const w = world();

async function newOfficeLogin(tenant: "alpha" | "beta" = "beta") {
  const email = `tabs.${randomUUID().slice(0, 8)}.${w.runId}@example.test`;
  const password = generatePassword(14);
  const admin = adminClient();
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: SEEN_TOUR_METADATA });
  if (error || !data.user) throw new Error(error?.message);
  const { error: addError } = await admin.rpc("add_member", { p_org: w.tenants[tenant].id, p_email: email, p_role: "office" });
  if (addError) throw new Error(addError.message);
  return { id: data.user.id, email, password, role: "office" as const };
}

/** Fills in the sign-in page that is on screen and waits for the dashboard. */
async function signInHere(page: Page, user: { email: string; password: string }) {
  await page.getByLabel("Username or email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await expect(page.locator("main h1")).toBeVisible();
}

/** Marks the document, so a test can tell that the page was never loaded afresh: that would empty the memory by itself and prove nothing. */
const markDocument = (page: Page) => page.evaluate(() => { (window as unknown as { __sameDocument?: boolean }).__sameDocument = true; });
const sameDocument = (page: Page) => page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true);

/** The page a request asks the server for ("/quotes"), or null for anything else. Counted by its answer ("response"): Chromium doesn't always send
 *  the "finished" signal for a page fetched ahead. */
const pageAsked = (address: string) => { const url = new URL(address); return url.searchParams.has("_rsc") ? url.pathname : null; };
const menuOf = (page: Page) => page.locator("aside").getByRole("navigation");

/** The mouse crosses the menu, as on the way to a tab. */
async function moveOverMenu(page: Page) {
  const box = (await menuOf(page).boundingBox())!;
  await page.mouse.move(box.x + 400, box.y + 60);
  await page.mouse.move(box.x + 120, box.y + 60, { steps: 6 });
}

test("a click on a tab shows its page at once, and so does going back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, await newOfficeLogin());
  const ready = new Set<string>();
  page.on("response", (response) => { const path = pageAsked(response.url()); if (path && response.ok()) ready.add(path); });
  await expect(menuOf(page).getByRole("link", { name: "Quotes", exact: true })).toBeVisible();
  await moveOverMenu(page);
  const tabs: Array<[label: string, path: string]> = [
    ["Quotes", "/quotes"], ["Invoicing", "/invoices"], ["Job Board", "/jobs"], ["Purchase Orders", "/purchase-orders"], ["Delivery Notes", "/delivery-notes"], ["Customers", "/customers"], ["Suppliers", "/suppliers"],
  ];
  await expect.poll(() => tabs.filter(([, path]) => !ready.has(path)), { timeout: 20_000 }).toEqual([]);

  // From here on the server answers no page request: a click that needed one would never show its page.
  await page.route((url) => url.searchParams.has("_rsc"), () => undefined);
  for (const [label, path] of [...tabs, tabs[0], tabs[1]]) {
    await menuOf(page).getByRole("link", { name: label, exact: true }).click();
    await expect(page, label).toHaveURL(new RegExp(`${path}$`), { timeout: 5_000 });
    await expect(page.locator("main h1"), label).toBeVisible({ timeout: 5_000 });
  }
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("left open and untouched, the menu asks the server for no page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, await newOfficeLogin());
  const asked: string[] = [];
  // The bell in the top bar is a link of its own, which gets Needs Approval ready when it is drawn: not the menu's doing.
  page.on("request", (request) => { const path = pageAsked(request.url()); if (path && path !== "/approval") asked.push(path); });
  await page.goto("/customers");
  await expect(page.locator("main h1")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(4_000);
  expect(asked).toEqual([]);
  // As soon as the mouse is used over the menu its pages are asked for, each once (Suppliers is the last), and then it stops.
  await moveOverMenu(page);
  await expect.poll(() => asked.includes("/suppliers"), { timeout: 15_000 }).toBe(true);
  const once = [...asked];
  expect(once).toContain("/quotes");
  expect(new Set(once).size).toBe(once.length);
  await moveOverMenu(page);
  await page.waitForTimeout(3_000);
  expect(asked).toEqual(once);
});

test("signed out by the server: a tab opens the sign-in page, and after signing in again nothing kept from before is used", async ({ page }) => {
  const admin = adminClient();
  const customer = `Kept Before ${w.runId}`;
  expect((await admin.from("customers").insert({ organization_id: w.tenants.beta.id, name: customer })).error).toBeNull();
  const user = await newOfficeLogin();
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, user);
  await page.goto("/customers");
  await expect(page.locator("main").getByText(customer).first()).toBeVisible();
  await markDocument(page);

  await withDb((db) => db.query("delete from auth.sessions where user_id = $1", [user.id]));
  // Every tab the menu gets ready is now answered with "sign in again".
  let toSignIn = 0;
  page.on("response", (response) => { if (new URL(response.url()).pathname === "/login") toSignIn += 1; });
  await moveOverMenu(page);
  await expect.poll(() => toSignIn, { timeout: 15_000 }).toBeGreaterThan(1);
  await menuOf(page).getByRole("link", { name: "Suppliers", exact: true }).click();
  await page.waitForURL(/\/login/, { timeout: 30_000 });
  await expect(page.getByLabel("Username or email")).toBeVisible();
  // Opened inside the app, so what was in memory is still the frame's to forget.
  expect(await sameDocument(page)).toBe(true);

  await signInHere(page, user);
  expect(await sameDocument(page)).toBe(true);
  // The tab they wanted opens; the answer kept from before the sign-in would have sent them back to the sign-in page.
  await menuOf(page).getByRole("link", { name: "Suppliers", exact: true }).click();
  await expect(page).toHaveURL(/\/suppliers$/);
  await expect(page.locator("main h1")).toBeVisible();

  // Customers was read before the sign-out: with its new read held back, the old rows are not there.
  await page.route("**/rest/v1/customers*", () => undefined);
  await menuOf(page).getByRole("link", { name: "Customers", exact: true }).click();
  await expect(page).toHaveURL(/\/customers$/);
  await expect(page.locator("main h1")).toBeVisible();
  await page.waitForTimeout(1_000);
  await expect(page.locator("main").getByText(customer)).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("someone from another company signs in where the last person was signed out: their own company's name is shown", async ({ page }) => {
  const { alpha, beta } = w.tenants;
  const first = await newOfficeLogin("beta");
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, first);
  await expect(page.locator("aside").getByText(beta.name).first()).toBeVisible();
  await markDocument(page);

  await withDb((db) => db.query("delete from auth.sessions where user_id = $1", [first.id]));
  await menuOf(page).getByRole("link", { name: "Suppliers", exact: true }).click();
  await page.waitForURL(/\/login/, { timeout: 30_000 });
  await signInHere(page, await newOfficeLogin("alpha"));
  expect(await sameDocument(page)).toBe(true);
  await expect(page.locator("aside").getByText(alpha.name).first()).toBeVisible();
  await expect(page.locator("aside").getByText(beta.name)).toHaveCount(0);
});

test("made an admin while Tolra is open: after setting up two-step sign-in the dashboard opens, not the set-up again", async ({ page }) => {
  const base = `http://localhost:${E2E_MFA_PORT}`; // the copy of the app that asks every admin for the second step
  const person = await newOfficeLogin();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/login`);
  await signInHere(page, person);
  await page.goto(`${base}/customers`);
  await expect(page.locator("main h1")).toBeVisible();

  await withDb((db) => db.query("update public.organization_members set role = 'admin' where user_id = $1", [person.id]));
  // Every tab the menu gets ready, the dashboard with them, is now answered with "set up two-step sign-in".
  let toSetUp = 0;
  page.on("response", (response) => { if (new URL(response.url()).pathname === "/mfa") toSetUp += 1; });
  await moveOverMenu(page);
  await expect.poll(() => toSetUp, { timeout: 15_000 }).toBeGreaterThan(8);
  await menuOf(page).getByRole("link", { name: "Quotes", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Set up two-step sign-in" })).toBeVisible({ timeout: 30_000 });

  const secret = (await page.getByTestId("mfa-secret").textContent())!.trim();
  await page.getByLabel("6-digit code").fill(totpCode(secret));
  await page.getByRole("button", { name: "Turn on and continue" }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 });
  await expect(page.locator("main h1")).toBeVisible();
  await menuOf(page).getByRole("link", { name: "Quotes", exact: true }).click();
  await expect(page).toHaveURL(/\/quotes$/);
  await expect(page.locator("main h1")).toBeVisible();
});
