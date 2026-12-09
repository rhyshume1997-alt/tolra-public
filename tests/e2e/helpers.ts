import { existsSync, readFileSync } from "node:fs";

import { expect, test, type Locator, type Page } from "@playwright/test";

import type { Role, SyntheticUser, SyntheticWorld } from "../support/fixtures";
import { E2E_WORLD_FILE } from "./paths";

let loaded: SyntheticWorld | null = null;

/**
 * The synthetic tenants global setup created for this run. Read on first use inside a test, never at import, so
 * listing the suite needs no backend.
 */
export function world(): SyntheticWorld {
  return new Proxy({} as SyntheticWorld, {
    get(_target, key) {
      if (!loaded) {
        if (!existsSync(E2E_WORLD_FILE)) {
          // Most often a spec read the world at import (module scope). `npm run test:e2e:list` (CI's collection step) runs
          // with no world file, so build run-specific values inside tests or hooks, not at the top of a spec file.
          throw new Error(`${E2E_WORLD_FILE} not found: the synthetic world exists only after global setup. Don't read world() at module scope in a spec; read it inside a test or hook.`);
        }
        loaded = JSON.parse(readFileSync(E2E_WORLD_FILE, "utf8")) as SyntheticWorld;
      }
      return loaded[key as keyof SyntheticWorld];
    },
  });
}

const VIEW_BUTTON: Record<Role, string> = { admin: "Continue as Admin", office: "Continue as Office", workshop: "Continue as Workshop", viewer: "" };

let ipCounter = 0;

/**
 * Each browser session gets its own client address (the platform's x-real-ip header), as separate staff devices
 * would. Without it the whole suite signs in from one address and hits the per-address sign-in limit.
 */
export async function asSeparateDevice(page: Page) {
  ipCounter += 1;
  const n = (process.pid % 200) * 1000 + ipCounter;
  await page.setExtraHTTPHeaders({ "x-real-ip": `10.${Math.floor(n / 65536) % 256}.${Math.floor(n / 256) % 256}.${n % 256}` });
}

/** Signs in through the real sign-in form and lands on the dashboard. */
export async function signIn(page: Page, user: SyntheticUser) {
  await asSeparateDevice(page);
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/(select-role|dashboard)/, { timeout: 45_000 });
  if (page.url().includes("/select-role")) {
    await page.getByRole("button", { name: VIEW_BUTTON[user.role] }).click();
    await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  }
  await expect(page).toHaveURL(/\/dashboard/);
}

let aal2Count = 0;

/**
 * A new admin of `tenant` who has passed the second step in the browser (aal2), on this page. Creating a user and giving or taking
 * admin (audit Z1), Set password, Reset two-step sign-in (093, audit item 4) and Disable sign-in always need it, even on this server
 * (REQUIRE_ADMIN_MFA off). The authenticator is enrolled through the Auth API; the code is entered on /mfa. An earlier sign-in on the
 * page is dropped first, or /login would send the browser straight back to the dashboard. Returns the page's request context.
 */
export async function aal2Admin(page: Page, tenant: "alpha" | "beta" = "alpha") {
  const { adminClient, signedInClient, SEEN_TOUR_METADATA } = await import("../support/fixtures");
  const { enrolTotp, totpCode } = await import("../support/totp");
  const { generatePassword } = await import("@/lib/password");
  aal2Count += 1;
  // The worker index keeps e-mails unique when a test runs again in a new worker (a retry), where the count restarts at 0.
  const email = `aal2admin${aal2Count}-${test.info().workerIndex}.${world().runId}@example.test`;
  const password = generatePassword(14);
  const admin = adminClient();
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: SEEN_TOUR_METADATA });
  if (error || !data.user) throw new Error(error?.message);
  const { error: addError } = await admin.rpc("add_member", { p_org: world().tenants[tenant].id, p_email: email, p_role: "admin" });
  if (addError) throw new Error(addError.message);
  const { secret } = await enrolTotp(await signedInClient({ email, password }));
  // A fresh 30-second window, so the code entered below is not the one used to enrol.
  const used = totpCode(secret);
  while (totpCode(secret) === used) await page.waitForTimeout(1000);
  await page.context().clearCookies();
  await asSeparateDevice(page);
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/(select-role|dashboard|mfa)/, { timeout: 45_000 });
  await page.goto("/mfa");
  await expect(page.getByRole("heading", { name: "Enter your code" })).toBeVisible();
  await page.getByLabel("6-digit code").fill(totpCode(secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/(dashboard|select-role)/, { timeout: 30_000 });
  return page.request;
}

