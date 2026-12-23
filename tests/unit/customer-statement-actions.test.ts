// @vitest-environment jsdom
/**
 * BOUNDARY (module 4, Invoices): the "Download statement" and "Email statement" buttons in a browser page. Made-up data, a fake fetch, nothing leaves.
 * Proves the rule: opening the box sends nothing; one press of Send makes one request; an unclear answer is never sent again without asking.
 */
import { act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ files: [] as string[], errors: [] as string[], elements: [] as unknown[] }));
vi.mock("sonner", () => ({ toast: { error: (m: string) => saved.errors.push(m), success: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/download-pdf", () => ({
  downloadPdf: async (source: () => Promise<unknown>, filename: string) => { saved.elements.push(await source()); saved.files.push(filename); return true; },
  pdfBlob: async () => new Blob(["%PDF-1.7 fake"]), pdfErrorMessage: () => "no PDF", openMailDraft: vi.fn(),
}));
vi.mock("@/lib/company", async (original) => {
  const real = await original<typeof import("@/lib/company")>();
  return { ...real, requireCompanyProfile: async () => ({ ...real.JNR_PROFILE, name: "Practice Shop" }) };
});

import { CustomerStatementActions } from "@/components/customers/customer-statement-actions";
import { statementFigures } from "@/lib/invoices/customer-statement-figures";

const statement = (id: string) => ({
  filename: "statement-acme-example-ltd-2026-11-05.pdf", version: "a".repeat(64),
  figures: statementFigures({ customerId: id, customer: "Acme Example Ltd", address: "2 Sample Road, Sampleton", email: "accounts@acme.example", asAt: "2026-11-05", creditPence: 500, unconfirmed: 1,
    invoices: [{ id: "i1", reference: "INV-1", date: "2026-10-01", due: "2026-10-31", totalPence: 10000, paidPence: 1000, creditedPence: 0, refundedPence: 0, balancePence: 9000 }] }),
});
let root: Root, host: HTMLElement, posts: Array<Record<string, unknown>>, answer: () => Response | Promise<Response>;
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
async function press(label: string) {
  const found = button(label);
  if (!found) throw new Error(`No button "${label}"`);
  await act(async () => { found.click(); for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 5)); });
}
async function show(id: string | undefined = "c-1") { await act(async () => root.render(createElement(CustomerStatementActions, { customerId: id, customerName: "Acme Example Ltd" }))); }

// The PDF code is loaded on the first press; loaded here first so no test waits on it.
beforeAll(async () => { await import("@/components/pdf/StatementPDF"); });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(saved, { files: [], errors: [], elements: [] }); posts = [];
  answer = () => Response.json({ status: "sent", provider: "microsoft", sent_from: "office@shop.example" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return answer(); }
    return Response.json(statement(new URL(url, "https://app.test").searchParams.get("customer_id")!));
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("customer statement buttons", () => {
  it("Download statement saves this customer's statement and sends nothing", async () => {
    await show(); await press("Download statement for Acme Example Ltd");
    expect(button("Download statement")?.getAttribute("aria-label")).toBe("Download statement for Acme Example Ltd");
    expect(saved.files).toEqual(["statement-acme-example-ltd-2026-11-05.pdf"]);
    expect((saved.elements[0] as { props: { data: { billTo: string[] } } }).props.data.billTo).toEqual(["Acme Example Ltd", "2 Sample Road", "Sampleton"]);
    expect(posts).toEqual([]);
  });
  it("Email statement opens everything for review; only Send sends, once", async () => {
    await show(); await press("Email statement to Acme Example Ltd");
    const box = document.querySelector("[role=dialog]")!;
    for (const words of ["Nothing is sent until you press Send", "£90.00", "£5.00", "statement-acme-example-ltd-2026-11-05.pdf", "1 imported invoice is left out"]) expect(box.textContent).toContain(words);
    expect([...box.querySelectorAll("input")].map((input) => input.value)).toEqual(["accounts@acme.example", expect.stringContaining("Statement of account")]);
    expect(box.querySelector("textarea")!.value).toContain("Total due: £90.00");
    expect(box.textContent).not.toContain("Open in my mail app");
    expect(posts).toEqual([]);
    await press("Send");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ customer_id: "c-1", to: ["accounts@acme.example"], version: "a".repeat(64), attachment: { filename: "statement-acme-example-ltd-2026-11-05.pdf" } });
    expect(box.textContent).toContain("Sent from your mailbox");
    expect(button("Send")).toBeUndefined();
  });
  it("an unclear answer is remembered when the box is reopened, and sending again is asked about", async () => {
    answer = () => { throw new TypeError("connection lost"); };
    await show("c-2"); await press("Email statement to Acme Example Ltd"); await press("Send");
    await press("Close"); await press("Email statement to Acme Example Ltd");
    expect(document.body.textContent).toContain("may have been sent");
    const ask = vi.fn(() => false); vi.stubGlobal("confirm", ask); window.confirm = ask;
    await press("Send again...");
    expect(ask).toHaveBeenCalledOnce();
    expect(posts).toHaveLength(1);
  });
  it("after the account changed, the old figures can't go out another way either; a plain failure offers the mail app", async () => {
    answer = () => Response.json({ status: "changed", error: "This customer's account changed" }, { status: 409 });
    await show("c-3"); await press("Email statement to Acme Example Ltd"); await press("Send");
    expect(document.body.textContent).toContain("account changed");
    expect(button("Open in my mail app")).toBeUndefined();
    answer = () => Response.json({ status: "failed", error: "No way to send" }, { status: 503 });
    await press("Send");
    expect(button("Open in my mail app")).toBeDefined();
  });
  it("shows nothing for a customer that isn't saved", async () => {
    await act(async () => root.render(createElement(CustomerStatementActions, { customerId: undefined, customerName: "Not Saved" })));
    expect(host.textContent).toBe("");
  });
});
