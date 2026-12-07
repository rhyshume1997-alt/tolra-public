/**
 * /api/mail routes, with the real auth guard (fake Supabase client) and fetch mocked: the mailbox belongs to one company
 * and only its admins reach Microsoft (its office people too, for reply and forward only); everyone else, and an unconfigured
 * deployment, get a refusal with zero calls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [] }), headers: async () => new Headers() }));

type Who = { role: string; secondary?: string | null; org: string };
let who: Who;
let rpcResults: Record<string, { data?: unknown; error?: { code: string; message: string } | null }>;
const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
let tables: Record<string, unknown>;

const chain = (result: unknown) => {
  const c: unknown = new Proxy(() => undefined, { get: (_, prop) => (prop === "maybeSingle" || prop === "single" ? () => Promise.resolve({ data: result, error: null }) : () => c) });
  return c;
};

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) },
    from: (table: string) => (table === "user_profiles"
      ? chain({ id: "user-1", email: "a@example.test", full_name: "A", role: who.role, secondary_role: who.secondary ?? null, organization_id: who.org, active: true, must_change_password: false })
      : chain(tables[table] ?? null)),
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      if (name === "current_user_organization_id") return { data: who.org, error: null };
      if (name === "has_org_role") return { data: (args.allowed_roles as string[]).some((r) => r === who.role || r === who.secondary), error: null };
      return { error: null, data: null, ...rpcResults[name] };
    },
  }),
}));

import { POST as forward } from "@/app/api/mail/forward/route";
import { POST as poll } from "@/app/api/mail/poll/route";
import { GET as replyTo, POST as reply } from "@/app/api/mail/reply/route";
import { POST as resolve } from "@/app/api/mail/resolve/route";
import { GET as status } from "@/app/api/mail/status/route";
import { POST as send } from "@/app/api/mail/send/route";
import { resetTokenCache } from "@/lib/m365/graph";

const MAPPED = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
/** The company switch inbox-flow:on (organization_settings.hidden_nav); off unless a test sets it. */
const switchOn = () => { tables.organization_settings = { hidden_nav: ["inbox-flow:on"] }; };
const OTHER = "99999999-4f50-4a6b-8c7d-9e0f1a2b3c4d";
const INBOUND = "7b0f4a3c-1d2e-4c5b-8f6a-123456789abc";
const ENV_KEYS = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MS_MAILBOX", "MS_ORGANIZATION_ID", "MS_MAILBOX_DENY_DOMAINS", "EMAIL_RECIPIENT_DOMAINS", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"];
const saved: Record<string, string | undefined> = {};
let fetchCalls: Array<{ url: string; method: string; body?: string }>;
let messageReplyTo: string[];

const post = (url: string, body: unknown, headers: Record<string, string> = {}) => new Request(`https://app.test${url}`, { method: "POST", body: JSON.stringify(body), headers });
const routes: Array<[string, (r: Request) => Promise<Response>, unknown]> = [
  ["/api/mail/poll", poll, {}],
  ["/api/mail/send", send, { to: "a@example.test", subject: "S", body: "B" }],
  ["/api/mail/reply", reply, { inboundEmailId: INBOUND, comment: "C" }],
  ["/api/mail/forward", forward, { inboundEmailId: INBOUND, to: "a@example.test", comment: "C" }],
];
const configure = (extra: Record<string, string> = {}) => Object.assign(process.env, { MS_TENANT_ID: "t", MS_CLIENT_ID: "c", MS_CLIENT_SECRET: "s", MS_MAILBOX: "mail@fixture-tolra.onmicrosoft.com", MS_ORGANIZATION_ID: MAPPED, EMAIL_RECIPIENT_DOMAINS: "example.test", ...extra });
const sentToMicrosoft = () => fetchCalls.filter((c) => c.method === "POST" && c.url.includes("graph.microsoft.com"));
const microsoftCalls = () => fetchCalls.filter((c) => c.url.includes("login.microsoftonline.com") || c.url.includes("graph.microsoft.com"));

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:1";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  who = { role: "admin", org: MAPPED };
  rpcResults = { reserve_mail_send: { data: { send_id: "s1", history_id: "h1" } } };
  rpcCalls.length = 0;
  tables = { inbound_emails: { received_at: null, graph_message_id: "AAA", subject: "RFQ", rfq_id: null } };
  messageReplyTo = [];
  fetchCalls = [];
  resetTokenCache();
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), method: init?.method ?? "GET", body: init?.body ? String(init.body) : undefined };
    fetchCalls.push(call);
    if (call.url.includes("login.microsoftonline.com")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
    if (call.method === "POST") return new Response(null, { status: 202 });
    if (call.url.includes("/inbox/messages")) return new Response(JSON.stringify({ value: [] }), { status: 200 });
    return new Response(JSON.stringify({ from: { emailAddress: { address: "buyer@example.test" } }, replyTo: messageReplyTo.map((address) => ({ emailAddress: { address } })) }), { status: 200 });
  });
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  vi.unstubAllGlobals();
});

