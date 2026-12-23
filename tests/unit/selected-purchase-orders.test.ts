// @vitest-environment jsdom
/**
 * The ticked purchase orders' toolbar (components/purchase-orders/selected-purchase-order-actions): which way "Email selected" goes, what each e-mail
 * holds, what is recorded, and that nothing is posted before a person presses Send. Mocks only: nothing is sent.
 */
import { act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  connected: true, errors: [] as string[], info: [] as string[], audits: [] as string[], updates: [] as Array<{ ids: string[]; values: Record<string, unknown> }>, refuse: [] as string[], zips: [] as string[][],
  rows: new Map<string, Record<string, unknown>>(), reads: 0, built: 0,
}));
vi.mock("sonner", () => ({ toast: { error: (m: string) => seen.errors.push(m), success: vi.fn(), info: (m: string) => seen.info.push(m) } }));
vi.mock("@/lib/supabase", () => ({ supabase: { from: (table: string) => {
  if (table !== "purchase_orders") throw new Error(`Unexpected read of ${table}`);
  return {
    select: () => ({
      in: async (_column: string, ids: string[]) => { seen.reads += 1; return { data: ids.flatMap((id) => (seen.rows.has(id) ? [{ ...seen.rows.get(id) }] : [])), error: null }; },
      eq: (_column: string, id: string) => ({ maybeSingle: async () => ({ data: seen.rows.get(id) ?? null, error: null }) }),
    }),
    // As the database does: a recorded order gets its time, its updated_at moves on, and one with an excluded status isn't touched.
    update: (values: Record<string, unknown>) => ({ in: (_column: string, ids: string[]) => ({ not: (_status: string, _in: string, list: string) => ({ select: async () => {
      seen.updates.push({ ids, values });
      const done = ids.filter((id) => !seen.refuse.includes(id) && !list.includes(String(seen.rows.get(id)!.status)));
      for (const id of done) Object.assign(seen.rows.get(id)!, values, { updated_at: "2026-12-05T09:30:00+00:00" });
      return { data: done.map((id) => ({ id })), error: null };
    } }) }) }),
  };
} } }));
vi.mock("@/lib/audit", () => ({ auditEvent: async ({ action, entityTable, entityId }: Record<string, string>) => { seen.audits.push(`${action} ${entityTable} ${entityId}`); } }));
vi.mock("@/lib/email/provider-connected", async (original) => ({ ...(await original<object>()), emailProviderConnected: async () => seen.connected }));
vi.mock("@/lib/email/templates/store", () => ({ loadTemplateOverride: async () => ({ subject: "Our order {{document_number}}", body: "Hello {{customer_name}}" }) }));
vi.mock("@/lib/company", async (original) => {
  const real = await original<typeof import("@/lib/company")>();
  return { ...real, requireCompanyProfile: async () => ({ ...real.JNR_PROFILE, name: "Practice Shop" }) };
});
vi.mock("@/lib/supabase-business", async (original) => ({
  ...(await original<object>()),
  fetchSuppliersFromSupabase: async () => [{ id: "a", name: "Alpha Steel Ltd", email: "orders@alpha.acme.example" }, { id: "b", name: "Beta Metals Ltd", email: "orders@beta.acme.example" }, { id: "g", name: "Gamma Tools Ltd", email: "" }],
}));
vi.mock("@/lib/download-pdf", () => ({
  pdfBlob: async (element: { props: { text: string } }) => { const bytes = new TextEncoder().encode(`%PDF-1.4 ${element.props.text}`); return { size: bytes.length, arrayBuffer: async () => bytes.buffer }; },
  pdfErrorMessage: (err: unknown) => String(err), downloadPdf: vi.fn(),
}));
vi.mock("@/lib/zip-store", async (original) => ({ ...(await original<object>()), zipStore: (files: Array<{ name: string }>) => { seen.zips.push(files.map((file) => file.name)); return new Blob(["zip"]); } }));

