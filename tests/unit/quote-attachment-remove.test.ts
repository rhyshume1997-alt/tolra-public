// @vitest-environment jsdom
/**
 * Removing a file from a quote: lib/quote-attachments.ts over the real supabase-js client and in-memory tables, then the Attachments panel. What
 * must hold: a file a job relies on is never removed, a customer's PO comes off its unfinished jobs first, nothing goes unless its use could be
 * checked, and a stored file that won't delete never brings the quote's file back. No network.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakePostgrest } from "../support/fake-postgrest";

const held = vi.hoisted(() => ({ client: null as unknown, toasts: [] as string[], session: null as null | { support: boolean; read_only: boolean }, role: "office" }));
vi.mock("@/lib/supabase", () => ({ get supabase() { return held.client; }, isSupabaseConfigured: true }));
vi.mock("sonner", () => {
  const say = (kind: string) => (text: string) => { held.toasts.push(`${kind}: ${text}`); };
  return { toast: { success: say("success"), error: say("error"), info: say("info"), warning: say("warning") } };
});
vi.mock("@/lib/use-user", () => {
  const useUser = () => ({ profile: { id: "ann" }, session: held.session, hasAnyRole: (roles: string[]) => roles.includes(held.role) });
  return { useUser, useMaybeUser: useUser };
});

import { QuoteAttachments } from "@/components/quotes/quote-attachments-panel";
import { quoteFileQuestion, quoteFileRefusal, readQuoteFileUse, removeQuoteAttachment } from "@/lib/quote-attachments";

const PATH = "org-a/QUO-1/po.pdf";
const file = (over: Record<string, unknown> = {}) => ({ id: "f1", quote_ref: "QUO-1", file_path: PATH, file_name: "po.pdf", size_bytes: 10, mime_type: "application/pdf", kind: "customer_po", created_at: "2026-12-01T10:00:00Z", ...over });
const jobFile = (over: Record<string, unknown> = {}) => ({ id: "j1", kind: "customer_po", job_id: "job-1", storage_bucket: "quote-attachments", storage_path: PATH, jobs: { job_no: "J-7", finished_at: null }, ...over });
const setup = (jobs: Array<Record<string, unknown>> = [], files = [file()]) => {
  const fake = fakePostgrest({ quote_attachments: files, job_files: jobs });
  held.client = fake.client;
  return fake;
};
const FREE = { kind: "free" as const, poRows: [] };
beforeEach(() => { Object.assign(held, { toasts: [], session: null, role: "office" }); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("may it be removed", () => {
  it.each([
    ["a drawing on a job", [jobFile({ kind: "drawing" })], "Job J-7 uses this file, so it can't be removed here. Upload the next revision on the job instead."],
    ["a PO on a finished job", [jobFile({ jobs: { job_no: "J-7", finished_at: "2026-12-01T10:00:00Z" } })], "Job J-7 is finished with this PO in its pack, so it can't be removed."],
    ["a job that can't be read", [jobFile({ jobs: null })], "Couldn't check whether a job uses this file. Nothing was removed."],
    ["one drawing among POs", [jobFile(), jobFile({ id: "j2", kind: "drawing", jobs: { job_no: "J-8", finished_at: null } })], "Job J-8 uses this file, so it can't be removed here. Upload the next revision on the job instead."],
  ])("no: %s", async (_name, jobs, message) => {
    const { client, state, writes } = setup(jobs);
    expect(quoteFileRefusal(await readQuoteFileUse(client, file()))).toBe(message);
    expect(await removeQuoteAttachment(client, file(), FREE)).toEqual({ kind: "refused", message });
    expect([writes(), state.removed]).toEqual([[], []]);
  });

  it("no when the jobs can't be read; yes for a file no job uses, or a PO on an unfinished one", async () => {
    const failed = setup();
    failed.state.failing.add("job_files");
    expect(await readQuoteFileUse(failed.client, file())).toEqual({ kind: "unchecked" });
    expect(await readQuoteFileUse(setup([jobFile({ storage_path: "other" })]).client, file())).toEqual(FREE);
    const po = await readQuoteFileUse(setup([jobFile()]).client, file());
    expect(po).toEqual({ kind: "free", poRows: [{ id: "j1", jobNo: "J-7" }] });
    expect(quoteFileQuestion("po.pdf", "QUO-1", FREE)).toBe(`Remove "po.pdf" from QUO-1? It goes from every version of this quote. This can't be undone.`);
    expect(quoteFileQuestion("po.pdf", "QUO-1", po as typeof FREE)).toBe(`Remove "po.pdf" from QUO-1? It goes from every version of this quote. This can't be undone. It also comes off job J-7, where the workshop can see it.`);
  });
});

describe("removing", () => {
  const PO = { kind: "free" as const, poRows: [{ id: "j1", jobNo: "J-7" }] };

  it("a PO comes off its job, then off the quote, then the stored file goes", async () => {
    const { client, state, writes } = setup([jobFile()], [file(), file({ id: "f2", file_path: "org-a/QUO-1/other.pdf" })]);
    expect(await removeQuoteAttachment(client, file(), PO)).toEqual({ kind: "removed" });
    expect(writes().map((request) => request.table)).toEqual(["job_files", "quote_attachments"]);
    expect([state.tables.job_files, state.tables.quote_attachments.map((row) => row.id), state.removed]).toEqual([[], ["f2"], [[PATH]]]);
  });

  it("a job made after the question: nothing is removed", async () => {
    const { client, writes } = setup([jobFile()]);
    expect(await removeQuoteAttachment(client, file(), FREE)).toEqual({ kind: "changed" });
    expect(writes()).toEqual([]);
  });

  it("a PO that won't come off its job stays on the quote; the database's refusal of the quote's file is passed on", async () => {
    const stuck = setup([jobFile()]);
    stuck.state.failing.add("DELETE job_files");
    expect(await removeQuoteAttachment(stuck.client, file(), PO)).toEqual({ kind: "jobs_failed" });
    expect([stuck.state.tables.quote_attachments.length, stuck.state.removed]).toEqual([1, []]);
    const refused = setup();
    refused.state.failing.add("DELETE quote_attachments");
    await expect(removeQuoteAttachment(refused.client, file(), FREE)).rejects.toMatchObject({ message: "boom" });
    expect(refused.state.removed).toEqual([]);
  });

  it("already removed by someone else: the stored file is left alone. A stored file that won't delete is still a removed file", async () => {
    const gone = setup([], []);
    expect(await removeQuoteAttachment(gone.client, file(), FREE)).toEqual({ kind: "already_gone" });
    expect(gone.state.removed).toEqual([]);
    const kept = setup();
    kept.state.failing.add("storage");
    expect(await removeQuoteAttachment(kept.client, file(), FREE)).toEqual({ kind: "removed" });
  });
});

describe("the panel", () => {
  let root: Root | null = null;
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 25)); });
  const remove = () => document.querySelector<HTMLButtonElement>('button[aria-label="Remove po.pdf"]');
  const questions: string[] = [];
  async function open(answer = true) {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    questions.length = 0;
    vi.stubGlobal("confirm", (question: string) => { questions.push(question); return answer; });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(createElement(QuoteAttachments, { quoteRef: "QUO-1" })));
    await settle();
  }
  const press = async () => { await act(async () => remove()!.click()); await settle(); };
  afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; });

  it("asks, removes, and the list no longer has it", async () => {
    const { state } = setup([jobFile()]);
    await open();
    await press();
    expect(questions[0]).toContain("It also comes off job J-7");
    expect(state.tables.quote_attachments).toEqual([]);
    expect(remove()).toBeNull();
    expect(held.toasts).toEqual(["success: File removed. The PO number on the quote is unchanged."]);
  });

  it("saying no changes nothing; a file a job uses is refused without asking", async () => {
    const no = setup();
    await open(false);
    await press();
    expect([no.writes(), held.toasts, questions.length]).toEqual([[], [], 1]);
    no.state.tables.job_files.push(jobFile({ kind: "drawing" }));
    await press();
    expect([no.writes(), questions.length]).toEqual([[], 1]);
    expect(held.toasts).toEqual(["error: Job J-7 uses this file, so it can't be removed here. Upload the next revision on the job instead."]);
  });

  it.each([["support", { session: { support: true, read_only: false } }], ["read only", { session: { support: false, read_only: true } }], ["workshop", { role: "workshop" }]])("no Remove for %s; Download stays", async (_name, over) => {
    Object.assign(held, over);
    setup();
    await open();
    expect(remove()).toBeNull();
    expect(document.body.textContent).toContain("Download");
  });
});