describe("Microsoft 365 mail not configured", () => {
  it.each(routes)("%s answers 503 and calls neither Microsoft nor the mail database functions", async (url, handler, body) => {
    const res = await handler(post(url, body));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Microsoft 365 mail is not configured" });
    expect(fetchCalls).toHaveLength(0);
    expect(rpcCalls.filter((c) => /mail|inbound/.test(c.name))).toHaveLength(0);
  });

  it.each(routes)("%s: no mapped company (MS_ORGANIZATION_ID missing or not a uuid) is off too", async (url, handler, body) => {
    for (const value of [undefined, "", "jnr"]) {
      configure();
      if (value === undefined) delete process.env.MS_ORGANIZATION_ID;
      else process.env.MS_ORGANIZATION_ID = value;
      expect((await handler(post(url, body))).status).toBe(503);
    }
    expect(fetchCalls).toHaveLength(0);
  });

  it.each(routes)("%s refuses (503) a denied mailbox domain and calls nothing", async (url, handler, body) => {
    configure({ MS_MAILBOX: "boss@jnr.example", MS_MAILBOX_DENY_DOMAINS: "jnr.example" });
    const res = await handler(post(url, body));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/not allowed/);
    expect(fetchCalls).toHaveLength(0);
  });
});

describe("/api/mail/status (drives the RFQ Check inbox button)", () => {
  it("says not configured when Microsoft 365 is off, and calls nothing", async () => {
    const res = await status();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ configured: false });
    expect(fetchCalls).toHaveLength(0);
  });

  it("says configured for the mapped company's admin, without returning any setting", async () => {
    configure();
    const res = await status();
    expect(await res.json()).toEqual({ configured: true });
    expect(fetchCalls).toHaveLength(0);
  });

  it("says not configured for another company's admin, a denied mailbox, and refuses non-admins", async () => {
    configure();
    who = { role: "admin", org: OTHER };
    expect(await (await status()).json()).toEqual({ configured: false });
    who = { role: "admin", org: MAPPED };
    configure({ MS_MAILBOX: "boss@jnr.example", MS_MAILBOX_DENY_DOMAINS: "jnr.example" });
    expect(await (await status()).json()).toEqual({ configured: false });
    who = { role: "office", org: MAPPED };
    expect((await status()).status).toBe(403);
  });
});

