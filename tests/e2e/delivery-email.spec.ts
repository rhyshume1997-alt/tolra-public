/**
 * Delivery note e-mail in the browser (audit B7a: A6, D17; PR 9). The browser suite's server has a provider (Resend on the mock), so
 * "Email Customer" opens the in-app send box with the PDF attached: closing it sends and records nothing; Send records the history
 * row and the note's e-mailed time together. (Without a provider the Copy / Open in email app / Mark as Sent editor stays: unit
 * tested.) Workshop staff aren't offered the e-mail controls.
 */
import { expect, test } from "@playwright/test";

import { adminClient } from "../support/fixtures";
import { sendFromBox, signIn, world } from "./helpers";

const w = world();

async function note(ref: string, customer: string) {
  const admin = adminClient();
  const org = w.tenants.alpha.id;
  await admin.from("customers").insert({ organization_id: org, name: customer, email: `dn.${w.runId}@example.test` });
  const { data, error } = await admin.from("delivery_notes").insert({ organization_id: org, dn_number: ref, customer, status: "pending" }).select("id").single();
  expect(error).toBeNull();
  // A real note has at least one line: one item, so the PDF and the send box see what they would in use.
  const item = await admin.from("delivery_note_items").insert({ organization_id: org, delivery_note_id: data!.id, position: 0, description: `Bracket ${w.runId}`, quantity: 2 });
  expect(item.error).toBeNull();
  return data!.id as string;
}

async function recorded(id: string) {
  const admin = adminClient();
  const { data: row } = await admin.from("delivery_notes").select("emailed_at").eq("id", id).single();
  const { data: history } = await admin.from("email_history").select("status").eq("related_to_id", id).order("drafted_at");
  return { emailed: Boolean(row?.emailed_at), history: (history ?? []).map((h) => h.status) };
}

test("opening the send box isn't a send; Send records both", async ({ page }) => {
  const ref = `DN-E-${w.runId}`;
  const id = await note(ref, `Despatch Co ${w.runId}`);
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/delivery-notes");
  const row = page.getByRole("row").filter({ hasText: ref });
  await row.getByRole("button", { name: "Email Customer" }).click();
  const box = page.getByRole("dialog", { name: "Send by e-mail" });
  await expect(box).toBeVisible();
  await expect(box.getByLabel("To", { exact: true })).toHaveValue(`dn.${w.runId}@example.test`);
  await expect(box.getByLabel(/^Attach delivery-note-/)).toBeChecked();
  // No linked job with a passing inspection: no cert pack is offered.
  await expect(box.getByText(/Attach the cert pack/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  expect(await recorded(id)).toEqual({ emailed: false, history: [] });

  await row.getByRole("button", { name: "Email Customer" }).click();
  await sendFromBox(page);
  await expect.poll(() => recorded(id)).toEqual({ emailed: true, history: ["sent_via_system"] });
  await expect(row).toContainText("Emailed");
});

test("a note emailed from its open detail says so when it is then deleted", async ({ page }) => {
  const ref = `DN-D-${w.runId}`;
  const id = await note(ref, `Deleted Co ${w.runId}`);
  await signIn(page, w.tenants.alpha.users.office);
  await page.goto("/delivery-notes");
  await page.getByRole("row").filter({ hasText: ref }).getByRole("button", { name: "View" }).click();
  const detail = page.getByRole("dialog", { name: ref, exact: true });
  await detail.getByRole("button", { name: "Email Customer" }).click();
  await sendFromBox(page);
  await expect.poll(() => recorded(id)).toEqual({ emailed: true, history: ["sent_via_system"] });
  await detail.getByRole("button", { name: "Delete delivery note" }).click();
  const question = page.getByRole("dialog", { name: `Delete ${ref}?` });
  await expect(question).toContainText("It was emailed on");
  await question.getByRole("button", { name: "Delete delivery note" }).click();
  await expect(page.getByText(`${ref} deleted.`)).toBeVisible();
  expect((await adminClient().from("delivery_notes").select("id").eq("id", id)).data).toEqual([]);
  // The history of what the customer was sent stays.
  expect((await adminClient().from("email_history").select("status").eq("related_to_id", id)).data).toEqual([{ status: "sent_via_system" }]);
});

test("workshop staff can work delivery notes but aren't offered e-mail", async ({ page }) => {
  const ref = `DN-W-${w.runId}`;
  await note(ref, `Workshop Co ${w.runId}`);
  await signIn(page, w.tenants.alpha.users.workshop);
  await page.goto("/delivery-notes");
  const row = page.getByRole("row").filter({ hasText: ref });
  await expect(row.getByRole("button", { name: "Mark Signed" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Email Customer" })).toHaveCount(0);
});
