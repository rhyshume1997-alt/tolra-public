/**
 * Sent-mail ids (plan "email to invoice", Track A, PR 2): lib/integrations/microsoft/sent-ids.ts, the X-Tolra-Ref header on a Microsoft 365
 * send (lib/email/providers/microsoft.ts, lib/email/send-company-email.ts) and the catch-up on the inbox check (lib/integrations/microsoft/inbox.ts).
 * Graph and the database are faked; nothing reaches the network.
 * Must not change: the header is added only for Microsoft 365 and only while inbox-flow:on is on (otherwise the send is byte-for-byte as
 * before); the mailbox is only read (GET); ids are matched exactly by the header or by ONE unique subject / recipient / time match, never
 * guessed; only p184's record_sent_ids writes them; a failure never fails the inbox check.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { graphMessage } from "@/lib/email/providers/microsoft";
import type { EmailProvider, OutgoingEmail, ProviderResult } from "@/lib/email/providers/types";
import { sendCompanyEmail } from "@/lib/email/send-company-email";
import {
  CATCH_UP_BUDGET_MS, catchUpSentIds, listSentSince, matchSentIds, SENT_SELECT, toSentCopy, TRACKING_HEADER, trackingHeaders, type PendingSent, type SentCopy,
} from "@/lib/integrations/microsoft/sent-ids";

const email: OutgoingEmail = { to: ["buyer@acme.example"], cc: [], subject: "Quote QUO-1", text: "Please find attached.", attachments: [] };

describe("the header on a Microsoft 365 send", () => {
  it("without a tracking ref the Graph body is exactly as before; with one, a single X-Tolra-Ref header is added", () => {
    expect(graphMessage(email)).toEqual({
      message: { subject: "Quote QUO-1", body: { contentType: "Text", content: "Please find attached." }, toRecipients: [{ emailAddress: { address: "buyer@acme.example" } }] },
      saveToSentItems: true,
    });
    const tagged = graphMessage({ ...email, trackingRef: "h-1" });
    expect(tagged.message).toMatchObject({ internetMessageHeaders: [{ name: "X-Tolra-Ref", value: "h-1" }] });
    expect(JSON.stringify(tagged)).not.toContain("internetMessageId");
    expect(trackingHeaders("h-2")).toEqual([{ name: TRACKING_HEADER, value: "h-2" }]);
  });

  function ledger(switchOn: boolean | "error") {
    const db = {
      rpc: async (fn: string) => {
        if (fn === "reserve_company_email") return { data: { send_id: "s-1", history_id: "h-1", status: "sending", replay: false }, error: null };
        if (fn === "complete_company_email" || fn === "record_company_email_provenance") return { data: null, error: null };
        throw new Error(fn);
      },
      from: (table: string) => {
        if (table !== "organization_settings") throw new Error(table);
        return { select: () => ({ eq: () => ({ maybeSingle: async () => (switchOn === "error" ? { data: null, error: { code: "42501" } } : { data: { hidden_nav: switchOn ? ["inbox-flow:on"] : [] }, error: null }) }) }) };
      },
    };
    return db as never;
  }
  const provider = (name: "microsoft" | "resend") => {
    const sent: OutgoingEmail[] = [];
    const p: EmailProvider = { name, send: async (e: OutgoingEmail) => { sent.push(e); return { outcome: "accepted", detail: "ok" } as ProviderResult; } };
    return { p, sent };
  };
  const input = { organizationId: "org-1", userId: "u-1", kind: "quote" as const, to: ["buyer@acme.example"], subject: "Quote QUO-1", text: "Hi", recordId: "q-1" };

  it("Microsoft 365 with the switch on: the e-mail carries its own history id", async () => {
    const m = provider("microsoft");
    expect(await sendCompanyEmail(input, { db: ledger(true), provider: m.p })).toMatchObject({ ok: true, mode: "sent", historyId: "h-1" });
    expect(m.sent[0].trackingRef).toBe("h-1");
  });
  it("switch off, a failed switch read, or another provider: no tracking ref (the send is as before)", async () => {
    for (const [on, name] of [[false, "microsoft"], ["error", "microsoft"], [true, "resend"]] as const) {
      const m = provider(name);
      await sendCompanyEmail(input, { db: ledger(on), provider: m.p });
      expect(m.sent[0]).not.toHaveProperty("trackingRef");
    }
  });
});

const copy = (over: Partial<SentCopy> = {}): SentCopy => ({ id: "AAMk-1", internetMessageId: "<m1@acme-test.example>", conversationId: "CONV-1", subject: "Quote QUO-1",
  to: ["buyer@acme.example"], sentAt: "2026-12-07T10:00:30Z", ref: null, ...over });
const CONNECTED = Date.parse("2026-12-01T00:00:00Z");
const pending = (over: Partial<PendingSent> = {}): PendingSent => ({ id: "h-1", subject: "Quote QUO-1", to: "Buyer@Acme.example", sentAt: "2026-12-07T10:00:00Z", ...over });

describe("finding the sent copy", () => {
  it("keeps only our own header from a Sent Items message; drops one with no id or time", () => {
    expect(toSentCopy({ id: "A", sentDateTime: "2026-12-07T10:00:00Z", internetMessageId: "<x@y>", conversationId: "C", subject: "S",
      toRecipients: [{ emailAddress: { address: "Buyer@Acme.example" } }],
      internetMessageHeaders: [{ name: "Received", value: "secret" }, { name: "x-tolra-ref", value: "h-9" }] }))
      .toEqual({ id: "A", sentAt: "2026-12-07T10:00:00Z", internetMessageId: "<x@y>", conversationId: "C", subject: "S", to: ["buyer@acme.example"], ref: "h-9" });
    expect(toSentCopy({ id: "A" })).toBeNull();
  });
  it("by the header first, exactly", () => {
    const found = matchSentIds([pending()], [copy({ id: "other", subject: "Different", ref: "h-1" }), copy()], CONNECTED);
    expect(found.get("h-1")).toEqual({ internetMessageId: "<m1@acme-test.example>", conversationId: "CONV-1", sentMessageId: "other" });
  });
  it("else one unique subject + first recipient + five-minute match; two candidates or none: no match (never a guess)", () => {
    expect(matchSentIds([pending()], [copy()], CONNECTED).get("h-1")?.sentMessageId).toBe("AAMk-1");
    expect(matchSentIds([pending()], [copy(), copy({ id: "AAMk-2" })], CONNECTED).size).toBe(0);
    expect(matchSentIds([pending()], [copy({ sentAt: "2026-12-07T10:30:00Z" })], CONNECTED).size).toBe(0);
    expect(matchSentIds([pending()], [copy({ to: ["someone@else.example"] })], CONNECTED).size).toBe(0);
    expect(matchSentIds([pending()], [copy({ ref: "h-other" })], CONNECTED).size).toBe(0); // a copy tagged for another e-mail is never reused
  });
  it("review #776 N1: the fallback is used only for e-mails sent since the current Microsoft 365 connection; the header always works", () => {
    // sent before the connection was made (so maybe through Resend): a manual Outlook copy with the same subject is never taken for it
    expect(matchSentIds([pending()], [copy()], Date.parse("2026-12-07T10:00:01Z")).size).toBe(0);
    expect(matchSentIds([pending()], [copy()], null).size).toBe(0); // not connected, or the connection couldn't be read
    expect(matchSentIds([pending()], [copy()], Date.parse("2026-12-07T10:00:00Z")).get("h-1")?.sentMessageId).toBe("AAMk-1");
    expect(matchSentIds([pending()], [copy({ ref: "h-1" })], null).get("h-1")?.sentMessageId).toBe("AAMk-1");
  });
  it("one copy is never given to two e-mails: a fallback copy that fits two pending e-mails goes to neither", () => {
    expect(matchSentIds([pending({ id: "h-1" }), pending({ id: "h-2" })], [copy()], CONNECTED).size).toBe(0);
    // by the header the copy is exact, whatever else is pending
    const tagged = matchSentIds([pending({ id: "h-1" }), pending({ id: "h-2" })], [copy({ ref: "h-1" })], CONNECTED);
    expect([...tagged.keys()]).toEqual(["h-1"]);
  });
  it("follow-up to #776: two like e-mails and two like copies match nothing; an unlike e-mail still matches its own copy; a taken copy is never offered", () => {
    // two e-mails with the same subject and recipient two minutes apart, two copies: which is which is a guess
    const a = pending({ id: "h-1" });
    const b = pending({ id: "h-2", sentAt: "2026-12-07T10:02:00Z" });
    expect(matchSentIds([a, b], [copy({ id: "C1" }), copy({ id: "C2", sentAt: "2026-12-07T10:02:00Z" })], CONNECTED).size).toBe(0);
    // a different subject is its own: matched exactly one to one
    const c = pending({ id: "h-3", subject: "Invoice INV-9" });
    const found = matchSentIds([a, c], [copy({ id: "C1" }), copy({ id: "C3", subject: "Invoice INV-9" })], CONNECTED);
    expect([...found.entries()].map(([k, v]) => [k, v.sentMessageId])).toEqual([["h-1", "C1"], ["h-3", "C3"]]);
    // review #776 (Neon M1): pending is newest first; only the OLDER e-mail's copy is visible yet. The newer row must not take it.
    const older = pending({ id: "h-1" });
    const newer = pending({ id: "h-2", sentAt: "2026-12-07T10:02:00Z" });
    expect(matchSentIds([newer, older], [copy({ id: "C1", sentAt: "2026-12-07T10:00:01Z" })], CONNECTED).size).toBe(0);
    // a copy an earlier check stored on another e-mail is never offered again
    expect(matchSentIds([a], [copy({ id: "C1" })], CONNECTED, new Set(["C1"])).size).toBe(0);
  });
});

describe("reading Sent Items", () => {
  it("GET only, on sentitems, with the fixed select; follows only Graph's own paging links, at most four pages", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method });
      return new Response(JSON.stringify({ value: [{ id: `A${calls.length}`, sentDateTime: "2026-12-07T10:00:00Z" }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/next" }), { status: 200 });
    }) as typeof fetch;
    const out = await listSentSince("AT", "2026-12-07T09:55:00Z", fetchImpl);
    expect(out).toHaveLength(4);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    const first = new URL(calls[0].url);
    expect(first.pathname).toBe("/v1.0/me/mailFolders/sentitems/messages");
    expect(first.searchParams.get("$select")).toBe(SENT_SELECT);
    const evilCalls: string[] = [];
    const evil = (async (url: string) => { evilCalls.push(String(url)); return new Response(JSON.stringify({ value: [], "@odata.nextLink": "https://evil.example/steal" }), { status: 200 }); }) as typeof fetch;
    expect(await listSentSince("AT", "2026-12-07T09:55:00Z", evil)).toEqual([]);
    expect(evilCalls).toHaveLength(1);
  });
  it("review #776 N2/N3: newest first; once the shared budget is spent the pages read so far are kept", async () => {
    const urls: string[] = [];
    const budget = new AbortController();
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      urls.push(String(url));
      if (urls.length === 2) {
        budget.abort();
        throw init?.signal?.reason ?? new Error("aborted");
      }
      return new Response(JSON.stringify({ value: [{ id: "A1", sentDateTime: "2026-12-07T10:00:00Z" }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/next" }), { status: 200 });
    }) as typeof fetch;
    const out = await listSentSince("AT", "2026-12-07T09:55:00Z", fetchImpl, budget.signal);
    expect(new URL(urls[0]).searchParams.get("$orderby")).toBe("sentDateTime desc");
    expect(out.map((c) => c.id)).toEqual(["A1"]);
    expect(urls).toHaveLength(2);
    // a failure that is not the budget still throws (the caller turns it into "failed")
    await expect(listSentSince("AT", "2026-12-07T09:55:00Z", (async () => new Response("", { status: 503 })) as unknown as typeof fetch, new AbortController().signal)).rejects.toThrow();
    expect(CATCH_UP_BUDGET_MS).toBe(10_000);
  });
});

describe("catching up one company", () => {
  function service(rows: unknown, opts: { selectError?: unknown; rpcError?: unknown; connection?: unknown; taken?: unknown[]; takenError?: unknown } = {}) {
    const calls: Array<[string, ...unknown[]]> = [];
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "gte", "order"]) chain[m] = (...a: unknown[]) => { calls.push([m, ...a]); return chain; };
    chain.in = async (...a: unknown[]) => { calls.push(["in", ...a]); return { data: opts.takenError ? null : (opts.taken ?? []), error: opts.takenError ?? null }; };
    chain.limit = async () => ({ data: opts.selectError ? null : rows, error: opts.selectError ?? null });
    chain.maybeSingle = async () => ({ data: opts.connection === undefined ? { status: "connected", connected_at: "2026-12-01T00:00:00Z" } : opts.connection, error: null });
    const db = {
      from: (t: string) => { calls.push(["from", t]); return chain; },
      rpc: async (fn: string, args: unknown) => { calls.push(["rpc", fn, args]); return { data: opts.rpcError ? null : true, error: opts.rpcError ?? null }; },
    } as unknown as SupabaseClient;
    return { db, calls };
  }
  const sentPage = (value: unknown[]) => (async () => new Response(JSON.stringify({ value }), { status: 200 })) as unknown as typeof fetch;
  const NOW = () => Date.parse("2026-12-07T11:00:00Z");

  it("finds this company's recently sent e-mails with no ids and stores what Sent Items says, through record_sent_ids only", async () => {
    const { db, calls } = service([{ id: "h-1", subject: "Quote QUO-1", to_email: "buyer@acme.example", sent_at: "2026-12-07T10:00:00Z" }]);
    const token = vi.fn(async () => "AT");
    const out = await catchUpSentIds({ service: db, org: "org-1", accessToken: token, now: NOW,
      fetchImpl: sentPage([{ id: "AAMk-1", sentDateTime: "2026-12-07T10:00:05Z", internetMessageId: "<m1@x>", conversationId: "CONV", subject: "Quote QUO-1",
        toRecipients: [{ emailAddress: { address: "buyer@acme.example" } }], internetMessageHeaders: [{ name: "X-Tolra-Ref", value: "h-1" }] }]) });
    expect(out).toEqual({ status: "recorded", pending: 1, recorded: 1 });
    expect(calls).toContainEqual(["eq", "organization_id", "org-1"]);
    expect(calls).toContainEqual(["eq", "status", "sent_via_system"]);
    expect(calls).toContainEqual(["is", "internet_message_id", null]);
    expect(calls.filter((c) => c[0] === "rpc")).toEqual([["rpc", "record_sent_ids", { p_org: "org-1", p_history: "h-1", p_internet_message_id: "<m1@x>", p_conversation_id: "CONV", p_sent_message_id: "AAMk-1" }]]);
  });
  it("review #776: newest pending first; the fallback follows the connection's start; a token that never comes is cut off by the budget", async () => {
    const rows = [{ id: "h-1", subject: "S", to_email: "a@b.example", sent_at: "2026-12-07T10:00:00Z" }];
    const page = sentPage([{ id: "A", sentDateTime: "2026-12-07T10:00:01Z", subject: "S", toRecipients: [{ emailAddress: { address: "a@b.example" } }] }]);
    const ok = service(rows);
    expect(await catchUpSentIds({ service: ok.db, org: "o", accessToken: async () => "AT", now: NOW, fetchImpl: page })).toEqual({ status: "recorded", pending: 1, recorded: 1 });
    expect(ok.calls).toContainEqual(["order", "sent_at", { ascending: false }]);
    expect(ok.calls).toContainEqual(["select", "status, connected_at"]);
    // connected AFTER the e-mail was sent (it may have gone through Resend): no fallback match
    const later = service(rows, { connection: { status: "connected", connected_at: "2026-12-07T10:30:00Z" } });
    expect(await catchUpSentIds({ service: later.db, org: "o", accessToken: async () => "AT", now: NOW, fetchImpl: page })).toEqual({ status: "recorded", pending: 1, recorded: 0 });
    const gone = service(rows, { connection: { status: "disconnected", connected_at: "2026-12-01T00:00:00Z" } });
    expect((await catchUpSentIds({ service: gone.db, org: "o", accessToken: async () => "AT", now: NOW, fetchImpl: page })).recorded).toBe(0);
    // a hung token: the budget ends it, the mailbox is never read
    const spent = new AbortController();
    const fetchSpy = vi.fn(page);
    const hung = catchUpSentIds({ service: service(rows).db, org: "o", accessToken: () => new Promise<string | null>(() => {}), now: NOW, fetchImpl: fetchSpy, budget: spent.signal });
    spent.abort();
    expect(await hung).toEqual({ status: "failed", pending: 1, recorded: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("follow-up to #776: a Sent Items copy already stored on another e-mail is never used again; if that can't be read, header matches only", async () => {
    const rows = [{ id: "h-2", subject: "S", to_email: "a@b.example", sent_at: "2026-12-07T10:00:00Z" }];
    const page = sentPage([{ id: "A", sentDateTime: "2026-12-07T10:00:01Z", subject: "S", toRecipients: [{ emailAddress: { address: "a@b.example" } }] }]);
    const free = service(rows);
    expect((await catchUpSentIds({ service: free.db, org: "o", accessToken: async () => "AT", now: NOW, fetchImpl: page })).recorded).toBe(1);
    expect(free.calls).toContainEqual(["in", "sent_message_id", ["A"]]);
    expect(free.calls).toContainEqual(["eq", "organization_id", "o"]);
    const taken = service(rows, { taken: [{ sent_message_id: "A" }] }); // an earlier check gave A to another e-mail
    expect((await catchUpSentIds({ service: taken.db, org: "o", accessToken: async () => "AT", now: NOW, fetchImpl: page })).recorded).toBe(0);
    const unreadable = service(rows, { takenError: { code: "XX000" } });
    expect((await catchUpSentIds({ service: unreadable.db, org: "o", accessToken: async () => "AT", now: NOW, fetchImpl: page })).recorded).toBe(0);
  });
  it("nothing pending: the mailbox isn't read and no token is asked for", async () => {
    const token = vi.fn(async () => "AT");
    expect(await catchUpSentIds({ service: service([]).db, org: "org-1", accessToken: token, now: NOW })).toEqual({ status: "nothing_pending", pending: 0, recorded: 0 });
    expect(token).not.toHaveBeenCalled();
  });
  it("p184 not applied, no token, Graph down or a database error: a status, never a throw", async () => {
    const rows = [{ id: "h-1", subject: "S", to_email: "a@b.example", sent_at: "2026-12-07T10:00:00Z" }];
    expect((await catchUpSentIds({ service: service(rows, { selectError: { code: "42703", message: "column email_history.internet_message_id does not exist" } }).db, org: "o", accessToken: async () => "AT", now: NOW })).status).toBe("not_applied");
    expect((await catchUpSentIds({ service: service(rows).db, org: "o", accessToken: async () => null, now: NOW })).status).toBe("no_token");
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    expect((await catchUpSentIds({ service: service(rows).db, org: "o", accessToken: async () => "AT", now: NOW, fetchImpl: down })).status).toBe("failed");
    const page = sentPage([{ id: "A", sentDateTime: "2026-12-07T10:00:01Z", subject: "S", toRecipients: [{ emailAddress: { address: "a@b.example" } }] }]);
    expect((await catchUpSentIds({ service: service(rows, { rpcError: { code: "XX000" } }).db, org: "o", accessToken: async () => "AT", now: NOW, fetchImpl: page })).status).toBe("failed");
    expect((await catchUpSentIds({ service: { from: () => { throw new Error("down"); } } as unknown as SupabaseClient, org: "o", accessToken: async () => "AT", now: NOW })).status).toBe("failed");
  });
});

describe("wiring", () => {
  const read = (f: string) => readFileSync(path.resolve(__dirname, "../..", f), "utf8");
  it("the inbox check catches up sent ids BEFORE storing new mail, and only with the switch on", () => {
    const inbox = read("lib/integrations/microsoft/inbox.ts");
    for (const fn of ["export async function checkCompanyInbox", "export async function runMailboxPollPass"]) {
      const body = inbox.slice(inbox.indexOf(fn));
      const catchUp = body.indexOf("catchUpSentIds(");
      expect(catchUp).toBeGreaterThan(-1);
      expect(catchUp).toBeLessThan(body.indexOf("pollMailbox({"));
      expect(body.slice(0, catchUp)).toMatch(/if \(store\.threaded\)/);
    }
  });
  it("the send adds the ref only for Microsoft 365 with the switch on; sent-ids.ts never writes to the mailbox", () => {
    expect(read("lib/email/send-company-email.ts")).toContain('provider.name === "microsoft" && await inboxFlowOnFor(db, input.organizationId) ? { ...email, trackingRef: reservation.history_id } : email');
    const src = read("lib/integrations/microsoft/sent-ids.ts");
    expect(src).not.toMatch(/method: "(POST|PATCH|PUT|DELETE)"/);
    expect(src).not.toMatch(/\.(insert|update|delete|upsert)\(/);
  });
});