describe("who may use the mailbox", () => {
  it.each(routes)("%s: the mapped company's admin gets through to Microsoft", async (url, handler, body) => {
    configure();
    const res = await handler(post(url, body));
    expect(res.status).toBe(200);
    expect(microsoftCalls().length).toBeGreaterThan(0);
  });

  it.each(routes)("%s: another company's admin gets 403 and nothing is sent to Microsoft", async (url, handler, body) => {
    configure();
    who = { role: "admin", org: OTHER };
    const res = await handler(post(url, body));
    expect(res.status).toBe(403);
    expect(fetchCalls).toHaveLength(0);
    expect(rpcCalls.filter((c) => /mail|inbound/.test(c.name))).toHaveLength(0);
  });

  // Office may reply to and forward a stored e-mail (plan "email to invoice" PR 5, Rhys's answer G); every other endpoint stays admin only.
  it.each(["office", "workshop", "viewer"])("%s of the mapped company gets 403 on every endpoint it may not use, with zero calls", async (role) => {
    configure();
    who = { role, org: MAPPED };
    for (const [url, handler, body] of routes) {
      if (role === "office" && /reply|forward/.test(url)) continue;
      expect((await handler(post(url, body))).status, url).toBe(403);
    }
    expect(fetchCalls).toHaveLength(0);
    expect(rpcCalls.filter((c) => /mail|inbound/.test(c.name))).toHaveLength(0);
  });

  it("office of the mapped company replies and forwards: reserved in the database first, then sent", async () => {
    configure();
    switchOn();
    who = { role: "office", org: MAPPED };
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }))).status).toBe(200);
    expect((await forward(post("/api/mail/forward", { inboundEmailId: INBOUND, to: "a@example.test", comment: "C" }))).status).toBe(200);
    expect(rpcCalls.filter((c) => c.name === "reserve_mail_send").map((c) => c.args.p_kind)).toEqual(["reply", "forward"]);
    expect(fetchCalls.filter((c) => c.method === "POST" && /\/(reply|forward)$/.test(c.url))).toHaveLength(2);
  });

  it("office before proposal p188: the database refuses the reservation, the person is told to use the mail app, nothing is posted", async () => {
    configure();
    switchOn();
    who = { role: "office", org: MAPPED };
    rpcResults.reserve_mail_send = { data: null, error: { code: "42501", message: "not authorised" } };
    for (const [url, handler, body] of routes.filter(([url]) => /reply|forward/.test(url))) {
      const res = await handler(post(url, body));
      expect(res.status, url).toBe(403);
      expect((await res.json()).error).toMatch(/Only an admin can send from Tolra until the database update is applied/);
    }
    expect(fetchCalls.filter((c) => c.method === "POST" && c.url.includes("graph.microsoft.com"))).toHaveLength(0);
  });

  it.each(routes)("%s refuses a cross-site request before anything else", async (url, handler, body) => {
    configure();
    expect((await handler(post(url, body, { origin: "https://evil.test" }))).status).toBe(403);
    expect(fetchCalls).toHaveLength(0);
    expect(rpcCalls).toHaveLength(0);
  });
});

