/**
 * BOUNDARY (Needs Approval): lib/approval-cache.ts (what is kept for the next visit) and lib/approval-load.ts (what is asked, and when).
 * Inputs: a fake client that records each question and answers when told to. Output: pass/fail. What a person sees is in
 * approval-fast-open.test.ts. Must not change: never weaken these to make a change pass. No network, no Supabase.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APPROVAL_CACHE_TTL_MS, approvalChanges, clearApprovalCache, readApprovalCache, writeApprovalCache } from "@/lib/approval-cache";
import { askApprovals } from "@/lib/approval-load";

const tick = () => new Promise((done) => setTimeout(done, 0));
beforeEach(() => clearApprovalCache());

describe("what is kept for the next visit (lib/approval-cache.ts)", () => {
  const keep = (org: string | null, user: string | null, drafts: unknown[], at = 1_000) => writeApprovalCache(org, user, drafts, approvalChanges(), at);
  const kept = (org: string | null, user: string | null, at = 1_000) => readApprovalCache(org, user, APPROVAL_CACHE_TTL_MS, at);

  it("belongs to one person in one company: nobody else gets it, and nothing is kept or given without both", () => {
    keep("org-a", "ann", ["draft"]);
    expect(kept("org-a", "ann")).toEqual(["draft"]);
    expect(kept("org-a", "bob")).toBeNull();
    expect(kept("org-b", "ann")).toBeNull();
    for (const [org, user] of [[null, "ann"], ["org-a", null], ["", "ann"], ["org-a", ""]] as const) {
      keep(org, user, ["nobody's"]);
      expect(kept(org, user)).toBeNull();
    }
  });

  it("lasts 30 minutes", () => {
    keep("org-a", "ann", ["draft"], 0);
    expect(kept("org-a", "ann", 30 * 60_000)).toEqual(["draft"]);
    expect(kept("org-a", "ann", 30 * 60_000 + 1)).toBeNull();
  });

  it("holds a few lists at most, the newest ones", () => {
    for (const user of ["1", "2", "3", "4", "5"]) keep("org-a", user, [user]);
    expect(["1", "2", "3", "4", "5"].filter((user) => kept("org-a", user))).toEqual(["2", "3", "4", "5"]);
  });

  it("an empty queue is not kept, and takes the place of what was", () => {
    keep("org-a", "ann", ["draft"]);
    keep("org-a", "ann", []);
    expect(kept("org-a", "ann")).toBeNull();
  });

  it("a change drops everything, and a list that was being read when it was saved is never kept", () => {
    keep("org-a", "ann", ["draft"]);
    const before = approvalChanges();
    clearApprovalCache();
    expect(kept("org-a", "ann")).toBeNull();
    writeApprovalCache("org-a", "ann", ["as it was before the change"], before, 1_000);
    expect(kept("org-a", "ann")).toBeNull();
  });
});

describe("what is asked, and when (lib/approval-load.ts)", () => {
  type Answer = { data: unknown; error: unknown };
  const NAMES: Record<string, string> = {
    "email_history id, to_email, to_name, subject, body, related_to_type, related_to_id, drafted_by, drafted_at, skipped_until": "drafts",
    "email_history id, to_email, to_name, status, sent_at, drafted_at": "last sent",
    "email_history id, to_email, subject, status, related_to_type, drafted_at": "held",
    "email_history id, delivery_status, delivery_reason": "marks",
    "email_history related_to_id": "refused before",
    "chase_sends draft_history_id": "chase",
  };
  const draft = (id: string, body = "Body") => ({ id, to_email: `${id}@x.example`, to_name: id, subject: `Subject ${id}`, body, related_to_type: "invoice", related_to_id: `inv-${id}`, drafted_by: null, drafted_at: "2026-12-01T10:00:00Z", skipped_until: null });

  let asked: string[];
  let waiting: Array<{ name: string; answer: (value: Answer) => void }>;
  const client = {
    from: (table: string) => ({
      select: (columns: string) => {
        const query: Record<string, unknown> = {};
        for (const step of ["eq", "in", "or", "order", "limit"]) query[step] = () => query;
        query.then = (ok: (value: Answer) => unknown, bad: (error: unknown) => unknown) => {
          const name = NAMES[`${table} ${columns}`] ?? `${table} ${columns}`;
          asked.push(name);
          return new Promise<Answer>((answer) => { waiting.push({ name, answer }); }).then(ok, bad);
        };
        return query;
      },
    }),
  } as unknown as Parameters<typeof askApprovals>[0];
  /** Answers the oldest question of that name. */
  async function answer(name: string, data: unknown, error: unknown = null) {
    const at = waiting.findIndex((question) => question.name === name);
    if (at < 0) throw new Error(`Nobody asked for ${name}`);
    waiting.splice(at, 1)[0].answer({ data, error });
    await tick();
  }
  const fetched = vi.fn(async () => ({ ok: true, json: async () => ({ resend: true, admin: true }) }));

  beforeEach(() => { asked = []; waiting = []; fetched.mockClear(); vi.stubGlobal("fetch", fetched); });
  afterEach(() => vi.unstubAllGlobals());

  it("asks everything that doesn't depend on the drafts at once, then both lookups side by side; the list waits for nothing else", async () => {
    const { list, held, sent, options } = askApprovals(client);
    await tick();
    expect([...asked].sort()).toEqual(["drafts", "held", "last sent"]);
    expect(fetched).toHaveBeenCalledWith("/api/email/provider-options");
    expect(await options).toEqual({ resend: true, admin: true });

    await answer("last sent", [{ id: "s1", to_email: "s@x.example", to_name: null, status: "sent_via_system", sent_at: "2026-12-01T10:00:00Z", drafted_at: null }]);
    await answer("drafts", [draft("a"), draft("b")]);
    expect(waiting.map((question) => question.name).sort()).toEqual(["chase", "held", "marks", "refused before"]);

    await answer("chase", [{ draft_history_id: "b" }]);
    await answer("refused before", [{ related_to_id: "inv-a" }]);
    const { rows, chase, refused } = await list; // "held" and "marks" have still not been answered
    expect(rows.map((row) => row.id)).toEqual(["a", "b"]);
    expect([...chase]).toEqual(["b"]);
    expect([...refused]).toEqual(["inv-a"]);

    await answer("marks", [{ id: "s1", delivery_status: "not_delivered", delivery_reason: "mailbox full" }]);
    expect(await sent).toMatchObject([{ id: "s1", customer: "s@x.example", status: "Not delivered: mailbox full" }]);
    await answer("held", [{ id: "h1", to_email: "h@x.example", subject: "Held", status: "unknown", related_to_type: "job", drafted_at: "2026-12-01T10:00:00Z" }]);
    expect(await held).toEqual([{ id: "h1", to: "h@x.example", subject: "Held", status: "unknown", related: "job", drafted: "01/12/2026" }]);
  });

  it("the list never comes without the answer about chase drafts; a lookup that fails finds none, as before", async () => {
    const { list } = askApprovals(client);
    let arrived = false;
    void list.then(() => { arrived = true; });
    await tick();
    await answer("last sent", []);
    await answer("drafts", [draft("a")]);
    await answer("refused before", null, { message: "boom" });
    expect(arrived).toBe(false);
    await answer("chase", null, { code: "42P01", message: "missing before 138" });
    expect(await list).toMatchObject({ chase: new Set(), refused: new Set() });
  });

  it.each(["drafts", "last sent"])("the list fails when the %s can't be read; the rest never do", async (failing) => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const { list, held, sent, options } = askApprovals(client);
    const failed = expect(list).rejects.toEqual({ message: "boom" });
    await tick();
    await answer(failing, null, { message: "boom" });
    if (failing === "last sent") await answer("drafts", []);
    else await answer("last sent", []);
    await failed;
    await answer("held", null, { message: "boom" });
    expect([await held, await sent, await options]).toEqual([[], [], { resend: false, admin: false }]);
  });

  it("no drafts: nothing to look up", async () => {
    const { list } = askApprovals(client);
    await tick();
    await answer("last sent", []);
    await answer("drafts", []);
    expect((await list).rows).toEqual([]);
    expect(asked).not.toContain("chase");
  });

  it("a change saved while the drafts are being read: they are read again, and only the later answer is handed over", async () => {
    const { list } = askApprovals(client);
    await tick();
    await answer("last sent", []);
    clearApprovalCache();
    await answer("drafts", [draft("a", "before the change")]);
    await answer("chase", []);
    await answer("refused before", []);
    expect(asked.filter((name) => name === "drafts")).toHaveLength(2);
    await answer("drafts", [draft("a", "after the change")]);
    await answer("chase", []);
    await answer("refused before", []);
    const { rows, asOf } = await list;
    expect(rows[0].body).toBe("after the change");
    expect(asOf).toBe(approvalChanges());
  });
});
