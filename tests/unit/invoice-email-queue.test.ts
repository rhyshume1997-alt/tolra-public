// @vitest-environment jsdom
/**
 * The ticked invoices' toolbar (components/invoices/selected-invoice-actions) with one customer, with several, and with hidden rows: which way
 * "Email selected" goes, what each email holds, what is recorded, and that nothing is posted before "Send N emails". Mocks only: nothing is sent.
 */
import { act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ connected: true, errors: [] as string[], recorded: [] as string[][], refuse: [] as string[], audits: [] as string[], boxes: 0, zips: [] as string[][], built: 0, rows: new Map<string, Record<string, unknown>>(), readFails: false }));
vi.mock("sonner", () => ({ toast: { error: (m: string) => seen.errors.push(m), success: vi.fn(), info: vi.fn() } }));
// The invoices as the database has them now: read as the box opens, and again before each e-mail goes.
vi.mock("@/lib/supabase", () => ({ supabase: { from: (table: string) => ({ select: () => ({ in: async (_column: string, ids: string[]) => {
  if (table !== "invoices") throw new Error(`Unexpected read of ${table}`);
  return seen.readFails ? { data: null, error: { message: "offline" } } : { data: ids.flatMap((id) => (seen.rows.has(id) ? [{ ...seen.rows.get(id) }] : [])), error: null };
} }) }) } }));
vi.mock("@/lib/audit", () => ({ auditEvent: async ({ action, entityId }: { action: string; entityId: string }) => { seen.audits.push(`${action} ${entityId}`); } }));
vi.mock("@/lib/email/provider-connected", async (original) => ({ ...(await original<object>()), emailProviderConnected: async () => seen.connected }));
vi.mock("@/lib/email/templates/store", () => ({ loadTemplateOverride: async () => ({ subject: "Our invoice {{document_number}}", body: "Hello {{customer_name}}" }) }));
vi.mock("@/lib/email/document-send", () => ({ openDocumentSend: async () => { seen.boxes += 1; } }));
vi.mock("@/lib/company", async (original) => {
  const real = await original<typeof import("@/lib/company")>();
  return { ...real, requireCompanyProfile: async () => ({ ...real.JNR_PROFILE, name: "Practice Shop" }) };
});
vi.mock("@/lib/customers", async (original) => ({
  ...(await original<object>()), resolveCustomer: async () => undefined,
  fetchCustomers: async () => [{ id: "a", name: "Alpha Ltd", email: "pay@alpha.acme.example" }, { id: "b", name: "Beta Ltd", email: "pay@beta.acme.example" }, { id: "g", name: "Gamma Ltd", email: "" }],
}));
vi.mock("@/lib/invoice-sent", () => ({
  // As the database does: a recorded invoice gets its sent date, and its updated_at moves on.
  recordInvoicesSent: async (_client: unknown, ids: string[], sentAt: string) => {
    seen.recorded.push(ids);
    const confirmed = ids.filter((id) => !seen.refuse.includes(id));
    for (const id of confirmed) Object.assign(seen.rows.get(id) ?? {}, { sent_date: sentAt, updated_at: "2026-11-05T09:30:00+00:00" });
    return { confirmed, error: null };
  },
}));
vi.mock("@/lib/download-pdf", () => ({
  pdfBlob: async (element: { props: { reference: string } }) => { const bytes = new TextEncoder().encode(`%PDF-1.4 ${element.props.reference}`); return { size: bytes.length, arrayBuffer: async () => bytes.buffer }; },
  pdfErrorMessage: (err: unknown) => String(err), downloadPdf: vi.fn(), openMailDraft: vi.fn(),
}));
vi.mock("@/lib/zip-store", async (original) => ({ ...(await original<object>()), zipStore: (files: Array<{ name: string }>) => { seen.zips.push(files.map((file) => file.name)); return new Blob(["zip"]); } }));

import { customersToEmail } from "@/components/invoices/invoice-email-queue";
import { BulkSendQueueDialog } from "@/components/invoices/on-demand-parts";
import { SelectedInvoiceActions } from "@/components/invoices/selected-invoice-actions";
import { MAX_INVOICES_PER_EMAIL } from "@/lib/email/attachment-check";
import type { InvoiceRow } from "@/lib/invoices/invoice-model";

let batch = 0;
const inv = (n: number, customer: string, rawStatus = "issued") => {
  seen.rows.set(`${batch}-${n}`, { id: `${batch}-${n}`, total: 100 * n, amount_paid: 0, credited_amount: 0, refunded_amount: 0, sent_date: null, updated_at: "2026-11-02T09:00:00+00:00" });
  return { id: `${batch}-${n}`, reference: `INV-${n}`, customer, rawStatus, status: "outstanding", amount: 100 * n, balance: 100 * n, date: "2026-11-02", dueDate: "2026-12-02", amountPaid: 0, credited: 0, refunded: 0 } as unknown as InvoiceRow;
};
type Post = { to: string[]; subject: string; text?: string; attachment: { filename: string; content_base64: string }; more_invoices?: Array<{ attachment: { filename: string } }> };
let posts: Post[] = [];
let root: Root;
const sendOne = vi.fn(async () => undefined);
const onSent = vi.fn();
const onTrouble = vi.fn();

