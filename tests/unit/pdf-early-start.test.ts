/**
 * A document's PDF needs its records and the PDF library (about 470 KB). Both are asked for at the press, so on a phone the library arrives
 * while the records are read instead of after them. What the person gets is unchanged: the same file, the same messages, and nothing is
 * fetched when no PDF was asked for.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const library = { asked: 0, fail: false };
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/audit", () => ({ auditEvent: vi.fn(async () => undefined) }));

const downloads: string[] = [];
const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
/** Something the page is still waiting for. */
function pending<T>() {
  let finish!: (value: T) => void;
  let refuse!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => { finish = resolve; refuse = reject; });
  return { promise, finish, refuse };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  library.asked = 0;
  library.fail = false;
  downloads.length = 0;
  vi.doMock("@react-pdf/renderer", () => {
    library.asked += 1;
    if (library.fail) throw Object.assign(new Error("Loading chunk 4821 failed."), { name: "ChunkLoadError" });
    return { pdf: () => ({ toBlob: async () => new Blob(["%PDF"]) }) };
  });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("document", {
    createElement: () => {
      const link = { href: "", download: "", click: () => downloads.push(link.download), remove: () => undefined };
      return link;
    },
    body: { appendChild: () => undefined },
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock("@react-pdf/renderer"); });

const audit = { entityTable: "invoices", entityId: "INV-1" } as const;

describe("downloadPdf", () => {
  it("fetches the library while the document's records are still being read", async () => {
    const { downloadPdf } = await import("@/lib/download-pdf");
    expect(library.asked).toBe(0);
    const records = pending<React.ReactElement>();
    const done = downloadPdf(() => records.promise, "invoice-INV-1.pdf", audit);
    await vi.waitFor(() => expect(library.asked).toBe(1));
    expect(downloads).toEqual([]);
    records.finish(createElement("div"));
    expect(await done).toBe(true);
    expect(downloads).toEqual(["invoice-INV-1.pdf"]);
    expect(library.asked).toBe(1);
  });

  it("the records can't be read: that is what the person is told, and nothing is saved", async () => {
    library.fail = true;
    const { downloadPdf } = await import("@/lib/download-pdf");
    const { CompanyProfileMissingError } = await import("@/lib/company");
    const missing = new CompanyProfileMissingError();
    expect(await downloadPdf(async () => { throw missing; }, "invoice-INV-1.pdf", audit)).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(missing.message);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(downloads).toEqual([]);
  });

  it("the library can't be fetched: the message comes once, from the press itself, and the early fetch leaves no unhandled error", async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listen);
    try {
      library.fail = true;
      const { downloadPdf } = await import("@/lib/download-pdf");
      const records = pending<React.ReactElement>();
      const done = downloadPdf(() => records.promise, "invoice-INV-1.pdf", audit);
      await settle();
      expect(toast.error).not.toHaveBeenCalled();
      records.finish(createElement("div"));
      expect(await done).toBe(false);
      expect(toast.error).toHaveBeenCalledTimes(1);
      await settle();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listen);
    }
  });
});

describe("the e-mail box's Send", () => {
  const fields = { to: "buyer@example.test", subject: "Invoice", body: "Attached.", attach: true };
  const answer = async () => new Response(JSON.stringify({ status: "sent" }), { status: 200 });

  it("fetches the library while it checks the document is unchanged, and sends nothing if it has changed", async () => {
    const { sendFromBox } = await import("@/components/email/send-email-button");
    const check = pending<boolean>();
    const fetcher = vi.fn(answer);
    const build = vi.fn(async () => new Blob(["%PDF"]));
    const done = sendFromBox({ kind: "invoice", recordId: "1", templateKey: "invoice", to: null, vars: {}, pdf: { filename: "invoice.pdf", build }, unchanged: () => check.promise }, fields, "key", fetcher);
    await vi.waitFor(() => expect(library.asked).toBe(1));
    check.finish(false);
    expect((await done).kind).toBe("error");
    expect(build).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("no PDF attached: the library is not fetched", async () => {
    const { sendFromBox } = await import("@/components/email/send-email-button");
    const build = vi.fn(async () => new Blob(["%PDF"]));
    const result = await sendFromBox({ kind: "invoice", recordId: "1", templateKey: "invoice", to: null, vars: {}, pdf: { filename: "invoice.pdf", build } }, { ...fields, attach: false }, "key", vi.fn(answer));
    expect(result.kind).toBe("sent");
    await settle();
    expect(library.asked).toBe(0);
  });
});