/**
 * Gives an EXISTING synthetic user a recent authenticator code in the browser (aal2), on this page: the connect, disconnect and key routes
 * need one (requireRecentAal2, accounting fcef1f0 / AI key). The authenticator is enrolled through the Auth API, the browser signs in
 * again and enters a code from a fresh 30-second window on /mfa. Same steps as aal2Admin, for a user a test already created.
 */
export async function stepUpWithAuthenticator(page: Page, user: SyntheticUser) {
  const { signedInClient } = await import("../support/fixtures");
  const { enrolTotp, totpCode } = await import("../support/totp");
  const { secret } = await enrolTotp(await signedInClient({ email: user.email, password: user.password }));
  const used = totpCode(secret);
  while (totpCode(secret) === used) await page.waitForTimeout(1000);
  await page.context().clearCookies();
  await asSeparateDevice(page);
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/(select-role|dashboard|mfa)/, { timeout: 45_000 });
  await page.goto("/mfa");
  await expect(page.getByRole("heading", { name: "Enter your code" })).toBeVisible();
  await page.getByLabel("6-digit code").fill(totpCode(secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/(dashboard|select-role)/, { timeout: 30_000 });
}

/**
 * Fault injection on the disposable database: makes writes that set user_profiles.must_change_password to `value`
 * fail for one person (by id or e-mail). Returns the undo. Never used outside the isolated backend.
 */
export async function failFlagWrites(who: { id?: string; email?: string }, value: boolean) {
  const { withDb } = await import("../support/fixtures");
  const name = `e2e_fail_flag_${Math.random().toString(16).slice(2, 10)}`;
  const condition = who.id ? `NEW.id = '${who.id.replace(/[^0-9a-f-]/g, "")}'::uuid` : `lower(NEW.email) = '${(who.email ?? "").toLowerCase().replace(/[^a-z0-9.@_+-]/g, "")}'`;
  await withDb(async (db) => {
    await db.query(`create function public.${name}() returns trigger language plpgsql as $$
      begin
        if ${condition} and NEW.must_change_password = ${value ? "true" : "false"} then
          raise exception 'injected failure (e2e)';
        end if;
        return NEW;
      end $$`);
    await db.query(`create trigger ${name} before insert or update on public.user_profiles for each row execute function public.${name}()`);
  });
  // The undo can race the app's own clean-up of the write it just failed (DROP TRIGGER needs an exclusive lock on
  // user_profiles), which Postgres may resolve as a deadlock: drop both in one transaction and retry a few times.
  return async () => {
    const { retryOnLockConflict } = await import("../support/lock-retry");
    await retryOnLockConflict(() => withDb(async (db) => {
      await db.query("begin");
      try {
        await db.query("set local lock_timeout = '5s'");
        await db.query(`drop trigger if exists ${name} on public.user_profiles`);
        await db.query(`drop function if exists public.${name}()`);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    }));
  };
}

/** Signs in through the form and expects the forced "Choose your password" page. */
export async function signInToSetup(page: Page, email: string, password: string) {
  await asSeparateDevice(page);
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/auth\/set-password/, { timeout: 45_000 });
  await expect(page.getByRole("heading", { name: "Choose your password" })).toBeVisible();
}

/** Fills the "Choose your password" form. */
export async function choosePassword(page: Page, password: string) {
  await page.getByLabel("New password").fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Save password and continue" }).click();
}

/**
 * A quote's Send asks first (go-live polish 19e): "Send QUO-0005 to buyer@example.test?". Answers yes; returns the question asked.
 */
export async function confirmSend(page: Page): Promise<string> {
  const ask = page.getByRole("dialog", { name: /^Send .+\?$/ });
  await expect(ask).toBeVisible();
  const question = (await ask.getByRole("heading").first().textContent()) ?? "";
  await ask.getByRole("button", { name: "Yes, send" }).click();
  await expect(ask).toBeHidden();
  return question;
}

/**
 * What the send box says once Resend (the browser suite's provider, on the local mock) accepts an e-mail: SENT_TEXT.resend in
 * components/email/send-email-button.tsx, kept equal to it by tests/unit/company-email.test.ts. Written out here so the browser specs
 * don't import a client component. It never says delivered: nothing reads bounces yet.
 */
export const BOX_SENT_TEXT = "Sent. Delivery isn't confirmed. If it bounces, Tolra's sender gets the bounce, not you.";
/** The box adds the sending address after the text ("... not you. (From: noreply@example.test.)") when the send records it (p199 sent_from). */
export const BOX_SENT_MATCH = new RegExp(`^${BOX_SENT_TEXT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\(From: [^)]+\\.\\))?$`);

