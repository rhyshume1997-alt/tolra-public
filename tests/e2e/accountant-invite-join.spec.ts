/**
 * BOUNDARY (migration 129, the accountant's invite page): a real browser clicks the page's own "I have a Tolra login" (action=join).
 * The page is served with referrer-policy: no-referrer and posts a plain form, so Chromium sends `Origin: null`; the route accepts that
 * only as a same-origin document navigation (isSameOriginInviteFormNavigation, as the Xero invite route does). Before that, Chrome and
 * Edge got "invalid" (403) for every Join.
 * Inputs: one accountant invite seeded for the alpha viewer's own e-mail (an existing member, so redeeming changes no access: "Already a
 * member"). The invite row is put back as it was afterwards. Nothing else is changed.
 */
import { createHash, randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { withDb } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();

type InviteRow = { id: string; role: string; created_at: string; expires_at: string | null; token_hash: string | null; used_at: string | null; revoked_at: string | null; created_by: string | null };

test("the accountant's Join button works in Chromium, where the no-referrer page's form post has Origin: null", async ({ page }) => {
  const alpha = w.tenants.alpha;
  const viewer = alpha.users.viewer;
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");

  // One invite row per company and e-mail (007): reuse the viewer's row if there is one, and put it back afterwards.
  const before = await withDb(async (db) => (await db.query<InviteRow>(
    "select id, role, created_at, expires_at, token_hash, used_at, revoked_at, created_by from public.organization_invites where organization_id = $1 and lower(email) = lower($2)",
    [alpha.id, viewer.email])).rows[0] ?? null);
  const id = await withDb(async (db) => before
    ? (await db.query<{ id: string }>(
      "update public.organization_invites set role = 'viewer', token_hash = $2, expires_at = now() + interval '1 day', used_at = null, revoked_at = null, created_by = $3 where id = $1 returning id",
      [before.id, tokenHash, alpha.users.admin.id])).rows[0].id
    : (await db.query<{ id: string }>(
      "insert into public.organization_invites (organization_id, email, role, token_hash, expires_at, created_by) values ($1, $2, 'viewer', $3, now() + interval '1 day', $4) returning id",
      [alpha.id, viewer.email, tokenHash, alpha.users.admin.id])).rows[0].id);

  try {
    await signIn(page, viewer);
    await page.goto(`/api/integrations/accountant-invite/${token}`);
    await expect(page.getByRole("button", { name: "I have a Tolra login" })).toBeVisible();

    const join = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith(`/api/integrations/accountant-invite/${token}`));
    await page.getByRole("button", { name: "I have a Tolra login" }).click();
    const headers = await (await join).allHeaders();
    // What made every Join fail before: the page's own form post carries no usable Origin.
    expect(headers.origin ?? "null").toBe("null");
    expect(headers["sec-fetch-site"]).toBe("same-origin");

    await expect(page.getByRole("heading", { name: "Already a member" })).toBeVisible();
    await expect(page.getByText("Nothing about your access changed")).toBeVisible();
    const used = await withDb(async (db) => (await db.query<{ used_at: string | null }>("select used_at from public.organization_invites where id = $1", [id])).rows[0]);
    expect(used.used_at).not.toBeNull();
  } finally {
    await withDb(async (db) => {
      if (before) {
        await db.query(
          "update public.organization_invites set role = $2, created_at = $3, expires_at = $4, token_hash = $5, used_at = $6, revoked_at = $7, created_by = $8 where id = $1",
          [before.id, before.role, before.created_at, before.expires_at, before.token_hash, before.used_at, before.revoked_at, before.created_by]);
      } else {
        await db.query("delete from public.organization_invites where id = $1", [id]);
      }
    });
  }
});