import { SelectedPurchaseOrderActions } from "@/components/purchase-orders/selected-purchase-order-actions";
import { type PurchaseOrderRow, toPurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";
import { purchaseOrderLeftOut, purchaseOrdersEmailText, recordsAsSent } from "@/lib/purchase-orders/purchase-orders-email";

let batch = 0;
const idOf = (n: number) => `${batch}-${n}`;
/** An order the database holds, as the list shows it. */
function order(n: number, supplier: string, fields: Record<string, unknown> = {}): PurchaseOrderRow {
  const row = { id: idOf(n), po_ref: `PO-${n}`, supplier, order_date: `2026-12-0${(n % 9) + 1}`, expected_delivery: "2026-12-20", total_value: 100 * n, vat_enabled: true, status: "issued", items: [], notes: "", sent_at: null, updated_at: "2026-12-02T09:00:00+00:00", ...fields };
  seen.rows.set(row.id, row);
  return toPurchaseOrderRow(row);
}
type Post = { kind: string; to: string[]; subject: string; text: string; attachment: { filename: string; content_base64: string }; more_purchase_orders?: Array<{ attachment: { filename: string } }> };
let posts: Post[] = [];
let root: Root;
const sendOne = vi.fn(async () => undefined);
const onSent = vi.fn();
const onTrouble = vi.fn();

beforeEach(() => {
  batch += 1;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(seen, { connected: true, errors: [], info: [], audits: [], updates: [], refuse: [], zips: [], reads: 0, built: 0 });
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
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const settle = async () => { for (let turn = 0; turn < 20; turn++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
async function show(ticked: PurchaseOrderRow[]) {
  await act(async () => root.render(createElement(SelectedPurchaseOrderActions, {
    ticked, disabled: false, run: (work) => work(), sendOne, onSent, onTrouble,
    buildPdf: async (po) => { seen.built += 1; return createElement("i", { text: `${po.ref} ${po.supplier} ${po.value}` } as object); },
  })));
}
const button = (label: string) => [...document.querySelectorAll("button")].find((entry) => entry.textContent === label);
async function press(label: string) {
  expect(button(label), label).toBeTruthy();
  await act(async () => button(label)!.click());
  await settle();
}
const cards = () => [...document.querySelectorAll('[data-testid="bulk-email"]')];
const names = (post: Post) => [post.attachment.filename, ...(post.more_purchase_orders ?? []).map((more) => more.attachment.filename)];

describe("one supplier", () => {
  it("one ticked order goes the way Email to supplier goes, a draft included: that says why it can't", async () => {
    const draft = order(1, "Alpha Steel Ltd", { status: "draft" });
    await show([draft]);
    await press("Email selected");
    expect(sendOne.mock.calls).toEqual([[draft]]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("several go in one email, shown first with every PDF; only Send posts it, and only then are they marked as sent", async () => {
    await show([order(1, "Alpha Steel Ltd"), order(2, "Alpha Steel Ltd"), order(3, "Alpha Steel Ltd", { status: "draft" })]);
    await press("Email selected");
    const box = document.querySelector("[role=dialog]")!;
    expect([...box.querySelectorAll('[data-testid="attached-pdfs"] li')].map((entry) => entry.textContent)).toEqual(["purchase-order-PO-1.pdf", "purchase-order-PO-2.pdf"]);
    expect(seen.info).toEqual(["Left out. PO-3: It is still a draft. Issue it first."]);
    expect(posts).toEqual([]);
    expect(seen.updates).toEqual([]);

    await press("Send");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ kind: "purchase_order", to: ["orders@alpha.acme.example"], subject: "Purchase orders PO-1 and PO-2 from Practice Shop" });
    expect(names(posts[0])).toEqual(["purchase-order-PO-1.pdf", "purchase-order-PO-2.pdf"]);
    expect(seen.updates.map((update) => update.ids)).toEqual([[idOf(1), idOf(2)]]);
    expect(onSent.mock.calls.map(([ids, marked]) => [ids, marked])).toEqual([[[idOf(1), idOf(2)], [idOf(1), idOf(2)]]]);
    expect(seen.audits).toEqual([`SEND purchase_orders ${idOf(1)}`, `SEND purchase_orders ${idOf(2)}`]);
  });

  it("with one order left once drafts are taken out, that one goes on its own", async () => {
    await show([order(1, "Alpha Steel Ltd"), order(2, "Beta Metals Ltd", { status: "cancelled" })]);
    await press("Email selected");
    expect((sendOne.mock.calls as unknown as PurchaseOrderRow[][]).map(([po]) => po.ref)).toEqual(["PO-1"]);
    expect(seen.info).toEqual(["Left out. PO-2: It was cancelled, and a cancelled order is never sent."]);
  });

  it("only drafts and cancelled ones: refused with each reason, and nothing opens", async () => {
    await show([order(1, "Alpha Steel Ltd", { status: "draft" }), order(2, "Beta Metals Ltd", { status: "cancelled" })]);
    await press("Email selected");
    expect(seen.errors).toEqual(["None of the ticked purchase orders can be emailed. PO-1: It is still a draft. Issue it first. PO-2: It was cancelled, and a cancelled order is never sent."]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
});

describe("several suppliers", () => {
  it("are reviewed first; an order never goes to another supplier, and no address can be saved from the box", async () => {
    await show([order(1, "Alpha Steel Ltd"), order(2, "Beta Metals Ltd"), order(3, "Alpha Steel Ltd"), order(4, "Gamma Tools Ltd")]);
    await press("Email selected");
    expect(cards()).toHaveLength(3);
    expect(cards()[0].textContent).toContain("Total £480.00");
    expect(cards()[2].textContent).toContain("No email address on file for Gamma Tools Ltd.");
    expect(document.body.textContent).not.toContain("and include");
    expect(posts).toEqual([]);
    await press("Send 2 emails");
    expect(posts.map((post) => [post.to, names(post)])).toEqual([
      [["orders@alpha.acme.example"], ["purchase-order-PO-1.pdf", "purchase-order-PO-3.pdf"]], [["orders@beta.acme.example"], ["purchase-order-PO-2.pdf"]],
    ]);
    expect(atob(posts[1].attachment.content_base64)).toBe("%PDF-1.4 PO-2 Beta Metals Ltd 200");
    expect(posts[1].subject).toBe("Our order PO-2");
  });

  it("one already marked as sent keeps its date and a received one is never marked, and neither is called a failure", async () => {
    const before = "2026-12-03T09:00:00+00:00";
    await show([order(1, "Alpha Steel Ltd", { sent_at: before }), order(2, "Alpha Steel Ltd", { status: "received" }), order(3, "Beta Metals Ltd")]);
    await press("Email selected");
    expect(cards()[0].textContent).toContain("Already sent: PO-1 (03/12/2026).");
    await press("Send 2 emails");
    expect(posts).toHaveLength(2);
    expect(seen.updates.map((update) => update.ids)).toEqual([[idOf(3)]]);
    expect(seen.rows.get(idOf(1))!.sent_at).toBe(before);
    expect(onSent.mock.calls.map(([ids, marked]) => [ids, marked])).toEqual([[[idOf(1), idOf(2)], []], [[idOf(3)], [idOf(3)]]]);
    expect(document.body.textContent).not.toContain("couldn't mark them as sent");
    expect(onTrouble).not.toHaveBeenCalled();
  });

  it("one the database didn't confirm is named, and the list is read again", async () => {
    await show([order(1, "Alpha Steel Ltd"), order(2, "Beta Metals Ltd")]);
    seen.refuse = [idOf(2)];
    await press("Email selected");
    await press("Send 2 emails");
    expect(document.body.textContent).toContain("couldn't mark them as sent: PO-2");
    expect(onSent.mock.calls.map(([ids]) => ids)).toEqual([[idOf(1)]]);
    expect(onTrouble).toHaveBeenCalledTimes(1);
  });

  it("an order cancelled since the list was read is left out; one changed after the box opened doesn't go", async () => {
    const ticked = [order(1, "Alpha Steel Ltd"), order(2, "Beta Metals Ltd"), order(3, "Beta Metals Ltd")];
    seen.rows.get(idOf(3))!.status = "cancelled";
    await show(ticked);
    await press("Email selected");
    expect(document.querySelector('[data-testid="bulk-left-out"]')!.textContent).toContain("PO-3");
    seen.rows.get(idOf(1))!.updated_at = "2026-12-05T09:00:00+00:00";
    await press("Send 2 emails");
    expect(posts.map((post) => post.to[0])).toEqual(["orders@beta.acme.example"]);
    expect(cards()[0].textContent).toContain("PO-1 was changed after you opened this box");
  });
});

describe("limits, the .zip and the wording", () => {
  it("more than 50 are refused before any PDF is made; drafts don't count", async () => {
    const some = Array.from({ length: 50 }, (_, n) => order(n + 1, n % 2 ? "Alpha Steel Ltd" : "Beta Metals Ltd"));
    await show([...some, order(51, "Alpha Steel Ltd")]);
    await press("Email selected");
    expect(seen.errors).toEqual(["You can email 50 purchase orders in one go and this would be 51. Untick 1, then send those in a second go."]);
    expect([seen.reads, seen.built]).toEqual([0, 0]);
    await show([...some, order(51, "Alpha Steel Ltd", { status: "draft" })]);
    await press("Email selected");
    expect(cards().length).toBeGreaterThan(1);
  });

  it("the ticked orders in one .zip, for any suppliers; nothing is sent or marked; with nothing ticked every button is off", async () => {
    await show([order(1, "Alpha Steel Ltd"), order(2, "Beta Metals Ltd", { status: "draft" })]);
    await press("Download PDFs (.zip)");
    expect(seen.zips).toEqual([["purchase-order-PO-1.pdf", "purchase-order-PO-2.pdf"]]);
    expect(posts).toEqual([]);
    expect(seen.updates).toEqual([]);
    await show([]);
    for (const label of ["Email selected", "Download PDFs (.zip)", "Print selected PDFs"]) expect(button(label)!.disabled, label).toBe(true);
  });

  it("the message names every order and never what it was bought for, nor a price", () => {
    const link = { kind: "quote" as const, id: "q1", ref: "QUO-77", customer: "Secret Customer Ltd" };
    const { subject, body } = purchaseOrdersEmailText([{ ...order(1, "Alpha Steel Ltd"), link, linkedNet: 55 }, order(2, "Alpha Steel Ltd", { expected_delivery: null })], "Practice Shop");
    expect(subject).toBe("Purchase orders PO-1 and PO-2 from Practice Shop");
    expect(body).toContain("PO-1, dated 02/12/2026, expected by 20/12/2026\nPO-2, dated 03/12/2026\n");
    expect(body).not.toMatch(/QUO-77|Secret|\u00a3|55/);
  });

  it("which can go, and which are marked as sent", () => {
    expect(["draft", " Draft ", "cancelled"].map((status) => Boolean(purchaseOrderLeftOut(status)))).toEqual([true, true, true]);
    expect(["issued", "sent", "confirmed", "awaiting", "partial_received", "received"].map(purchaseOrderLeftOut)).toEqual([null, null, null, null, null, null]);
    expect([{ status: "issued" }, { status: "partial_received" }, { status: "received" }, { status: "issued", sentAt: "2026-12-01" }].map(recordsAsSent)).toEqual([true, true, false, false]);
  });
});
