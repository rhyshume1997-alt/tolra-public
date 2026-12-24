/**
 * Unlink an inbox e-mail from a quote (proposal p203): asked first, then the link is gone and the quote and its PO number stay. Without p203
 * there is no Unlink button (the second test answers as a database without it does). Made-up names only; nothing is sent.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

import { adminClient, withDb } from "../support/fixtures";
import { signIn, world } from "./helpers";

const w = world();
// Read in a hook, not at import: the test companies exist only once the run has started, and the suite is also listed without them.
let org: string;
test.beforeAll(() => { org = w.tenants.alpha.id; });
const unlinkIsThere = async () => (await adminClient().rpc("unlink_inbound_email", { p_email: null, p_kind: null, p_target: null })).error?.code !== "PGRST202";

const inboxKinds = () => withDb(async (db) => (await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='inbound_emails' AND column_name='kind'")).rows.length > 0);

/** A draft quote with customer PO 4471 and an e-mail linked to it. */
async function linkedQuote(label: string) {
  const ref = `QUO-${label}-${w.runId.slice(0, 8)}`;
  return withDb(async (db) => {
    const quote = (await db.query("INSERT INTO public.quotes(organization_id,quote_ref,customer,status,total_value,customer_po) VALUES($1,$2,$3,'draft',120,'4471') RETURNING id", [org, ref, `Unlink Co ${w.runId.slice(0, 8)}`])).rows[0].id as string;
    const email = (await db.query("INSERT INTO public.inbound_emails(organization_id,graph_message_id,from_address,subject,received_at,kind,link_status,linked_quote_id,linked_po_number) VALUES($1,$2,'buyer@acme.example','PO 4471',now(),'customer_po','manual',$3,'4471') RETURNING id", [org, randomUUID(), quote])).rows[0].id as string;
    return { ref, quote, email };
  });
}
const linkOf = (email: string) => withDb(async (db) => (await db.query("SELECT linked_quote_id, linked_po_number, link_status FROM public.inbound_emails WHERE id=$1", [email])).rows[0]);
async function openQuote(page: Page, quote: string, ref: string) {
  await page.goto(`/quotes?quote=${quote}`);
  const details = page.getByRole("dialog", { name: `${ref} quote details` });
  await expect(details.getByTestId("email-link")).toContainText("PO 4471");
  return details;
}

test("office unlinks an e-mail: No changes nothing, Yes takes only the link off", async ({ page }) => {
  test.skip(!(await unlinkIsThere()), "this stack doesn't have p203 applied");
  const { ref, quote, email } = await linkedQuote("UNL");
  await signIn(page, w.tenants.alpha.users.office);
  const details = await openQuote(page, quote, ref);
  const unlink = details.getByTestId("email-link").getByRole("button", { name: "Unlink" });
  let asked = "";
  page.once("dialog", (dialog) => { asked = dialog.message(); void dialog.dismiss(); });
  await unlink.click();
  await expect.poll(() => asked).toContain(`Unlink this email from ${ref}? The email stays in the inbox and nothing is sent.`);
  expect(asked).toContain("PO 4471 stays on the quote.");
  expect(await linkOf(email)).toMatchObject({ linked_quote_id: quote });
  page.once("dialog", (dialog) => void dialog.accept());
  await unlink.click();
  await expect(page.getByText(`Email unlinked from ${ref}.`)).toBeVisible();
  await expect(details.getByTestId("email-link")).toHaveCount(0);
  expect(await linkOf(email)).toEqual({ linked_quote_id: null, linked_po_number: null, link_status: null });
  expect((await adminClient().from("quotes").select("customer_po, status").eq("id", quote).single()).data).toEqual({ customer_po: "4471", status: "draft" });
});

test("without the database function there is no Unlink button", async ({ page }) => {
  test.skip(!(await inboxKinds()), "this stack doesn't have p184 (what an inbox e-mail is) applied, so no e-mail can be linked here");
  const { ref, quote } = await linkedQuote("UNH");
  await page.route("**/rest/v1/rpc/unlink_inbound_email", (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ code: "PGRST202", message: "Could not find the function", details: null, hint: null }) }));
  await signIn(page, w.tenants.alpha.users.office);
  const asked = page.waitForResponse("**/rest/v1/rpc/unlink_inbound_email");
  const details = await openQuote(page, quote, ref);
  await asked;
  await expect(details.getByRole("button", { name: "Unlink" })).toHaveCount(0);
});