// The page fetches the review box's code once the list is in, before anyone presses the button.
beforeAll(() => BulkSendQueueDialog.warm());
beforeEach(() => {
  batch += 1;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(seen, { connected: true, errors: [], recorded: [], refuse: [], audits: [], boxes: 0, zips: [], built: 0, readFails: false });
  seen.rows.clear();
  posts = [];
  for (const mock of [sendOne, onSent, onTrouble]) mock.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("/api/email/send");
    posts.push(JSON.parse(String(init?.body)));
    return Response.json({ status: "sent" });
  }));
  Object.assign(URL, { createObjectURL: () => "blob:zip", revokeObjectURL: () => undefined });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const settle = async () => { for (let turn = 0; turn < 20; turn++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
async function show(ticked: InvoiceRow[], visible = ticked) {
  await act(async () => root.render(createElement(SelectedInvoiceActions, {
    ticked, visible, saving: false, run: (work) => work(), sendOne, onSent, onTrouble,
    buildPdf: async (invoice) => { seen.built += 1; return createElement("i", { reference: invoice.reference } as object); },
  })));
}
async function press(label: string) {
  const found = [...document.querySelectorAll("button")].find((entry) => entry.textContent === label);
  expect(found, label).toBeTruthy();
  await act(async () => found!.click());
  await settle();
}
const cards = () => [...document.querySelectorAll('[data-testid="bulk-email"]')];
const names = (post: Post) => [post.attachment.filename, ...(post.more_invoices ?? []).map((more) => more.attachment.filename)];

describe("Email selected", () => {
  it("one customer keeps its own flow: one invoice the page's send, several one send box; never the review", async () => {
    await show([inv(1, "Alpha Ltd")]);
    await press("Email selected");
    expect(sendOne).toHaveBeenCalledTimes(1);
    // Another customer's draft goes to nobody, so this is still one customer.
    await show([inv(1, "Alpha Ltd"), inv(2, " alpha ltd "), inv(3, "Beta Ltd", "draft")]);
    await press("Email selected");
    expect(seen.boxes).toBe(1);
    expect(cards()).toHaveLength(0);
    expect(posts).toHaveLength(0);
  });

  it("several customers are reviewed first; then each gets its own invoices, and only those are recorded", async () => {
    await show([inv(1, "Alpha Ltd"), inv(2, "Beta Ltd"), inv(3, "Alpha Ltd"), inv(4, "Gamma Ltd"), inv(5, "Beta Ltd", "void")]);
    await press("Email selected");
    expect(cards()).toHaveLength(3);
    expect(document.querySelector('[data-testid="bulk-left-out"]')?.textContent).toContain("INV-5, Beta Ltd: It is void");
    expect(posts).toHaveLength(0);
    expect(seen.recorded).toEqual([]);

    await press("Send 2 emails");
    expect(posts.map((post) => [post.to, names(post)])).toEqual([[["pay@alpha.acme.example"], ["invoice-INV-1.pdf", "invoice-INV-3.pdf"]], [["pay@beta.acme.example"], ["invoice-INV-2.pdf"]]]);
    expect(atob(posts[1].attachment.content_base64)).toBe("%PDF-1.4 INV-2");
    // One invoice: the company's own template. Several: the list with the total.
    expect(posts[1].subject).toBe("Our invoice INV-2");
    expect(posts[0].subject).toBe("Invoices INV-1 and INV-3 from Practice Shop");
    expect(seen.recorded).toEqual([[`${batch}-1`, `${batch}-3`], [`${batch}-2`]]);
    expect(onSent.mock.calls.map(([references]) => references)).toEqual([["INV-1", "INV-3"], ["INV-2"]]);
    expect(seen.audits).toEqual(["SEND INV-1", "SEND INV-3", "SEND INV-2"]);
    expect(onTrouble).not.toHaveBeenCalled();
  });

  it("an invoice the database didn't confirm is named, never shown as sent, and the list is read again", async () => {
    seen.refuse = [`${batch}-3`];
    await show([inv(1, "Alpha Ltd"), inv(2, "Beta Ltd"), inv(3, "Alpha Ltd")]);
    await press("Email selected");
    await press("Send 2 emails");
    expect(onSent.mock.calls.map(([references]) => references)).toEqual([["INV-1"], ["INV-2"]]);
    expect(onTrouble).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Tolra couldn't mark them as sent: INV-3");
  });

  it("without a mail provider several customers are refused in plain words, as before", async () => {
    seen.connected = false;
    await show([inv(1, "Alpha Ltd"), inv(2, "Beta Ltd")]);
    await press("Email selected");
    expect(seen.errors).toEqual([expect.stringContaining("one email goes to one customer")]);
    expect(cards()).toHaveLength(0);
  });
});

describe("each invoice is checked again just before its email goes", () => {
  it.each([
    ["a payment", { amount_paid: 40 }, "the amount left to pay is different"],
    ["sent by someone else", { sent_date: "2026-11-05T09:00:00+00:00" }, "its sent date is different"],
    ["an edit", { updated_at: "2026-11-05T09:00:00+00:00" }, "it was edited"],
  ])("%s since the box opened: that email doesn't go and says why; the others do", async (_name, change, why) => {
    await show([inv(1, "Alpha Ltd"), inv(2, "Beta Ltd"), inv(3, "Alpha Ltd")]);
    await press("Email selected");
    Object.assign(seen.rows.get(`${batch}-3`)!, change);
    await press("Send 2 emails");
    expect(posts.map((post) => post.to)).toEqual([["pay@beta.acme.example"]]);
    expect(cards().map((card) => card.getAttribute("data-status"))).toEqual(["failed", "sent"]);
    expect(cards()[0].textContent).toContain(`INV-3 isn't as it was when you opened this box: ${why}`);
    expect(seen.recorded).toEqual([[`${batch}-2`]]);
    // Trying again asks the database again.
    await press("Retry failed (1)");
    expect(posts).toHaveLength(1);
  });

  it("an invoice that can't be read stops its email; when none can, the review doesn't open", async () => {
    await show([inv(1, "Alpha Ltd"), inv(2, "Beta Ltd")]);
    await press("Email selected");
    seen.rows.delete(`${batch}-1`);
    await press("Send 2 emails");
    expect(posts.map((post) => post.to)).toEqual([["pay@beta.acme.example"]]);
    expect(cards()[0].textContent).toContain("it couldn't be read");
    await press("Close");
    seen.readFails = true;
    await press("Email selected");
    expect(seen.errors).toEqual([expect.stringContaining("couldn't be checked")]);
    expect(posts).toHaveLength(1);
  });

  it("recording one email doesn't stop the next one, even to the same customer; nor a later review of the page's updated rows", async () => {
    const many = Array.from({ length: MAX_INVOICES_PER_EMAIL + 2 }, (_, n) => inv(n + 1, "Alpha Ltd"));
    const beta = inv(48, "Beta Ltd");
    await show([...many, beta]);
    await press("Email selected");
    expect(cards()).toHaveLength(3);
    await press("Send 3 emails");
    expect(cards().map((card) => card.getAttribute("data-status"))).toEqual(["sent", "sent", "sent"]);
    await press("Close");
    // The page shows the time the queue recorded, and its own updated_at is still the old one.
    const [, sentAt] = onSent.mock.calls[0] as unknown as [string[], string];
    await show([{ ...many[0], sentAt: String(seen.rows.get(many[0].id!)!.sent_date ?? sentAt), updatedAt: "2026-11-02T09:00:00+00:00" }, { ...beta, sentAt: String(seen.rows.get(beta.id!)!.sent_date) }]);
    await press("Email selected");
    await press("Send 2 emails");
    expect(posts).toHaveLength(5);
  });
});

describe("how many go in one review", () => {
  it("more than 50 are refused in plain words before any PDF is made; drafts and void ones don't count", async () => {
    const some = Array.from({ length: 50 }, (_, n) => inv(n + 1, n % 2 ? "Alpha Ltd" : "Beta Ltd"));
    await show([...some, inv(51, "Alpha Ltd")]);
    await press("Email selected");
    expect(seen.errors).toEqual(["You can email 50 invoices in one go and this would be 51. Untick 1, then send those in a second go."]);
    expect(seen.built).toBe(0);
    expect(cards()).toHaveLength(0);
    await show([...some, inv(51, "Alpha Ltd", "draft")]);
    await press("Email selected");
    expect(seen.built).toBe(50);
    expect(cards().length).toBeGreaterThan(1);
  });
});

describe("ticked invoices the filters hide", () => {
  it("are left out of the email and the .zip; the list's toolbar says so, once, so nothing is said here", async () => {
    const [shown, other, hidden] = [inv(1, "Alpha Ltd"), inv(2, "Alpha Ltd"), inv(3, "Beta Ltd")];
    await show([shown, other, hidden], [other, shown]);
    expect(document.body.textContent).not.toMatch(/filters/);
    await press("Email selected");
    expect(seen.boxes).toBe(1);
    await press("Download PDFs (.zip)");
    expect(seen.zips).toEqual([["invoice-INV-2.pdf", "invoice-INV-1.pdf"]]);
    expect(posts).toHaveLength(0);
  });
});

it("customers are counted by name whatever the capitals; drafts, a missing status and void invoices don't count", () => {
  expect(customersToEmail([inv(1, "Alpha Ltd"), inv(2, "ALPHA LTD "), inv(3, "Beta Ltd", "draft"), inv(4, "Gamma Ltd", ""), inv(5, "Delta Ltd", "void")])).toBe(1);
  expect(customersToEmail([inv(1, "Alpha Ltd"), inv(2, "Beta Ltd")])).toBe(2);
});