describe("input and recipients", () => {
  it("validates input before any mail is sent", async () => {
    configure();
    expect((await send(post("/api/mail/send", { to: "not-an-address", subject: "S", body: "B" }))).status).toBe(400);
    expect((await reply(post("/api/mail/reply", { inboundEmailId: "nope", comment: "C" }))).status).toBe(400);
    expect((await forward(post("/api/mail/forward", { inboundEmailId: INBOUND, to: "x", comment: "" }))).status).toBe(400);
    expect(fetchCalls).toHaveLength(0);
  });

  it("send respects EMAIL_RECIPIENT_DOMAINS as a strict list", async () => {
    configure();
    expect((await send(post("/api/mail/send", { to: "someone@real-customer.com", subject: "S", body: "B" }))).status).toBe(403);
    expect(fetchCalls).toHaveLength(0);
  });

  it("forward checks the address it forwards to", async () => {
    configure();
    expect((await forward(post("/api/mail/forward", { inboundEmailId: INBOUND, to: "someone@real-customer.com", comment: "" }))).status).toBe(403);
    expect(fetchCalls).toHaveLength(0);
  });

  it("reply goes to the sender when there is no Reply-To, and logs who", async () => {
    configure();
    const res = await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }));
    expect(res.status).toBe(200);
    expect(fetchCalls.filter((c) => c.method === "POST" && c.url.endsWith("/reply"))).toHaveLength(1);
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")?.args).toMatchObject({ p_kind: "reply", p_recipients: ["buyer@example.test"] });
  });

  it("a plain reply is Microsoft's own default (no toRecipients), after every address it would reach was checked and logged", async () => {
    configure();
    messageReplyTo = ["ok@example.test", "also@example.test"];
    await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }));
    const posted = fetchCalls.find((c) => c.method === "POST" && c.url.endsWith("/reply"))!;
    expect(JSON.parse(posted.body!)).toEqual({ comment: "C" });
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")?.args.p_recipients).toEqual(["ok@example.test", "also@example.test"]);
  });

  it("reply with a Reply-To outside the allowed set is refused and nothing is posted", async () => {
    configure();
    messageReplyTo = ["attacker@elsewhere.example"];
    const res = await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }));
    expect(res.status).toBe(403);
    expect(fetchCalls.filter((c) => c.method === "POST" && c.url.includes("graph.microsoft.com"))).toHaveLength(0);
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")).toBeUndefined();
  });

  it("reply is refused when ANY effective recipient is outside the set, and logs all of them when all pass", async () => {
    configure();
    messageReplyTo = ["ok@example.test", "attacker@elsewhere.example"];
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }))).status).toBe(403);
    messageReplyTo = ["ok@example.test", "also@example.test"];
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }))).status).toBe(200);
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")?.args.p_recipients).toEqual(["ok@example.test", "also@example.test"]);
  });

  // Codex review #769: the Clarify dialog shows exactly who the reply goes to, and sends only to what it shows.
  it("GET says who a reply goes to (Reply-To, else the sender) and its subject, and sends nothing", async () => {
    configure();
    switchOn();
    messageReplyTo = ["orders@example.test"];
    const res = await replyTo(new Request(`https://app.test/api/mail/reply?inboundEmailId=${INBOUND}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ to: ["orders@example.test"], subject: "Re: RFQ" });
    expect(fetchCalls.filter((c) => c.method !== "GET" && c.url.includes("graph.microsoft.com"))).toHaveLength(0);
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")).toBeUndefined();
    expect((await replyTo(new Request("https://app.test/api/mail/reply?inboundEmailId=nope"))).status).toBe(400);
  });

  it("GET is refused for workshop and calls nothing", async () => {
    configure();
    switchOn();
    who = { role: "workshop", org: MAPPED };
    expect((await replyTo(new Request(`https://app.test/api/mail/reply?inboundEmailId=${INBOUND}`))).status).toBe(403);
    expect(microsoftCalls()).toHaveLength(0);
  });

  // Neon on #769 (M1): Microsoft documents toRecipients on /reply as adding people, never as replacing the default, so the To must keep every
  // default address; then the checked, logged and sent list is the same whether Microsoft adds or replaces.
  it("with `to` that adds someone, the reply posts the whole list (the default's addresses and the added), logged as those, with the Subject box's subject", async () => {
    configure();
    switchOn();
    messageReplyTo = ["buyer@example.test"];
    const res = await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["Buyer@Example.test", "buyer@example.test", "jo@example.test"], subject: "Which revision?" }));
    expect(res.status).toBe(200);
    const posted = fetchCalls.find((c) => c.method === "POST" && c.url.endsWith("/reply"))!;
    expect(JSON.parse(posted.body!)).toEqual({ message: { toRecipients: [{ emailAddress: { address: "buyer@example.test" } }, { emailAddress: { address: "jo@example.test" } }], subject: "Which revision?" }, comment: "C" });
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")?.args).toMatchObject({ p_kind: "reply", p_recipients: ["buyer@example.test", "jo@example.test"], p_subject: "Which revision?" });
  });

  it("with `to` equal to the default, no toRecipients is posted (Microsoft's documented default)", async () => {
    configure();
    switchOn();
    messageReplyTo = ["buyer@example.test"];
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["BUYER@example.test"], subject: "S" }))).status).toBe(200);
    const posted = fetchCalls.find((c) => c.method === "POST" && c.url.endsWith("/reply"))!;
    expect(JSON.parse(posted.body!)).toEqual({ message: { subject: "S" }, comment: "C" });
  });

  it("a To that leaves out the customer is refused (422) and nothing is reserved or posted, even though the new address is allowed", async () => {
    configure();
    switchOn();
    messageReplyTo = ["buyer@example.test"];
    const res = await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["jo@example.test"] }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/buyer@example\.test/);
    expect(sentToMicrosoft()).toHaveLength(0);
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")).toBeUndefined();
  });

  it("a Reply-To outside the allowed list can't be bypassed by a `to` of allowed addresses: it must stay in To, then it is checked", async () => {
    configure();
    switchOn();
    messageReplyTo = ["attacker@elsewhere.example"];
    // The person's To is allowed but doesn't contain the Reply-To: 422 (it must stay in To) before anything else.
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["buyer@example.test"] }))).status).toBe(422);
    // With it kept in To the allowed-list check refuses it.
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["buyer@example.test", "attacker@elsewhere.example"] }))).status).toBe(403);
    expect(sentToMicrosoft()).toHaveLength(0);
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")).toBeUndefined();
  });

  it("the same To addresses in another order are the same send (same key), so a reorder can't send twice (ChatGPT on #769)", async () => {
    configure();
    switchOn();
    messageReplyTo = ["buyer@example.test"];
    await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["jo@example.test", "buyer@example.test"], subject: "S" }));
    await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["buyer@example.test", "jo@example.test"], subject: "S" }));
    const keys = rpcCalls.filter((c) => c.name === "reserve_mail_send").map((c) => c.args.p_key as string);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    // Different addresses are still a different send.
    messageReplyTo = ["buyer@example.test"];
    await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["buyer@example.test"], subject: "S" }));
    expect(rpcCalls.filter((c) => c.name === "reserve_mail_send")[2].args.p_key).not.toBe(keys[0]);
  });

  it("with `to`, any address outside the allowed set is refused and nothing is posted", async () => {
    configure();
    switchOn();
    messageReplyTo = ["buyer@example.test"];
    const res = await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["buyer@example.test", "attacker@elsewhere.example"] }));
    expect(res.status).toBe(403);
    expect(fetchCalls.filter((c) => c.method === "POST" && c.url.includes("graph.microsoft.com"))).toHaveLength(0);
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")).toBeUndefined();
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["not an address"] }))).status).toBe(400);
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: [] }))).status).toBe(400);
  });
});

