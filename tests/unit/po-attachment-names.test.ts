/**
 * Addendum b (plan "email to invoice", Track A): PO numbers in attachment FILE NAMES. The reader asks Microsoft for names only (GET,
 * $select=name,isInline, never contentBytes), leaves inline pictures out, caps what it reads, never throws, and the PO step then finds
 * "PO-4471.pdf" on an e-mail with no words. Machine mail is still never PO-matched. The wiring in inbox.ts only reads names with the
 * company's inbox flow on (store.threaded); with it off the PO step's input is unchanged (mailbox-delegated.test.ts pins that shape).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { CONCURRENCY, MAX_MESSAGES, MAX_NAMES, NAMES_BUDGET_MS, attachmentNamesFor, attachmentNamesUrl, listAttachmentNames } from "@/lib/integrations/microsoft/attachment-names";
import { type PollOutcome, namesForPoStep, poCaptureInput } from "@/lib/integrations/microsoft/inbox";
import { extractPoNumbers, poNumbersInFileName } from "@/lib/po-capture";

type Call = { url: string; init: RequestInit };
function fakeFetch(answer: (url: string) => { status?: number; body?: unknown } | "throw") {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const a = answer(url);
    if (a === "throw") throw new Error("network down");
    const status = a.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => a.body } as Response;
  };
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

const message = (id: string, hasAttachments: boolean) => ({
  id, internetMessageId: null, subject: "", from: "buyer@acme.example", fromName: null, receivedAt: "2026-12-07T09:00:00Z",
  bodyPreview: null, bodyText: "", isRead: false, parentFolderId: null, hasAttachments,
});

describe("listAttachmentNames: names only, read only", () => {
  it("asks for name and isInline only, with GET and the immutable ids the inbox was read with", async () => {
    const ms = fakeFetch(() => ({ body: { value: [{ name: "PO-4471.pdf", isInline: false }] } }));
    expect(await listAttachmentNames("AT", "AAMk/id=", ms.fetchImpl)).toEqual(["PO-4471.pdf"]);
    expect(ms.calls).toHaveLength(1);
    expect(ms.calls[0].url).toBe(attachmentNamesUrl("AAMk/id="));
    expect(ms.calls[0].url).toBe("https://graph.microsoft.com/v1.0/me/messages/AAMk%2Fid%3D/attachments?$select=name,isInline");
    expect(ms.calls[0].url).not.toMatch(/contentBytes|\$value/i);
    expect(ms.calls[0].init.method).toBe("GET");
    expect(ms.calls[0].init.body).toBeUndefined();
    expect((ms.calls[0].init.headers as Record<string, string>).Prefer).toBe('IdType="ImmutableId"');
  });

  it("leaves inline pictures and nameless items out, trims names and caps them", async () => {
    const many = Array.from({ length: MAX_NAMES + 5 }, (_, i) => ({ name: `drawing-${i}.pdf` }));
    const ms = fakeFetch(() => ({ body: { value: [{ name: "logo.png", isInline: true }, { name: 7 }, null, { name: "  PO 4471.pdf  " }, { name: "x".repeat(500) }, ...many] } }));
    const names = await listAttachmentNames("AT", "m1", ms.fetchImpl);
    expect(names).toHaveLength(MAX_NAMES);
    expect(names[0]).toBe("PO 4471.pdf");
    expect(names[1]).toHaveLength(200);
    expect(names).not.toContain("logo.png");
  });

  it.each([
    ["a refusal", () => ({ status: 403, body: { error: { message: "secret Microsoft text" } } })],
    ["a throttle", () => ({ status: 429 })],
    ["an odd answer", () => ({ body: { value: "nope" } })],
    ["a network failure", () => "throw" as const],
  ])("%s gives no names and never throws", async (_label, answer) => {
    const ms = fakeFetch(answer as never);
    await expect(listAttachmentNames("AT", "m1", ms.fetchImpl)).resolves.toEqual([]);
  });
});

describe("attachmentNamesFor: only messages with attachments, capped", () => {
  it("reads only messages Microsoft marks hasAttachments, keyed by stored id", async () => {
    const ms = fakeFetch((url) => ({ body: { value: [{ name: url.includes("/m1/") ? "PO-4471.pdf" : "photo.jpg" }] } }));
    const out = await attachmentNamesFor([
      { inboundEmailId: "ie-1", message: message("m1", true) },
      { inboundEmailId: "ie-2", message: message("m2", false) },
      { inboundEmailId: "ie-3", message: message("m3", true) },
    ], "AT", ms.fetchImpl);
    expect(ms.calls.map((c) => c.url)).toEqual([attachmentNamesUrl("m1"), attachmentNamesUrl("m3")]);
    expect([...out.entries()]).toEqual([["ie-1", ["PO-4471.pdf"]], ["ie-3", ["photo.jpg"]]]);
  });

  it(`reads at most ${MAX_MESSAGES} messages per check, and nothing without a token`, async () => {
    const stored = Array.from({ length: MAX_MESSAGES + 10 }, (_, i) => ({ inboundEmailId: `ie-${i}`, message: message(`m${i}`, true) }));
    const ms = fakeFetch(() => ({ body: { value: [{ name: "a.pdf" }] } }));
    expect((await attachmentNamesFor(stored, "AT", ms.fetchImpl)).size).toBe(MAX_MESSAGES);
    expect(ms.calls).toHaveLength(MAX_MESSAGES);
    const none = fakeFetch(() => ({ body: { value: [] } }));
    expect((await attachmentNamesFor(stored, null, none.fetchImpl)).size).toBe(0);
    expect(none.calls).toHaveLength(0);
  });
});

describe("review #777 N1: the name reads run in parallel under one budget", () => {
  it(`at most ${CONCURRENCY} at once; when the budget runs out the names already read are kept and nothing more is asked`, async () => {
    expect(NAMES_BUDGET_MS).toBe(15_000);
    const stored = Array.from({ length: 12 }, (_, i) => ({ inboundEmailId: `ie-${i}`, message: message(`m${i}`, true) }));
    const budget = new AbortController();
    let open = 0;
    let most = 0;
    const urls: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      urls.push(url);
      open += 1; most = Math.max(most, open);
      try {
        if (urls.length <= CONCURRENCY) { await new Promise((r) => setTimeout(r, 5)); return { ok: true, status: 200, json: async () => ({ value: [{ name: "PO-1.pdf" }] }) } as Response; }
        // the next reads stall until the budget ends them
        budget.abort();
        throw init.signal?.reason ?? new Error("aborted");
      } finally {
        open -= 1;
      }
    }) as unknown as typeof fetch;
    const out = await attachmentNamesFor(stored, "AT", fetchImpl, budget.signal);
    expect(most).toBeLessThanOrEqual(CONCURRENCY);
    expect(out.size).toBe(CONCURRENCY);
    expect(urls.length).toBeLessThan(stored.length);
  });
});

describe("review #777 M1: a file name needs an explicit PO cue; other documents and dates give nothing", () => {
  // the reviewer's 19 file names (pr-777.md): only an explicit PO in a name that isn't another document gives a PO
  it.each([
    ["PO-4471.pdf", ["4471"]],
    ["Purchase Order 88213.pdf", ["88213"]],
    ["Cert of Conformity PO 4471.pdf", []],
    ["Our ref 55123.pdf", []],
    ["Invoice_Ref#4471.pdf", []],
    ["Drawing_Ref#DWG-4471.pdf", []],
    ["PO_2026.12.07.pdf", []],
    ["PO_45821_2026-12-07.pdf", ["45821"]],
    ["PO_4471_07_12_2026.pdf", ["4471"]],
    ["PO 4471 07 12 2026.pdf", ["4471"]],
    ["PO_4471_2026_12_07.pdf", ["4471"]],
    ["PO_07_12_2026.pdf", []],
    ["PO 4471 07.12.2026.pdf", ["4471"]],
    ["2026-12-07 PO 88213.pdf", ["88213"]],
    ["Scan 2026-12-07 4471.pdf", []],
    ["Your order 7788 receipt.pdf", []],
    ["scan0001.pdf", []],
    ["INV-0042.pdf", []],
    ["QUO-0012.pdf", []],
    ["Drawing 12345 Rev B.pdf", []],
    ["Order Confirmation 5521.pdf", []],
    ["Delivery Note 4471.pdf", []],
    ["2026-12-07.pdf", []],
    ["IMG_20261207_1032.jpg", []],
    ["Statement Nov 2026.pdf", []],
    ["Quote request 4471.pdf", []],
    ["Ref 98765.pdf", []],
    // review #777 (Neon): file names that are not POs, and a PO that was lost
    ["PO_2026-12-07_DWG-12345.pdf", []],
    ["PO_DWG-12345.pdf", []],
    ["PO_2026-12-07_143022.pdf", []],
    ["PO_QUO-0012-V2.pdf", []],
    ["PO_INV-2026-0042.pdf", []],
    ["PO_07-Dec-2026.pdf", []],
    ["PO_Dec-07-2026.pdf", []],
    ["PO_20261207.pdf", []],
    ["PO_07122026.pdf", []],
    ["PO_Rev02.pdf", []],
    ["PO_V2.pdf", []],
    ["PO_SCAN0042.pdf", []],
    ["PO_4471_Rev02.pdf", ["4471"]],
    ["PO_4471_07-Dec-2026.pdf", ["4471"]],
    ["PO_4471_20261207.pdf", ["4471"]],
    ["DRG 12345 PO 4471.pdf", []],
    ["DLN 12345 PO 4471.pdf", []],
    ["C of C PO 4471.pdf", []],
    ["Proforma PO 4471.pdf", []],
    ["Packing list PO 4471.pdf", []],
  ])("%s", (name, expected) => {
    expect(poNumbersInFileName(name).map((p) => p.normalised)).toEqual(expected);
    expect(extractPoNumbers({ fromAddress: null, subject: "", bodyText: "", attachmentNames: [name] }).length).toBe(expected.length);
  });
  it("invisible characters in a file name (zero-width, soft hyphen, bidi marks) never split or hide a PO number", () => {
    const z = String.fromCharCode(0x200b), shy = String.fromCharCode(0xad), bidi = String.fromCharCode(0x202e);
    expect(poNumbersInFileName(`P${z}O_44${shy}71.pdf`).map((p) => p.normalised)).toEqual(["4471"]);
    expect(poNumbersInFileName(`${bidi}PO_4471.pdf`).map((p) => p.normalised)).toEqual(["4471"]);
  });
  it("other wordings: P.O. and underscores work; a lone year or a date is never a PO (the PO beside a date is kept); e-mail text keeps its own (wider) rule", () => {
    expect(poNumbersInFileName("P.O. 55123.pdf").map((p) => p.normalised)).toEqual(["55123"]);
    expect(poNumbersInFileName("ACME_PO_88213_signed.pdf").map((p) => p.normalised)).toEqual(["88213"]);
    expect(poNumbersInFileName("PO 2026.pdf")).toEqual([]);
    // a date is taken out and the PO beside it kept (peer re-review of #777); the date itself is never a PO
    expect(poNumbersInFileName("PO 4471 07-12-2026.pdf").map((p) => p.normalised)).toEqual(["4471"]);
    expect(poNumbersInFileName("PO 07-12-2026.pdf")).toEqual([]);
    expect(poNumbersInFileName("dwg PO 4471.pdf")).toEqual([]);
    // the body still reads "Ref #4471" as before: only file names changed
    expect(extractPoNumbers({ fromAddress: null, subject: "", bodyText: "Our ref: 4471", attachmentNames: ["Invoice_Ref#4471.pdf"] }).map((p) => [p.normalised, p.source])).toEqual([["4471", "body"]]);
  });
});

describe("poCaptureInput: attachment names reach PO capture", () => {
  const outcome = (): PollOutcome => ({
    read: 3, inserted: 3, duplicates: 0, more: false, error: null,
    stored: [
      { inboundEmailId: "ie-1", message: { ...message("m1", true), subject: "Order" }, kind: "customer_po" },
      { inboundEmailId: "ie-2", message: { ...message("m2", true), subject: "Undeliverable: PO-9999" }, kind: "bounce" },
      { inboundEmailId: "ie-3", message: message("m3", false) },
    ],
  });

  it("adds the names to the right message only; without names the input is unchanged", () => {
    const names = new Map([["ie-1", ["PO-4471.pdf"]], ["ie-2", ["PO-9999.pdf"]]]);
    const input = poCaptureInput(outcome(), names);
    expect(input.map((s) => s.inboundEmailId)).toEqual(["ie-1", "ie-3"]); // machine mail is never PO-matched
    expect(input[0].email.attachmentNames).toEqual(["PO-4471.pdf"]);
    expect("attachmentNames" in input[1].email).toBe(false);
    for (const s of poCaptureInput(outcome())) expect("attachmentNames" in s.email).toBe(false);
  });

  it("a PO sent only as a file name is found (an empty e-mail with PO-4471.pdf)", () => {
    const [withNames] = poCaptureInput(outcome(), new Map([["ie-1", ["PO-4471.pdf"]]]));
    const [without] = poCaptureInput(outcome());
    expect(extractPoNumbers(without.email)).toEqual([]);
    expect(extractPoNumbers(withNames.email).map((p) => [p.normalised, p.source])).toEqual([["4471", "attachment"]]);
  });
});

describe("namesForPoStep: only with the inbox flow on", () => {
  const outcome = (): PollOutcome => ({
    read: 3, inserted: 3, duplicates: 0, more: false, error: null,
    stored: [
      { inboundEmailId: "ie-1", message: message("m1", true), kind: "customer_po" },
      { inboundEmailId: "ie-2", message: message("m2", true), kind: "bounce" },
      { inboundEmailId: "ie-3", message: message("m3", false) },
    ],
  });

  it("switch off: no token asked for and nothing read from Microsoft", async () => {
    const token = vi.fn(async () => "AT");
    const ms = fakeFetch(() => ({ body: { value: [{ name: "PO-4471.pdf" }] } }));
    expect(await namesForPoStep(false, outcome(), token, ms.fetchImpl)).toBeUndefined();
    expect(token).not.toHaveBeenCalled();
    expect(ms.calls).toHaveLength(0);
  });

  it("switch on: names read only for non-machine messages with attachments", async () => {
    const ms = fakeFetch(() => ({ body: { value: [{ name: "PO-4471.pdf" }] } }));
    const names = await namesForPoStep(true, outcome(), async () => "AT", ms.fetchImpl);
    expect(ms.calls.map((c) => c.url)).toEqual([attachmentNamesUrl("m1")]);
    expect([...names!.entries()]).toEqual([["ie-1", ["PO-4471.pdf"]]]);
  });

  it("switch on, but no token or a token failure: no names, and the check is not failed", async () => {
    const ms = fakeFetch(() => ({ body: { value: [{ name: "PO-4471.pdf" }] } }));
    expect((await namesForPoStep(true, outcome(), async () => null, ms.fetchImpl))!.size).toBe(0);
    await expect(namesForPoStep(true, outcome(), async () => { throw new Error("renewal failed"); }, ms.fetchImpl)).resolves.toBeUndefined();
    expect(ms.calls).toHaveLength(0);
  });
});
