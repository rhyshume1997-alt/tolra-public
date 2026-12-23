/**
 * The Inbox's Replied mark, Replied view and traffic light (request by Rhys, 23 Dec 2026): the rule (lib/inbox/replied.ts), the light
 * (lib/inbox/traffic-light.ts), the server read (lib/integrations/microsoft/replied.ts) and the list's views and counts (inbox-list.ts).
 * The database and Microsoft are fakes; nothing reaches the network.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { addressesIn, answers, bareSubject, fetchReplied, findReplies, type Received, type SentMail } from "@/lib/inbox/replied";
import { inboxLight } from "@/lib/inbox/traffic-light";
import { INBOX_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";
import { countInbox, INBOX_PAGE, inFilter, loadInbox, toInboxRow, type InboxRow } from "@/lib/integrations/microsoft/inbox-list";
import { loadReplied } from "@/lib/integrations/microsoft/replied";
import { TRACKING_HEADER } from "@/lib/integrations/microsoft/sent-ids";

const mail = (patch: Partial<Received> = {}): Received => ({
  id: "m1", receivedAt: "2026-12-23T09:00:00Z", from: "Buyer@Acme.example", subject: "Brackets", conversationId: "c1", rfqId: "r1", quoteIds: ["q1"], ...patch,
});
const sent = (patch: Partial<SentMail> = {}): SentMail => ({
  sentAt: "2026-12-23T10:00:00Z", to: ["buyer@acme.example"], subject: "Hello", conversationId: null, rfqId: null, quoteId: null, via: "tolra", ...patch,
});

describe("what counts as a reply", () => {
  it("the same conversation, the same RFQ, the RFQ's quote, or Re: the same subject to the sender", () => {
    expect(answers(sent({ conversationId: "c1" }), mail())).toBe(true);
    expect(answers(sent({ rfqId: "r1" }), mail())).toBe(true);
    expect(answers(sent({ quoteId: "q1" }), mail())).toBe(true);
    expect(answers(sent({ subject: "RE: brackets" }), mail())).toBe(true);
    expect(answers(sent(), mail())).toBe(false); // to the same person about something else
    expect(answers(sent({ subject: "Brackets" }), mail())).toBe(false); // a new e-mail with that subject, not a reply
    expect(answers(sent({ conversationId: null, rfqId: null }), mail({ conversationId: null, rfqId: null }))).toBe(false); // nothing equals nothing
  });
  it("forwarding a customer's e-mail to a supplier is not a reply to the customer", () => {
    expect(answers(sent({ to: ["sales@steel.example"], conversationId: "c1", rfqId: "r1", subject: "Fw: Brackets" }), mail())).toBe(false);
  });
  it("a colleague at the same company counts in the conversation, but not on the subject alone", () => {
    expect(answers(sent({ to: ["office@acme.example"], conversationId: "c1" }), mail())).toBe(true);
    expect(answers(sent({ to: ["office@acme.example"], subject: "Re: Brackets" }), mail())).toBe(false);
  });
  it("two e-mails with the same subject: answering one marks only that one", () => {
    const first = mail({ id: "old", receivedAt: "2026-12-01T09:00:00Z", subject: "RFQ", conversationId: "c-old", rfqId: "r-old", quoteIds: [] });
    const second = mail({ id: "new", subject: "RFQ", conversationId: "c-new", rfqId: "r-new", quoteIds: [] });
    expect(Object.keys(findReplies([first, second], [sent({ subject: "RE: RFQ", conversationId: "c-new", via: "outlook" })]))).toEqual(["new"]);
    expect(Object.keys(findReplies([first, second], [sent({ subject: "RE: RFQ", rfqId: "r-new" })]))).toEqual(["new"]);
  });
  it("a forward inside the company, or to somebody else at a shared mail service, is not a reply", () => {
    expect(answers(sent({ to: ["dave@acme.example"], subject: "FW: Brackets", conversationId: "c1" }), mail())).toBe(false);
    expect(answers(sent({ to: ["sparky@gmail.com"], subject: "RE: Brackets", conversationId: "c1" }), mail({ from: "joe@gmail.com" }))).toBe(false);
    expect(answers(sent({ to: ["joe@gmail.com"], conversationId: "c1" }), mail({ from: "joe@gmail.com" }))).toBe(true);
  });
  it("an e-mail that crossed with a reply sent from Tolra is still waiting: nobody had seen it", () => {
    const crossed = mail({ receivedAt: "2026-12-23T09:59:00Z", storedAt: "2026-12-23T10:02:00Z" });
    expect(answers(sent({ conversationId: "c1" }), crossed)).toBe(false);
    expect(answers(sent({ conversationId: "c1", sentAt: "2026-12-23T10:03:00Z" }), crossed)).toBe(true);
  });
  it("only something sent after it arrived: a customer who writes again is waiting again", () => {
    const again = mail({ id: "m2", receivedAt: "2026-12-23T11:00:00Z", subject: "Re: Brackets" });
    expect(findReplies([mail(), again], [sent({ conversationId: "c1" })])).toEqual({ m1: { at: "2026-12-23T10:00:00Z", via: "tolra" } });
  });
  it("shows the first answer; bad dates and senders with no address answer nothing", () => {
    const two = [sent({ conversationId: "c1", sentAt: "2026-12-23T12:00:00Z" }), sent({ conversationId: "c1", sentAt: "2026-12-23T09:30:00Z", via: "outlook" })];
    expect(findReplies([mail()], two)).toEqual({ m1: { at: "2026-12-23T09:30:00Z", via: "outlook" } });
    expect(answers(sent({ conversationId: "c1", sentAt: "x" }), mail())).toBe(false);
    expect(answers(sent({ conversationId: "c1" }), mail({ from: "" }))).toBe(false);
  });
  it("reads addresses and subjects as they are stored", () => {
    expect(addressesIn('Buyer <Buyer@Acme.example>; b@c.example, "x" d@e.example')).toEqual(["buyer@acme.example", "b@c.example", "d@e.example"]);
    expect(bareSubject("RE: Fwd: re[2]:  Big   Bracket ")).toBe("big bracket");
    const long = `re${" ".repeat(995)}x`;
    const started = performance.now();
    for (let n = 0; n < 2_000; n += 1) bareSubject(long);
    expect(performance.now() - started).toBeLessThan(1_000); // a stranger's odd subject can't slow the check
    expect(bareSubject("Regarding: bolts")).toBe("regarding: bolts");
  });
});

describe("the traffic light", () => {
  const row = (kind: InboxRow["kind"], patch = {}) => ({ kind, sortStatus: "sorted" as const, hiddenState: null, receivedAt: "2026-12-23T09:00:00Z", ...patch });
  const from = "2026-12-01T00:00:00Z";
  it("green replied, red waiting, yellow have a look, grey nothing to do; always with words", () => {
    expect(inboxLight(row("rfq"), { at: "x", via: "tolra" }, from)).toEqual({ colour: "green", words: "Replied" });
    for (const kind of ["rfq", "reply", "chaser", "complaint", "customer_po", "acceptance", "drawing_revision"] as const) expect(inboxLight(row(kind), null, from)).toEqual({ colour: "red", words: "Needs a reply" });
    for (const kind of [null, "unsure", "supplier_invoice", "remittance"] as const) expect(inboxLight(row(kind), null, from)).toEqual({ colour: "yellow", words: "Have a look" });
    expect(inboxLight(row("bounce"), null, from)).toEqual({ colour: "red", words: "Not delivered" });
    for (const r of [row("system"), row("auto_reply"), row("rfq", { sortStatus: "ignored" }), row("rfq", { hiddenState: "hidden" })]) expect(inboxLight(r, null, from)).toEqual({ colour: "grey", words: "No reply needed" });
    for (const kind of INBOX_KINDS) expect(inboxLight(row(kind), null, from).words).not.toBe("");
  });
  it("never says Needs a reply when Outlook wasn't read, or wasn't read back that far", () => {
    expect(inboxLight(row("rfq"), null, null)).toEqual({ colour: "yellow", words: "Reply not checked" });
    expect(inboxLight(row("rfq"), null, "2026-12-23T09:00:01Z").words).toBe("Reply not checked");
  });
});

/** A fake database: every read of a table answers its rows, and what was asked for is kept. */
function fakeDb(tables: Record<string, Array<Record<string, unknown>>>, fail: string[] = []) {
  const asked: Array<[string, string, ...unknown[]]> = [];
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    const answer = () => (fail.includes(table) ? { data: null, error: { code: "XX000" } } : { data: rows, error: null });
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gte", "order"]) q[m] = (...a: unknown[]) => { asked.push([table, m, ...a]); return q; };
    q.in = (c: string, v: string[]) => { asked.push([table, "in", c, v]); rows = rows.filter((r) => v.includes(String(r[c]))); return q; };
    q.range = async (a: number, b: number) => { const all = answer(); return { ...all, data: all.data?.slice(a, b + 1) ?? null }; };
    return q;
  };
  return { db: { from } as unknown as SupabaseClient, asked };
}
const stored = (id: string, patch = {}) => ({ id, received_at: "2026-12-23T09:00:00Z", from_address: "buyer@acme.example", subject: "Brackets", conversation_id: `c-${id}`, rfq_id: null, linked_quote_id: null, ...patch });
const went = (patch = {}) => ({ id: "h1", to_email: "buyer@acme.example", subject: "x", sent_at: "2026-12-23T10:00:00Z", conversation_id: null, related_to_type: null, related_to_id: null, delivery_status: null, status: "sent_via_system", ...patch });
const graph = (messages: unknown[], next?: string) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ value: messages, ...(next ? { "@odata.nextLink": next } : {}) }), { status: 200 }));
const copy = (id: string, conversationId: string, to: string, sentDateTime = "2026-12-23T10:30:00Z") => ({ id, conversationId, subject: "RE: x", sentDateTime, toRecipients: [{ emailAddress: { address: to } }] });
const ORG = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
const now = () => Date.parse("2026-12-23T12:00:00Z");
const token = async () => "t";