describe("poll state", () => {
  it("a stored paging link that isn't Microsoft Graph's is discarded and never followed", async () => {
    configure();
    tables.mail_poll_state = { next_link: "https://evil.example/v1.0/users/x/messages?skiptoken=1", checkpoint: null };
    const res = await poll(post("/api/mail/poll", {}));
    expect(res.status).toBe(200);
    expect(fetchCalls.some((c) => c.url.includes("evil.example"))).toBe(false);
    expect(fetchCalls.some((c) => c.url.includes("/inbox/messages?"))).toBe(true);
    expect(rpcCalls.filter((c) => c.name === "save_mail_poll_state")[0].args).toEqual({ p_next_link: null, p_checkpoint: null });
  });

  it("a valid stored link is resumed from", async () => {
    configure();
    const link = "https://graph.microsoft.com/v1.0/users/mail%40fixture-tolra.onmicrosoft.com/mailFolders/inbox/messages?skiptoken=1";
    tables.mail_poll_state = { next_link: link, checkpoint: null };
    expect((await poll(post("/api/mail/poll", {}))).status).toBe(200);
    expect(fetchCalls.filter((c) => c.url.includes("/inbox/messages")).map((c) => c.url)).toEqual([link]);
  });
});

describe("send accounting", () => {
  it("reserves before sending, and records the key the server computed (same e-mail, same key)", async () => {
    configure();
    await send(post("/api/mail/send", { to: "a@example.test", subject: "S", body: "B" }));
    await send(post("/api/mail/send", { to: "a@example.test", subject: "S", body: "B" }));
    await send(post("/api/mail/send", { to: "a@example.test", subject: "S", body: "B2" }));
    const keys = rpcCalls.filter((c) => c.name === "reserve_mail_send").map((c) => c.args.p_key as string);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    const order = rpcCalls.map((c) => c.name).filter((n) => /mail_send/.test(n));
    expect(order.slice(0, 2)).toEqual(["reserve_mail_send", "complete_mail_send"]);
    expect(rpcCalls.find((c) => c.name === "complete_mail_send")?.args).toEqual({ p_id: "s1", p_outcome: "accepted" });
  });

  it("202 is recorded as accepted, not delivered", async () => {
    configure();
    const res = await send(post("/api/mail/send", { to: "a@example.test", subject: "S", body: "B" }));
    expect(await res.json()).toMatchObject({ status: "accepted" });
  });

  it("a key already sending / accepted / unknown answers 409 and sends nothing", async () => {
    configure();
    rpcResults.reserve_mail_send = { data: null, error: { code: "PT409", message: "Already sent or outcome unknown - check Sent Items before retrying" } };
    const res = await send(post("/api/mail/send", { to: "a@example.test", subject: "S", body: "B" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Already sent or outcome unknown — check Sent Items before retrying");
    expect(fetchCalls.filter((c) => c.url.includes("/sendMail"))).toHaveLength(0);
  });

  it("over the hourly limit answers 429 and sends nothing", async () => {
    configure();
    rpcResults.reserve_mail_send = { data: null, error: { code: "PT429", message: "Rate limit exceeded. Max 20 emails per hour." } };
    expect((await send(post("/api/mail/send", { to: "a@example.test", subject: "S", body: "B" }))).status).toBe(429);
    expect(fetchCalls.filter((c) => c.url.includes("/sendMail"))).toHaveLength(0);
  });

  it("if the outcome can't be written the caller is told it is unknown", async () => {
    configure();
    rpcResults.complete_mail_send = { data: null, error: { code: "XX000", message: "db down" } };
    const res = await send(post("/api/mail/send", { to: "a@example.test", subject: "S", body: "B" }));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ status: "unknown", send_id: "s1" });
    expect(rpcCalls.find((c) => c.name === "write_audit")).toBeUndefined();
  });

  it("a definite refusal (400) is recorded failed", async () => {
    configure();
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => (String(url).includes("/sendMail") ? new Response(JSON.stringify({ error: { code: "ErrorInvalidRecipients" } }), { status: 400 }) : original(url, init)));
    const res = await send(post("/api/mail/send", { to: "a@example.test", subject: "S", body: "B" }));
    expect(res.status).toBe(502);
    expect(rpcCalls.find((c) => c.name === "complete_mail_send")?.args).toEqual({ p_id: "s1", p_outcome: "failed" });
  });

  it.each([["timeout", () => Promise.reject(new DOMException("timed out", "TimeoutError"))], ["server error", async () => new Response("bad gateway", { status: 502 })]])("a %s after the request went out is recorded unknown, and says so", async (_name, outcome) => {
    configure();
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => (String(url).includes("/sendMail") ? outcome() : original(url, init)));
    const res = await send(post("/api/mail/send", { to: "a@example.test", subject: "S", body: "B" }));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ status: "unknown", send_id: "s1" });
    expect(rpcCalls.find((c) => c.name === "complete_mail_send")?.args).toEqual({ p_id: "s1", p_outcome: "unknown" });
  });
});

