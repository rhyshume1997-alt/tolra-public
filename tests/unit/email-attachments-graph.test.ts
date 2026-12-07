/** Reading e-mail attachments from Microsoft Graph (lib/m365/graph.ts): GET only, file attachments only, small inline, large /$value, a size cap. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { GraphError, MAX_MAIL_ATTACHMENT_BYTES, type MailConfig, cappedStream, getMessageAttachment, listMessageAttachments, openMessageAttachment, resetTokenCache, toMailAttachment } from "@/lib/m365/graph";

const ORG = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
const appConfig: MailConfig = { tenantId: "t", clientId: "c", clientSecret: "s", mailbox: "mail@fixture-tolra.onmicrosoft.com", organizationId: ORG, pageSize: 50 };
const delegated: MailConfig = { ...appConfig, delegatedAccessToken: "delegated-token", mailbox: "me" };
const FILE = "#microsoft.graph.fileAttachment";

type Call = { url: string; method: string };
let calls: Call[];
let answer: (url: string) => Response;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  calls = [];
  resetTokenCache();
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET" });
    if (String(url).startsWith("https://login.microsoftonline.com/")) return json({ access_token: "tok", expires_in: 3600 });
    return answer(String(url));
  });
});
afterEach(() => vi.unstubAllGlobals());

const graphCalls = () => calls.filter((c) => c.url.startsWith("https://graph.microsoft.com/"));

describe("listing", () => {
  it("lists a message's attachments with GET on /me for a delegated connection, following Graph's own paging link", async () => {
    answer = (url) => url.includes("skiptoken")
      ? json({ value: [{ "@odata.type": "#microsoft.graph.itemAttachment", id: "B", name: "Fwd: old mail", size: 900 }] })
      : json({ value: [{ "@odata.type": FILE, id: "A", name: "Drawing Rev B.pdf", contentType: "application/pdf", size: 2048, isInline: false }],
               "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/messages/M1/attachments?$skiptoken=2" });
    const list = await listMessageAttachments("M1", delegated);
    expect(list).toEqual([
      { id: "A", name: "Drawing Rev B.pdf", contentType: "application/pdf", size: 2048, isInline: false, downloadable: true },
      { id: "B", name: "Fwd: old mail", contentType: null, size: 900, isInline: false, downloadable: false },
    ]);
    expect(graphCalls().every((c) => c.method === "GET")).toBe(true);
    expect(graphCalls()[0].url).toMatch(/^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/messages\/M1\/attachments\?\$select=/);
    expect(calls.some((c) => c.url.includes("login.microsoftonline.com"))).toBe(false); // the delegated token is used as is
  });

  it("never follows a paging link that leaves Microsoft Graph", async () => {
    answer = () => json({ value: [{ id: "A", name: "a.pdf", size: 1 }], "@odata.nextLink": "https://evil.example/steal" });
    expect(await listMessageAttachments("M1", appConfig)).toHaveLength(1);
    expect(calls.some((c) => c.url.includes("evil.example"))).toBe(false);
  });

  it("a file over the cap is listed but not fetchable", () => {
    expect(toMailAttachment({ id: "X", name: "huge.step", size: MAX_MAIL_ATTACHMENT_BYTES + 1 })?.downloadable).toBe(false);
    expect(toMailAttachment({ name: "no id" })).toBeNull();
  });
});

describe("fetching one file", () => {
  it("a small file comes from contentBytes (two GETs: the details, then the file)", async () => {
    const content = Buffer.from("%PDF-1.4 small").toString("base64");
    answer = (url) => url.includes("$select") ? json({ "@odata.type": FILE, id: "A", name: "a.pdf", contentType: "application/pdf", size: 14 })
      : json({ "@odata.type": FILE, id: "A", name: "a.pdf", size: 14, contentBytes: content });
    const file = await getMessageAttachment("M1", "A", appConfig);
    expect(new TextDecoder().decode(file.bytes)).toBe("%PDF-1.4 small");
    expect(file.name).toBe("a.pdf");
    expect(graphCalls().map((c) => c.method)).toEqual(["GET", "GET"]);
    expect(graphCalls()[0].url).toContain("/users/mail%40fixture-tolra.onmicrosoft.com/messages/M1/attachments/A");
  });

  it("a large file comes from /$value", async () => {
    const size = 4 * 1024 * 1024;
    answer = (url) => url.endsWith("/$value") ? new Response(new Uint8Array(size), { status: 200, headers: { "content-length": String(size) } })
      : json({ "@odata.type": FILE, id: "A", name: "big.pdf", size });
    const file = await getMessageAttachment("M1", "A", delegated);
    expect(file.bytes.byteLength).toBe(size);
    expect(graphCalls().map((c) => c.url.split("?")[0])).toEqual(["https://graph.microsoft.com/v1.0/me/messages/M1/attachments/A", "https://graph.microsoft.com/v1.0/me/messages/M1/attachments/A/$value"]);
  });

  it("refuses an attached e-mail or link, and anything over the cap, before reading any bytes", async () => {
    answer = () => json({ "@odata.type": "#microsoft.graph.referenceAttachment", id: "R", name: "OneDrive link", size: 10 });
    await expect(getMessageAttachment("M1", "R", appConfig)).rejects.toMatchObject({ code: "not_a_file" });
    expect(graphCalls()).toHaveLength(1);

    calls = [];
    answer = () => json({ "@odata.type": FILE, id: "H", name: "huge.pdf", size: MAX_MAIL_ATTACHMENT_BYTES + 1 });
    await expect(getMessageAttachment("M1", "H", appConfig)).rejects.toMatchObject({ code: "too_large", status: 413 });
    expect(graphCalls()).toHaveLength(1);
  });

  it("a stream longer than it said is still cut off at the cap", async () => {
    const said = 3 * 1024 * 1024 + 1;
    answer = (url) => url.endsWith("/$value") ? new Response(new Uint8Array(4 * 1024 * 1024), { status: 200 }) : json({ "@odata.type": FILE, id: "A", name: "a.pdf", size: said });
    await expect(getMessageAttachment("M1", "A", appConfig, said + 100)).rejects.toMatchObject({ code: "too_large" });
    expect(graphCalls().at(-1)?.url).toMatch(/\/\$value$/);
  });

  it("Microsoft's error text never reaches the message", async () => {
    answer = () => json({ error: { code: "ErrorItemNotFound", message: "secret detail about buyer@acme.example" } }, 404);
    const err = await getMessageAttachment("M1", "A", appConfig).catch((e: unknown) => e as GraphError);
    expect(err).toBeInstanceOf(GraphError);
    expect((err as GraphError).message).not.toContain("buyer@acme.example");
  });
});

describe("Open as a stream (Codex #767: files over Vercel's 4.5 MB body limit)", () => {
  const read = async (stream: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(stream).arrayBuffer());

  it("a large file is handed on as Microsoft's own stream from /$value, never read whole first", async () => {
    const size = 5 * 1024 * 1024;
    answer = (url) => url.endsWith("/$value") ? new Response(new Uint8Array(size).fill(7), { status: 200 }) : json({ "@odata.type": FILE, id: "A", name: "big.pdf", size });
    const file = await openMessageAttachment("M1", "A", delegated);
    expect(file.name).toBe("big.pdf");
    expect(file.stream).toBeInstanceOf(ReadableStream);
    expect((await read(file.stream)).byteLength).toBe(size);
    expect(graphCalls().at(-1)?.url).toMatch(/\/\$value$/);
  });

  it("a small file still comes from contentBytes, as a stream", async () => {
    answer = (url) => url.includes("$select") ? json({ "@odata.type": FILE, id: "A", name: "a.pdf", size: 9 }) : json({ "@odata.type": FILE, id: "A", name: "a.pdf", size: 9, contentBytes: Buffer.from("%PDF-1.4 ").toString("base64") });
    const file = await openMessageAttachment("M1", "A", appConfig);
    expect(new TextDecoder().decode(await read(file.stream))).toBe("%PDF-1.4 ");
  });

  it("refuses a link or an over-cap file before reading any bytes", async () => {
    answer = () => json({ "@odata.type": FILE, id: "H", name: "huge.pdf", size: MAX_MAIL_ATTACHMENT_BYTES + 1 });
    await expect(openMessageAttachment("M1", "H", appConfig)).rejects.toMatchObject({ code: "too_large" });
    expect(graphCalls()).toHaveLength(1);
  });

  it("cappedStream errors as soon as more than the cap has arrived", async () => {
    const body = new Response(new Uint8Array(10)).body as ReadableStream<Uint8Array>;
    await expect(read(cappedStream(body, 9))).rejects.toMatchObject({ code: "too_large", status: 413 });
    const ok = new Response(new Uint8Array(10)).body as ReadableStream<Uint8Array>;
    expect((await read(cappedStream(ok, 10))).byteLength).toBe(10);
  });
});