/**
 * The in-app send box ("Send by e-mail"). The browser suite's server has Resend pointed at the local mock, so every company counts as
 * having a provider and the send buttons open this box instead of the mail app. Nothing is sent until Send is clicked. When the customer
 * has no address on file, To is filled with `fallbackTo` (one of the company's own people, which the send route allows). Waits for
 * BOX_SENT_TEXT, then closes the box.
 */
export async function sendFromBox(page: Page, fallbackTo?: string) {
  const box = page.getByRole("dialog", { name: "Send by e-mail" });
  await expect(box).toBeVisible();
  const to = box.getByLabel("To", { exact: true });
  if (!(await to.inputValue()) && fallbackTo) await to.fill(fallbackTo);
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("status")).toHaveText(BOX_SENT_MATCH);
  // Two buttons are named Close once it has gone: the footer's (the shared Button, data-slot="button") and the dialog's corner X. The footer's.
  await box.getByRole("button", { name: "Close", exact: true }).and(box.locator('[data-slot="button"]')).click();
  await expect(box).toBeHidden();
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The Job Board's Play/Pause control of one job (049): "Start J-1", "Resume J-1", "Start timer J-1" or "Pause J-1...". */
export const playControl = (scope: Locator, jobNo: string) => scope.getByRole("button", { name: new RegExp(`^(Start|Resume|Start timer|Pause) ${escapeRe(jobNo)}(,|$)`) });
export const pauseControl = (scope: Locator, jobNo: string) => scope.getByRole("button", { name: new RegExp(`^Pause ${escapeRe(jobNo)}(,|$)`) });

/**
 * A single job's Pause or Finish asks first ("Pause J-1?" / "Finish J-1?" with Cancel and "Pause job" / "Finish job"); nothing is sent until
 * the confirm. These press the control, wait for that dialog and confirm it (`tap` for a touch screen, `twice` to prove one confirm = one request).
 */
async function confirmed(page: Page, kind: "Pause" | "Finish", control: Locator, how: { tap?: boolean; twice?: boolean } = {}) {
  if (how.tap) await control.tap(); else await control.click();
  const dialog = page.getByRole("dialog", { name: new RegExp(`^${kind} .+\\?$`) });
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole("button", { name: `${kind} job`, exact: true });
  if (how.twice) await confirm.dblclick(); else if (how.tap) await confirm.tap(); else await confirm.click();
  await expect(dialog).toBeHidden();
}
export const confirmPause = (page: Page, control: Locator, how?: { tap?: boolean; twice?: boolean }) => confirmed(page, "Pause", control, how);
export const confirmFinish = (page: Page, control: Locator, how?: { tap?: boolean; twice?: boolean }) => confirmed(page, "Finish", control, how);

/**
 * Ticks what Play starts on in the job's Machine column (049, plan R2.4): "No machine (bench)" (the deliberate bench choice) or the named
 * machines. The picker is a popover on a desk and a bottom sheet on a phone; either closes with Escape.
 */
export async function pickMachines(page: Page, scope: Locator, jobNo: string, choice: { bench: true } | { machines: string[] }) {
  await scope.getByRole("button", { name: new RegExp(`^Choose where ${escapeRe(jobNo)} runs`) }).click();
  const picker = page.locator(`[data-testid="machine-picker"]:visible`);
  if ("bench" in choice) await picker.getByLabel("No machine (bench)").check();
  else for (const machine of choice.machines) await picker.getByLabel(`Start on ${machine}`).check();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
}

/** Play on the board: optionally tick the bench or machines first, then press the job's Play. */
export async function playJob(page: Page, scope: Locator, jobNo: string, choice?: { bench: true } | { machines: string[] }) {
  if (choice) await pickMachines(page, scope, jobNo, choice);
  await playControl(scope, jobNo).click();
}

/**
 * The Columns picker on a list page (admin / office). Opens it, sets each named column to ticked or unticked by its label, closes it.
 * The picker stays open while ticking (the page's onSelect keeps it open), so one open covers every change.
 */
export async function setColumnTicks(page: Page, ticks: Array<[label: string, on: boolean]>) {
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  for (const [label, on] of ticks) {
    const item = menu.getByRole("menuitemcheckbox", { name: label, exact: true });
    if ((await item.getAttribute("aria-checked")) === String(on)) continue;
    await item.click();
    await expect(item).toHaveAttribute("aria-checked", String(on));
  }
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
}

/** "Reset to default" in the Columns picker when the page offers it; otherwise ticks every column (the default is all shown). */
export async function resetColumns(page: Page, allLabels: string[]) {
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const reset = menu.getByRole("menuitem", { name: /^Reset to default$/i });
  if (await reset.count()) {
    await reset.click();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    return;
  }
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await setColumnTicks(page, allLabels.map((label) => [label, true] as [string, boolean]));
}