describe("resolve", () => {
  it("is admin of the mapped company only, and audited", async () => {
    configure();
    const body = { sendId: INBOUND, as: "sent" };
    who = { role: "office", org: MAPPED };
    expect((await resolve(post("/api/mail/resolve", body))).status).toBe(403);
    who = { role: "admin", org: OTHER };
    expect((await resolve(post("/api/mail/resolve", body))).status).toBe(403);
    expect(rpcCalls.find((c) => c.name === "resolve_mail_send")).toBeUndefined();
    who = { role: "admin", org: MAPPED };
    rpcResults.resolve_mail_send = { data: "history-9" };
    const res = await resolve(post("/api/mail/resolve", body));
    expect(res.status).toBe(200);
    expect(rpcCalls.find((c) => c.name === "resolve_mail_send")?.args).toEqual({ p_id: INBOUND, p_as: "sent" });
    // The audit entry names the e-mail history row, with the ledger id kept in the metadata.
    expect(rpcCalls.find((c) => c.name === "write_audit")?.args).toMatchObject({ p_action: "UPDATE", p_entity_table: "email_history", p_entity_id: "history-9", p_metadata: { ledger_id: INBOUND } });
    expect(fetchCalls).toHaveLength(0);
  });
});

// Neon hand check on #769 (hard rule 4): everything new sits behind inbox-flow:on; the admin's reply and forward work as on main.
describe("with inbox-flow:on off", () => {
  const sent = () => fetchCalls.filter((c) => c.method === "POST" && c.url.includes("graph.microsoft.com"));

  it("office can't reply or forward: 404, nothing reserved or posted", async () => {
    configure();
    who = { role: "office", org: MAPPED };
    for (const [url, handler, body] of routes.filter(([url]) => /reply|forward/.test(url))) {
      const res = await handler(post(url, body));
      expect(res.status, url).toBe(404);
      expect((await res.json()).error).toBe("This is off for this company.");
    }
    expect(sent()).toHaveLength(0);
    expect(rpcCalls.find((c) => c.name === "reserve_mail_send")).toBeUndefined();
  });

  it("the recipients GET and a chosen To or Subject are refused, even for an admin", async () => {
    configure();
    expect((await replyTo(new Request(`https://app.test/api/mail/reply?inboundEmailId=${INBOUND}`))).status).toBe(404);
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["buyer@example.test"] }))).status).toBe(404);
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", subject: "Which revision?" }))).status).toBe(404);
    expect(sent()).toHaveLength(0);
    expect(microsoftCalls().filter((c) => c.url.includes("graph.microsoft.com"))).toHaveLength(0);
  });

  it("an admin's plain reply and forward still work as on main", async () => {
    configure();
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }))).status).toBe(200);
    expect((await forward(post("/api/mail/forward", { inboundEmailId: INBOUND, to: "a@example.test", comment: "C" }))).status).toBe(200);
    expect(sent()).toHaveLength(2);
  });

  // Neon on #769 (M2): requireProfile(["admin"]) lets a secondary_role admin in, so their plain reply and forward keep working with the switch off.
  it("an office user who is also a secondary admin: plain reply and forward work with the switch off; a chosen To still doesn't", async () => {
    configure();
    who = { role: "office", secondary: "admin", org: MAPPED };
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }))).status).toBe(200);
    expect((await forward(post("/api/mail/forward", { inboundEmailId: INBOUND, to: "a@example.test", comment: "C" }))).status).toBe(200);
    expect(sent()).toHaveLength(2);
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C", to: ["buyer@example.test"] }))).status).toBe(404);
    expect((await replyTo(new Request(`https://app.test/api/mail/reply?inboundEmailId=${INBOUND}`))).status).toBe(404);
  });

  it("a plain office user (no secondary admin) is still refused with the switch off", async () => {
    configure();
    who = { role: "office", secondary: null, org: MAPPED };
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }))).status).toBe(404);
  });

  it("a switch that can't be read is off", async () => {
    configure();
    who = { role: "office", org: MAPPED };
    tables.organization_settings = { hidden_nav: "inbox-flow:on" };
    expect((await reply(post("/api/mail/reply", { inboundEmailId: INBOUND, comment: "C" }))).status).toBe(404);
  });
});
