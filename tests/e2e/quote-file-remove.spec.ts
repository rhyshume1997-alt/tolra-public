/**
 * A quote's Attachments: an office user removes a file added by mistake. It is asked once and stays gone after a reload; a drawing a job uses is
 * refused with the reason. Its own made-up company.
 */
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import { adminClient, createSoloTenant } from "../support/fixtures";
import { signIn, world } from "./helpers";

test("remove a file from a quote; one a job uses stays", async ({ page }) => {
  const tag = randomUUID().slice(0, 8);
  const org = await createSoloTenant(world().runId, `file-remove-${tag}`);
  const db = adminClient();
  const ref = `QUO-FR-${tag}`;
  const { data: quote, error: quoteError } = await db.from("quotes").insert({ organization_id: org.id, quote_ref: ref, customer: `File ${tag} Ltd`, description: "Bracket", status: "draft", total_value: 0 }).select("id").single();
  expect(quoteError).toBeNull();
  const path = (name: string) => `${org.id}/${ref}/${name}`;
  for (const name of ["wrong.pdf", "drawing.pdf"]) {
    expect((await db.storage.from("quote-attachments").upload(path(name), Buffer.from("%PDF-1.4\n%%EOF\n"), { contentType: "application/pdf" })).error).toBeNull();
    expect((await db.from("quote_attachments").insert({ organization_id: org.id, quote_ref: ref, file_path: path(name), file_name: name })).error).toBeNull();
  }
  const { data: job, error } = await db.from("jobs").insert({ organization_id: org.id, job_no: `J-FR-${tag}`, customer: `File ${tag} Ltd`, status: "queued" }).select("id").single();
  expect(error).toBeNull();
  expect((await db.from("job_files").insert({ organization_id: org.id, job_id: job!.id, kind: "drawing", ref: "drawing", file_name: "drawing.pdf", storage_bucket: "quote-attachments", storage_path: path("drawing.pdf") })).error).toBeNull();

  await signIn(page, org.admin);
  const open = () => page.goto(`/quotes?quote=${quote!.id}`);
  await open();
  const remove = (name: string) => page.getByRole("button", { name: `Remove ${name}`, exact: true });
  let question = "";
  page.once("dialog", (dialog) => { question = dialog.message(); void dialog.accept(); });
  await remove("wrong.pdf").click();
  await expect(page.getByText("File removed")).toBeVisible();
  expect(question).toBe(`Remove "wrong.pdf" from ${ref}? It goes from every version of this quote. This can't be undone.`);
  await expect(remove("wrong.pdf")).toHaveCount(0);

  await remove("drawing.pdf").click();
  await expect(page.getByText(`Job J-FR-${tag} uses this file, so it can't be removed here. Upload the next revision on the job instead.`)).toBeVisible();
  await open();
  await expect(remove("drawing.pdf")).toBeVisible();
  await expect(remove("wrong.pdf")).toHaveCount(0);
  expect((await db.from("quote_attachments").select("file_name").eq("quote_ref", ref)).data).toEqual([{ file_name: "drawing.pdf" }]);
  await db.storage.from("quote-attachments").remove([path("drawing.pdf")]);
});