describe("the server read", () => {
  it("finds replies sent from Tolra, a sent quote, and replies made in Outlook; the rest stay unanswered", async () => {
    const { db, asked } = fakeDb({
      inbound_emails: [stored("a", { rfq_id: "r1" }), stored("b", { rfq_id: "r2" }), stored("c"), stored("d")],
      email_history: [went({ related_to_type: "rfq", related_to_id: "r1" }), went({ id: "h2", related_to_type: "quote", related_to_id: "q2" }), went({ id: "h3", status: "drafted", conversation_id: "c-d" })],
      quotes: [{ id: "q2", rfq_id: "r2" }],
    });
    const fetchImpl = graph([copy("s1", "c-c", "buyer@acme.example"), copy("s2", "c-d", "sales@steel.example")]);
    expect(await loadReplied({ org: ORG, db, accessToken: token, fetchImpl: fetchImpl as unknown as typeof fetch, now })).toEqual({
      replied: { a: { at: "2026-12-23T10:00:00Z", via: "tolra" }, b: { at: "2026-12-23T10:00:00Z", via: "tolra" }, c: { at: "2026-12-23T10:30:00Z", via: "outlook" } },
      checkedFrom: "2026-12-23T09:00:00.000Z",
    });
    expect(asked).toContainEqual(["email_history", "in", "status", ["sent_via_system", "sent_manually"]]); // never a draft, a failure or an unknown
    for (const table of ["inbound_emails", "email_history", "quotes"]) expect(asked).toContainEqual([table, "eq", "organization_id", ORG]); // this company only, as well as RLS
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0][0])).toContain("/me/mailFolders/sentitems/messages");
    expect(fetchImpl.mock.calls[0][1]?.method).toBe("GET");
  });
  it("an e-mail of ours that came back undelivered answered nobody", async () => {
    const { db } = fakeDb({ inbound_emails: [stored("a", { rfq_id: "r1" })], email_history: [went({ related_to_type: "rfq", related_to_id: "r1", delivery_status: "not_delivered" })] });
    expect((await loadReplied({ org: ORG, db, accessToken: token, fetchImpl: graph([]) as unknown as typeof fetch, now })).replied).toEqual({});
  });
  it("nor does its copy in Sent Items, found by its id or by Tolra's own mark", async () => {
    const bounced = went({ conversation_id: "c-a", sent_message_id: "s1", delivery_status: "not_delivered" });
    const marked = { ...copy("s2", "c-a", "buyer@acme.example"), internetMessageHeaders: [{ name: TRACKING_HEADER, value: "h1" }] };
    const { db } = fakeDb({ inbound_emails: [stored("a")], email_history: [bounced] });
    expect((await loadReplied({ org: ORG, db, accessToken: token, fetchImpl: graph([copy("s1", "c-a", "buyer@acme.example"), marked]), now })).replied).toEqual({});
  });
  it("an order acknowledgement answers the customer's PO; answered twice, the earlier time shows", async () => {
    const { db, asked } = fakeDb({
      inbound_emails: [stored("po", { linked_quote_id: "q1" }), stored("b", { rfq_id: "r2" })],
      email_history: [went({ related_to_type: "sales_order", related_to_id: "so1" }), went({ id: "h2", related_to_type: "rfq", related_to_id: "r2", sent_at: "2026-12-23T11:30:00Z" })],
      sales_orders: [{ id: "so1", quote_id: "q1" }],
    });
    const state = await loadReplied({ org: ORG, db, accessToken: token, fetchImpl: graph([copy("s1", "c-b", "buyer@acme.example")]), now });
    expect(state.replied).toEqual({ po: { at: "2026-12-23T10:00:00Z", via: "tolra" }, b: { at: "2026-12-23T10:30:00Z", via: "outlook" } });
    expect(asked).toContainEqual(["sales_orders", "eq", "organization_id", ORG]);
  });
  it("Outlook not connected, or not answering: Tolra's replies still show and checkedFrom says it isn't known", async () => {
    const tables = { inbound_emails: [stored("a", { rfq_id: "r1" })], email_history: [went({ related_to_type: "rfq", related_to_id: "r1" })] };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const down = vi.fn(async () => new Response("no", { status: 503 }));
    for (const deps of [{ accessToken: async () => null }, { accessToken: async () => { throw new Error("x"); } }, { accessToken: token, fetchImpl: down as unknown as typeof fetch }]) {
      const state = await loadReplied({ org: ORG, db: fakeDb(tables).db, now, ...deps });
      expect(Object.keys(state.replied)).toEqual(["a"]);
      expect(state.checkedFrom).toBeNull();
    }
    quiet.mockRestore();
  });
  it("more sent mail than it reads: only the part it really read counts as checked", async () => {
    const fetchImpl = graph([copy("s1", "zzz", "x@y.example", "2026-12-20T08:00:00Z")], "https://graph.microsoft.com/v1.0/me/more");
    const { db } = fakeDb({ inbound_emails: [stored("a", { received_at: "2026-12-10T09:00:00Z" })] });
    expect((await loadReplied({ org: ORG, db, accessToken: token, fetchImpl: fetchImpl as unknown as typeof fetch, now })).checkedFrom).toBe("2026-12-20T08:00:00Z");
    expect(fetchImpl).toHaveBeenCalledTimes(10);
  });
  it("a page that breaks off, or a next page that isn't Microsoft's, is not 'all read': nothing older is called checked", async () => {
    const { db } = fakeDb({ inbound_emails: [stored("a")] });
    const broken = vi.fn(async () => new Response('{"value":[', { status: 200 }));
    expect((await loadReplied({ org: ORG, db, accessToken: token, fetchImpl: broken as unknown as typeof fetch, now })).checkedFrom).toBeNull();
    const elsewhere = graph([copy("s1", "zzz", "x@y.example", "2026-12-23T11:00:00Z")], "https://evil.example/v1.0/me/more");
    expect((await loadReplied({ org: ORG, db: fakeDb({ inbound_emails: [stored("a")] }).db, accessToken: token, fetchImpl: elsewhere, now })).checkedFrom).toBe("2026-12-23T11:00:00Z");
    expect(elsewhere).toHaveBeenCalledTimes(1); // never followed
  });
  it("a database that can't be read is an error, not 'nobody replied'", async () => {
    await expect(loadReplied({ org: ORG, db: fakeDb({ inbound_emails: [stored("a")] }, ["email_history"]).db, accessToken: token, now })).rejects.toThrow("replied read failed");
  });
});

