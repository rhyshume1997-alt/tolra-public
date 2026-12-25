/**
 * PR 12 (Track B): the sales order "Send acknowledgement" after acceptance. Pins: (1) POST /api/email/send accepts a sales order
 * acknowledgement only for this company's order, to the customer on file (by the order's customer id) / the team / the allowlist, with
 * the order's own PDF (named with its PO or SO number), recorded against the sales order; (2) nothing is sent without a click: the
 * page's button only opens the send box, and the box's Send is the only caller of the route; (3) the button shows only on a saved order
 * when a provider is connected (never in the demo); (4) the text states no price.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToBuffer } from "@react-pdf/renderer";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => { throw new Error("service role used"); } }));

const ORG = "o-1";
const SO = "66666666-6666-4666-8666-666666666666", CUST = "77777777-7777-4777-8777-777777777777";
const db = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>> }));
function builder(table: string) {
  let rows = [...(db.tables[table] ?? [])];
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
    limit: (n: number) => { rows = rows.slice(0, n); return q; },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return q;
}
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: vi.fn(async () => ({ supabase: { from: (t: string) => builder(t) }, user: { id: "u-1" }, profile: { id: "u-1", organization_id: ORG, role: "office" }, session: { support: false } })),
}));
const mailer = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/email/send-company-email", async (original) => {
  const real = await original<typeof import("@/lib/email/send-company-email")>();
  return { ...real, sendCompanyEmail: vi.fn(async (input: Record<string, unknown>) => { mailer.calls.push(input); return { ok: true, mode: "sent", provider: "resend", historyId: "h-1" }; }) };
});

import { POST } from "@/app/api/email/send/route";
import { relatedType } from "@/lib/email/send-company-email";
import { SALES_ORDER_NEEDS_NUMBER, salesOrderAckEmail, salesOrderAckRequest, salesOrderPdfNumbers } from "@/lib/email/sales-order-ack-email";
import { SalesOrderPDF, type SalesOrderPdfData } from "@/components/pdf/SalesOrderPDF";
import { JNR_PROFILE } from "@/lib/company";
import { pdfText } from "../support/pdf-text";
import { toSalesOrder } from "@/lib/sales-orders/sales-order-row";
import { sendFromBox } from "@/components/email/send-email-button";

const pdf = (name: string) => ({ filename: name, content_base64: Buffer.from("%PDF-1.7 order").toString("base64") });
const post = (body: Record<string, unknown>) => POST(new Request("http://localhost/api/email/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const valid = { kind: "sales_order", record_id: SO, to: ["buyer@customer.test"], subject: "Order acknowledgement PO-991", text: "Hello", idempotency_key: "fixture-key-0012", attachment: pdf("sales-order-SO-0042.pdf") };

describe("POST /api/email/send for a sales order acknowledgement", () => {
  beforeEach(() => {
    mailer.calls = [];
    db.tables = {
      sales_orders: [{ id: SO, organization_id: ORG, customer: "Customer Ltd", customer_id: CUST, so_number: "SO-0042", customer_po: "PO-991" }],
      customers: [{ id: CUST, organization_id: ORG, name: "Customer Ltd", email: "buyer@customer.test" }],
      user_profiles: [{ organization_id: ORG, email: "me@ourco.test", workshop_email: null }],
    };
  });
  it("this company's order, to the customer linked by id, with its PDF: sent once, recorded against the sales order", async () => {
    expect((await post(valid)).status).toBe(200);
    expect(mailer.calls).toHaveLength(1);
    expect(mailer.calls[0]).toMatchObject({ kind: "sales_order", recordType: "sales_order", recordId: SO, to: ["buyer@customer.test"], requireLedger: true });
    expect(relatedType("sales_order", "sales_order")).toBe("sales_order");
  });
  it("made out to another customer than the one it is linked to: refused, nothing sent", async () => {
    db.tables.sales_orders[0].customer = "Order Name Ltd";
    expect((await post(valid)).status).toBe(409);
    expect(mailer.calls).toEqual([]);
  });
  it("the PDF's file name carries our SO number only: not the customer's PO, not another document's number", async () => {
    expect((await post({ ...valid, attachment: pdf("sales-order-SO-0042.pdf") })).status).toBe(200);
    expect((await post({ ...valid, attachment: pdf("sales-order-PO-991.pdf") })).status).toBe(400);
    expect((await post({ ...valid, attachment: pdf("quote-QUO-0001.pdf") })).status).toBe(400);
    expect(mailer.calls).toHaveLength(1);
  });
  it("another address or another company's order: refused, nothing sent", async () => {
    expect((await post({ ...valid, to: ["someone@elsewhere.test"] })).status).toBe(403);
    db.tables.sales_orders[0] = { ...db.tables.sales_orders[0], organization_id: "o-2" };
    expect((await post(valid)).status).toBe(404);
    expect(mailer.calls).toEqual([]);
  });
});

describe("the acknowledgement request: nothing is sent until the box's Send click", () => {
  // `ref` is our SO number; the customer's PO is named as theirs (review fix: the order's shown ref is customer_po || so_number).
  const input = { ref: "SO-0042", customer: "Customer Ltd", customerPo: "45821", delivery: "12 Jan 2027", companyName: "Our Co" };
  it("names our sales order, the customer's PO as theirs and the delivery date, and states no price", () => {
    const email = salesOrderAckEmail(input);
    expect(email.subject).toBe("Order acknowledgement SO-0042 from Our Co");
    expect(email.body).toContain("Thank you for your order (your order 45821). We confirm it as our sales order SO-0042, for delivery by 12 Jan 2027.");
    expect(email.body).not.toMatch(/£|\d+\.\d{2}/);
    expect(salesOrderAckEmail({ ...input, customerPo: "", delivery: "" }).body).toContain("Thank you for your order. We confirm it as our sales order SO-0042.");
  });
  it("building the request builds no PDF and sends nothing; the box's Send posts the order with its PDF", async () => {
    const build = vi.fn(async () => new Blob(["%PDF-1.7 order"], { type: "application/pdf" }));
    const request = salesOrderAckRequest({ ...input, orderId: SO, to: "buyer@customer.test", buildPdf: build });
    expect(build).not.toHaveBeenCalled();
    expect(request).toMatchObject({ kind: "sales_order", recordId: SO, mailAppOnlyAfterError: true, pdf: { filename: "sales-order-SO-0042.pdf" } });
    const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ status: "sent" }), { status: 200 }));
    expect(await sendFromBox(request, { to: "buyer@customer.test", subject: request.initial!.subject, body: request.initial!.body, attach: true }, "key-00000012", fetcher as unknown as typeof fetch)).toEqual({ kind: "sent" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ kind: "sales_order", record_id: SO, attachment: { filename: "sales-order-SO-0042.pdf" } });
  });
});

describe("the sales orders page", () => {
  const page = readFileSync("app/(dashboard)/sales-orders/page.tsx", "utf8");
  const orderJobs = readFileSync("lib/sales-orders/order-jobs.ts", "utf8");
  it("an order without our SO number is refused, never acknowledged with the customer's PO as ours", () => {
    expect(SALES_ORDER_NEEDS_NUMBER).toBe("Give this order a number first.");
    const send = page.slice(page.indexOf("async function sendAcknowledgement("));
    expect(send.indexOf("if (!order.soNumber) return void toast.error(SALES_ORDER_NEEDS_NUMBER);")).toBeGreaterThan(-1);
    expect(send.indexOf("if (!order.soNumber)")).toBeLessThan(send.indexOf("salesOrderAckRequest("));
    expect(page).toContain("orderId: order.id, ref: order.soNumber, customer:");
    expect(page).not.toContain("ref: order.soNumber || order.ref");
  });
  it("never calls the send route itself; the button only opens the box", () => {
    expect(page).not.toContain("/api/email/send");
    expect(page).toContain("setEmailRequest(salesOrderAckRequest({");
    expect(page).toContain("<SendEmailDialog request={emailRequest} onClose={() => setEmailRequest(null)} />");
  });
  it("Send acknowledgement shows only on a saved order, with a provider connected, never in the demo", () => {
    expect(page).toContain("const connected = useEmailProviderConnected() === true;");
    expect(page).toContain('{selected.id && connected && !DEMO_MODE && !isClosedOrder(selected) ? <Button variant="outline" onClick={() => void sendAcknowledgement(selected)}>Send acknowledgement</Button> : null}');
    expect(page.match(/>Send acknowledgement</g)).toHaveLength(1);
  });
  it("the e-mail and its PDF's file name use our SO number, never the customer's PO shown as the order's ref", () => {
    expect(page).toContain("ordersWithJobs(rows, jobs)");
    expect(orderJobs).toContain("toSalesOrder(row, ");
    expect(toSalesOrder({ id: "o1", so_number: "SO-0007", customer_po: "PO-77" })).toMatchObject({ soNumber: "SO-0007", ref: "PO-77" });
    expect(toSalesOrder({ id: "o1", customer_po: "PO-77" }).soNumber).toBeUndefined();
    expect(page).toContain("orderId: order.id, ref: order.soNumber, customer: order.customer, customerPo: order.customerPo,");
  });
  it("the To is the linked customer's address when the order has one (by id), else the only customer with that name", () => {
    expect(page).toContain('? await supabase.from("customers").select("email").eq("id", order.customerId).limit(1)');
    expect(page).toContain(': await supabase.from("customers").select("email").eq("name", order.customer).limit(2);');
    expect(page).toContain("const { data: matches } = order.customerId");
  });
  it("Download PDF and the e-mail attach the same PDF element", () => {
    expect(page).toContain("downloadPdf(() => salesOrderPdfElement(order),");
    expect(page).toContain("buildPdf: async () => pdfBlob(await salesOrderPdfElement(order))");
  });
});

describe("the sales order PDF: our SO number as the document number, the customer's PO only as theirs", () => {
  const company = { ...JNR_PROFILE, name: "Example Engineering Ltd", documentName: "Example Engineering Ltd", logoSrc: undefined };
  const render = (numbers: Pick<SalesOrderPdfData, "number" | "customerPo">) => renderToBuffer(createElement(SalesOrderPDF, { data: {
    ...numbers, date: "01/12/2026", billTo: ["Customer Ltd"], lineItems: [{ description: "Bush", quantity: 1, unitPrice: 100, vatPct: 20 }], company,
  } }) as Parameters<typeof renderToBuffer>[0]).then(pdfText);
  // The page's `ref` is customer_po || so_number, so with a PO it is theirs, not ours.
  const withPo = { id: SO, ref: "45821", soNumber: "SO-0042", customerPo: "45821" };
  const noPo = { id: SO, ref: "SO-0042", soNumber: "SO-0042", customerPo: "" };

  it("with a PO: headed with our SO number, and the PO printed as 'Your Order No.'", async () => {
    expect(salesOrderPdfNumbers(withPo)).toEqual({ number: "SO-0042", customerPo: "45821" });
    const text = await render(salesOrderPdfNumbers(withPo));
    expect(text).toContain("Sales Order No.\nSO-0042");
    expect(text).toContain("Your Order No.\n45821");
    expect(text).not.toContain("Sales Order No.\n45821");
  });
  it("without a PO: headed with our SO number, and no 'Your Order No.' at all (never our number shown as theirs)", async () => {
    expect(salesOrderPdfNumbers(noPo)).toEqual({ number: "SO-0042" });
    const text = await render(salesOrderPdfNumbers(noPo));
    expect(text).toContain("Sales Order No.\nSO-0042");
    expect(text).not.toMatch(/Your Order No/);
  });
  it("an order without our SO number never uses the customer's PO as ours", () => {
    expect(salesOrderPdfNumbers({ id: SO, ref: "45821", customerPo: "45821" })).toEqual({ number: "SO-66666666", customerPo: "45821" });
    expect(salesOrderPdfNumbers({ ref: "SO-7", customerPo: " " })).toEqual({ number: "SO-7" });
  });
  it("the page's one PDF element (Download PDF and the e-mail) takes both numbers from salesOrderPdfNumbers, never order.ref", () => {
    const page = readFileSync("app/(dashboard)/sales-orders/page.tsx", "utf8");
    const element = page.slice(page.indexOf("async function salesOrderPdfElement("), page.indexOf("async function downloadSalesOrderPdf("));
    expect(element).toContain("...salesOrderPdfNumbers(order),");
    expect(element).not.toContain("number: order.ref");
  });
});
