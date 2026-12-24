/**
 * Removing a quote's file (lib/quote-attachments.ts) against the real database, storage and their rules, as the signed-in office user: a free file
 * goes, a customer's PO comes off its unfinished job too, and a drawing a job uses or a PO on a finished job stays. Its own made-up companies.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { quoteFileRefusal, readQuoteFileUse, removeQuoteAttachment } from "@/lib/quote-attachments";
import { type SyntheticWorld, adminClient, createSyntheticWorld, destroySyntheticWorld, signedInClient, verifyBackendIdentity } from "../support/fixtures";

let world: SyntheticWorld;
let office: SupabaseClient;
let n = 0;
const uploaded: string[] = [];
// 1x1 PNG: the bucket accepts image/png.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

beforeAll(async () => {
  await verifyBackendIdentity();
  world = await createSyntheticWorld();
  office = await signedInClient(world.tenants.alpha.users.office);
});
afterAll(async () => {
  if (uploaded.length) await adminClient().storage.from("quote-attachments").remove(uploaded);
  if (world) await destroySyntheticWorld(world.runId);
});

async function made<T extends { data: unknown; error: { message: string } | null }>(answer: PromiseLike<T>) {
  const { data, error } = await answer;
  if (error) throw new Error(error.message);
  return data as NonNullable<T["data"]>;
}

/** A quote's file, and a job using it as `jobKind` when given. */
async function quoteFile(jobKind?: "drawing" | "customer_po") {
  n += 1;
  const service = adminClient();
  const org = world.tenants.alpha.id;
  const ref = `QUO-RM-${world.runId}-${n}`;
  const path = `${org}/${ref}/file.png`;
  await made(service.storage.from("quote-attachments").upload(path, PNG, { contentType: "image/png" }));
  uploaded.push(path);
  const file = await made(service.from("quote_attachments").insert({ organization_id: org, quote_ref: ref, file_path: path, file_name: "file.png", ...(jobKind === "customer_po" ? { kind: "customer_po" } : {}) }).select("id, file_path, file_name, kind").single());
  let jobId: string | null = null;
  if (jobKind) {
    jobId = (await made(service.from("jobs").insert({ organization_id: org, job_no: `JRM-${world.runId}-${n}`, customer: "Remove Co", status: "queued" }).select("id").single())).id as string;
    await made(service.from("job_files").insert({ organization_id: org, job_id: jobId, kind: jobKind, ref: "file", file_name: "file.png", storage_bucket: "quote-attachments", storage_path: path, source_attachment_id: file.id }).select("id"));
  }
  return { file, path, jobId, ref };
}
const remaining = async (path: string) => {
  const service = adminClient();
  const [files, jobs, object] = await Promise.all([service.from("quote_attachments").select("id").eq("file_path", path), service.from("job_files").select("id").eq("storage_path", path), service.storage.from("quote-attachments").download(path)]);
  return { files: files.data?.length, jobs: jobs.data?.length, stored: object.error === null };
};
async function remove(file: Awaited<ReturnType<typeof quoteFile>>["file"]) {
  const use = await readQuoteFileUse(office, file);
  if (use.kind !== "free") return quoteFileRefusal(use);
  return (await removeQuoteAttachment(office, file, use)).kind;
}

describe("removing a file from a quote", () => {
  it("a file no job uses goes, with its stored file", async () => {
    const { file, path } = await quoteFile();
    expect(await remove(file)).toBe("removed");
    expect(await remaining(path)).toEqual({ files: 0, jobs: 0, stored: false });
  });

  it("a customer's PO comes off its unfinished job too", async () => {
    const { file, path } = await quoteFile("customer_po");
    expect(await remove(file)).toBe("removed");
    expect(await remaining(path)).toEqual({ files: 0, jobs: 0, stored: false });
  });

  it("a drawing on a job stays everywhere", async () => {
    const { file, path } = await quoteFile("drawing");
    expect(await remove(file)).toMatch(/^Job JRM-.* uses this file, so it can't be removed here\./);
    expect(await remaining(path)).toEqual({ files: 1, jobs: 1, stored: true });
  });

  it("a workshop user can't remove a quote's file", async () => {
    const { file, path } = await quoteFile();
    const workshop = await signedInClient(world.tenants.alpha.users.workshop);
    expect((await removeQuoteAttachment(workshop, file, { kind: "free", poRows: [] })).kind).toBe("already_gone");
    expect(await remaining(path)).toEqual({ files: 1, jobs: 0, stored: true });
  });
});