describe("the browser's read", () => {
  const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it("keeps only what it knows; anything wrong is null (not known)", async () => {
    expect(await fetchReplied(answer({ replied: { a: { at: "t", via: "outlook" }, b: { at: 1 }, c: null }, checkedFrom: "s" }))).toEqual({ replied: { a: { at: "t", via: "outlook" } }, checkedFrom: "s" });
    expect(await fetchReplied(answer({ error: "x" }, 500))).toBeNull();
    expect(await fetchReplied(answer({}))).toBeNull();
    expect(await fetchReplied((async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBeNull();
  });
});

describe("the Business inbox and the Replied view", () => {
  const raw = (n: number) => ({ id: `ab-${String(n).padStart(4, "0")}`, received_at: new Date(Date.UTC(2026, 11, 23) - n * 60_000).toISOString(), from_address: "a@b.example", kind: "reply", sort_status: "sorted" });
  /** Answers like PostgREST for the calls this list makes: newest first, `in` on id, the cursor, the limit, exact counts. */
  function listDb(rows: Array<ReturnType<typeof raw>>) {
    const calls: number[] = [];
    const from = () => {
      let mine = rows;
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "eq"]) q[m] = () => q;
      q.in = (_c: string, ids: string[]) => { mine = mine.filter((r) => ids.includes(r.id)); return q; };
      q.or = (expr: string) => { const at = /^received_at\.lt\."([^"]+)"/.exec(expr)?.[1]; if (at) mine = mine.filter((r) => r.received_at < at); return q; };
      q.limit = async (n: number) => { calls.push(n); return { data: mine.slice(0, n), error: null }; };
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ count: mine.length, error: null }).then(ok);
      return q;
    };
    return { db: { from } as unknown as SupabaseClient, calls };
  }
  it("an answered e-mail leaves Business for Replied, and stays in All emails", () => {
    const row = toInboxRow(raw(1))!;
    const replied = new Map([[row.id, "2026-12-23T10:00:00Z"]]);
    expect([inFilter(row, "business", replied), inFilter(row, "replied", replied), inFilter(row, "all", replied)]).toEqual([false, true, true]);
    expect([inFilter(row, "business"), inFilter(row, "replied")]).toEqual([true, false]);
  });
  it("Business fills its page past the answered ones, and Show older carries on with none missed or repeated", async () => {
    const rows = Array.from({ length: 700 }, (_, n) => raw(n));
    const replied = new Map(rows.slice(0, 550).map((r) => [r.id, "2026-12-23T10:00:00Z"]));
    const { db } = listDb(rows);
    const first = await loadInbox(db, "business", { replied });
    if (!first.ok) throw new Error("not read");
    expect(first.rows).toHaveLength(INBOX_PAGE);
    expect(first.rows[0].id).toBe("ab-0550");
    expect(first.more).toBe(true);
    const next = await loadInbox(db, "business", { replied, before: first.cursor });
    if (!next.ok) throw new Error("not read");
    expect(next.rows.map((r) => r.id)).toEqual(rows.slice(650).map((r) => r.id));
    expect(next.more).toBe(false);
  });
  it("Replied lists every answered e-mail, latest reply first, in requests of at most 100 ids", async () => {
    const rows = Array.from({ length: 250 }, (_, n) => raw(n));
    const replied = new Map(rows.map((r, n) => [r.id, new Date(Date.UTC(2026, 11, 24) + n * 1000).toISOString()]));
    const { db, calls } = listDb(rows);
    const read = await loadInbox(db, "replied", { replied });
    if (!read.ok) throw new Error("not read");
    expect(read.rows).toHaveLength(250);
    expect(read.rows[0].id).toBe("ab-0249");
    expect(calls).toEqual([100, 100, 100]);
    expect(await loadInbox(db, "replied", {})).toMatchObject({ ok: true, rows: [] });
  });
  it("the counts add up: answered e-mails come off Business and are counted under Replied", async () => {
    const rows = Array.from({ length: 30 }, (_, n) => raw(n));
    const { db } = listDb(rows);
    expect(await countInbox(db, { replied: new Map(rows.slice(0, 4).map((r) => [r.id, "x"])) })).toMatchObject({ business: 26, replied: 4, all: 30 });
    expect((await countInbox(db)).replied).toBeUndefined();
  });
});
