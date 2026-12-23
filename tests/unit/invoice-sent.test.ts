// Exercises invoice sent-date acknowledgement through the installed Supabase client.
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { recordInvoiceSent, recordInvoicesSent } from "@/lib/invoice-sent";

const sentAt = "2026-11-27T09:00:00Z";
const invoiceId = "invoice-12";

function clientWith(body: unknown, status = 200) {
  return createClient("https://invoicing.example.test", "local-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        expect(request.method).toBe("PATCH");
        expect(await request.json()).toEqual({ sent_date: sentAt });
        const query = new URL(request.url).searchParams;
        expect(query.get("id")).toBe(`eq.${invoiceId}`);
        expect(query.get("select")).toBe("id");
        expect(request.headers.get("prefer")).toContain("return=representation");
        return Response.json(body, { status });
      },
    },
  });
}

describe("record invoice sent", () => {
  it("accepts an acknowledged write for the requested invoice", async () => {
    await expect(recordInvoiceSent(clientWith([{ id: invoiceId }]), invoiceId, sentAt)).resolves.toBeUndefined();
  });

  it.each([{ rows: [] }, { rows: [{ id: "unrelated" }] }])("does not report success without the requested invoice ID (%j)", async ({ rows }) => {
    await expect(recordInvoiceSent(clientWith(rows), invoiceId, sentAt)).rejects.toThrow("check whether the email was sent");
  });

  it("preserves a database refusal", async () => {
    const refusal = { code: "42501", message: "write refused" };
    await expect(recordInvoiceSent(clientWith(refusal, 403), invoiceId, sentAt)).rejects.toMatchObject(refusal);
  });
});

describe("record several invoices sent at once", () => {
  /** Answers each update with the ids it named, less `lost`; an update naming `refused` is refused. Keeps the ids each request named. */
  function several(lost: string[] = [], refused?: string) {
    const requests: string[][] = [];
    const client = createClient("https://invoicing.example.test", "local-test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input, init) => {
          const request = new Request(input, init);
          expect(request.method).toBe("PATCH");
          expect(await request.json()).toEqual({ sent_date: sentAt });
          const ids = String(new URL(request.url).searchParams.get("id")).replace(/^in\.\(|\)$/g, "").split(",");
          requests.push(ids);
          if (refused && ids.includes(refused)) return Response.json({ code: "42501", message: "write refused" }, { status: 403 });
          return Response.json(ids.filter((id) => !lost.includes(id)).map((id) => ({ id })));
        },
      },
    });
    return { client, requests };
  }

  it("names only those invoices, and returns the ones the database confirmed", async () => {
    const { client, requests } = several(["i-2"]);
    expect(await recordInvoicesSent(client, ["i-1", "i-2", "i-3"], sentAt)).toEqual({ confirmed: ["i-1", "i-3"], error: null });
    expect(requests).toEqual([["i-1", "i-2", "i-3"]]);
  });

  it("a long list goes a hundred at a time; a refusal stops it and keeps what was already recorded", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `i-${i}`);
    const all = several();
    expect((await recordInvoicesSent(all.client, ids, sentAt)).confirmed).toEqual(ids);
    expect(all.requests.map((request) => request.length)).toEqual([100, 100, 50]);
    const stopped = several([], "i-150");
    const answer = await recordInvoicesSent(stopped.client, ids, sentAt);
    expect(answer.confirmed).toEqual(ids.slice(0, 100));
    expect(answer.error).toMatchObject({ code: "42501" });
    expect(stopped.requests).toHaveLength(2);
  });
});
