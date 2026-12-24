// @vitest-environment jsdom
/**
 * The ticked delivery notes' toolbar (components/delivery-notes/selected-delivery-note-actions): which way "Email selected" goes, what each e-mail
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
  if (table !== "delivery_notes") throw new Error(`Unexpected read of ${table}`);
  return {
    select: () => ({
      in: async (_column: string, ids: string[]) => { seen.reads += 1; return { data: ids.flatMap((id) => (seen.rows.has(id) ? [{ ...seen.rows.get(id) }] : [])), error: null }; },
      eq: (_column: string, id: string) => ({ maybeSingle: async () => ({ data: seen.rows.get(id) ?? null, error: null }) }),
    }),
    // As the database does: a recorded note gets its time, and its updated_at moves on.
    update: (values: Record<string, unknown>) => ({ in: (_column: string, ids: string[]) => ({ select: async () => {
      seen.updates.push({ ids, values });
      const done = ids.filter((id) => !seen.refuse.includes(id));
      for (const id of done) Object.assign(seen.rows.get(id)!, values, { updated_at: "2026-12-05T09:30:00+00:00" });
      return { data: done.map((id) => ({ id })), error: null };
    } }) }),
  };
} } }));
vi.mock("@/lib/audit", () => ({ auditEvent: async ({ action, entityTable, entityId }: Record<string, string>) => { seen.audits.push(`${action} ${entityTable} ${entityId}`); } }));
vi.mock("@/lib/email/provider-connected", async (original) => ({ ...(await original<object>()), emailProviderConnected: async () => seen.connected }));
vi.mock("@/lib/email/templates/store", () => ({ loadTemplateOverride: async () => ({ subject: "Our note {{document_number}}", body: "Hello {{customer_name}}" }) }));
vi.mock("@/lib/company", async (original) => {
  const real = await original<typeof import("@/lib/company")>();
  return { ...real, requireCompanyProfile: async () => ({ ...real.JNR_PROFILE, name: "Practice Shop" }) };
});
vi.mock("@/lib/customers", async (original) => ({
  ...(await original<object>()),
  fetchCustomers: async () => [{ id: "a", name: "Alpha Ltd", email: "goods@alpha.acme.example" }, { id: "b", name: "Beta Ltd", email: "goods@beta.acme.example" }, { id: "g", name: "Gamma Ltd", email: "" }],
}));
vi.mock("@/lib/download-pdf", () => ({
  pdfBlob: async (element: { props: { text: string } }) => { const bytes = new TextEncoder().encode(`%PDF-1.4 ${element.props.text}`); return { size: bytes.length, arrayBuffer: async () => bytes.buffer }; },
  pdfErrorMessage: (err: unknown) => String(err), downloadPdf: vi.fn(),
}));
vi.mock("@/lib/zip-store", async (original) => ({ ...(await original<object>()), zipStore: (files: Array<{ name: string }>) => { seen.zips.push(files.map((file) => file.name)); return new Blob(["zip"]); } }));

import { NO_PACKS_TEXT, SelectedDeliveryNoteActions } from "@/components/delivery-notes/selected-delivery-note-actions";
import { type DeliveryNoteRow, toDeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import { ValidationError } from "@/lib/validation/schemas";

let batch = 0;
const idOf = (n: number) => `${batch}-${n}`;
/** A note the database holds, as the list shows it. */
function note(n: number, customer: string, fields: Record<string, unknown> = {}): DeliveryNoteRow {
  const row = { id: idOf(n), dn_number: `DLN-${n}`, customer, customer_id: null, job_ref: `J-${n}`, delivery_date: `2026-12-0${(n % 9) + 1}`, status: "despatched", updated_at: "2026-12-02T09:00:00+00:00", ...fields };
  seen.rows.set(row.id, row);
  return toDeliveryNoteRow(row);
}
type Post = { kind: string; record_id: string; to: string[]; subject: string; text: string; attachment: { filename: string; content_base64: string }; more_delivery_notes?: Array<{ record_id: string; attachment: { filename: string } }> };
let posts: Post[] = [];
let items: Record<string, Array<{ description: string; quantity: number }>> = {};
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
  items = {};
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
const itemsOf = (row: DeliveryNoteRow) => items[row.id] ?? [{ description: "Bracket", quantity: 2 }];
async function show(ticked: DeliveryNoteRow[], canEmail = true) {
  await act(async () => root.render(createElement(SelectedDeliveryNoteActions, {
    ticked, canEmail, disabled: false, run: (work) => work(), sendOne, onSent, onTrouble, fetchItems: async (row) => itemsOf(row),
    buildPdf: async (row) => {
      seen.built += 1;
      const lines = row.items ?? itemsOf(row);
      if (!lines.length) throw new ValidationError("This delivery note has no items, so there is nothing to print.");
      return createElement("i", { text: `${row.ref} ${row.customer} ${lines.map((line) => line.quantity).join()}` } as object);
    },
  })));
}
const button = (label: string) => [...document.querySelectorAll("button")].find((entry) => entry.textContent === label);
async function press(label: string) {
  expect(button(label), label).toBeTruthy();
  await act(async () => button(label)!.click());
  await settle();
}
const cards = () => [...document.querySelectorAll('[data-testid="bulk-email"]')];
const names = (post: Post) => [post.attachment.filename, ...(post.more_delivery_notes ?? []).map((more) => more.attachment.filename)];

describe("one customer", () => {
  it("one ticked note goes the way Email Customer goes, and nothing else opens", async () => {
    const one = note(1, "Alpha Ltd");
    await show([one]);
    await press("Email selected");
    expect(sendOne.mock.calls).toEqual([[one]]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(seen.reads).toBe(0);
  });

  it("several go in one email, shown first with every PDF; only Send posts it, and only then are they recorded", async () => {
    await show([note(2, "Alpha Ltd", { status: "signed", signed_by_name: "Pat Example", signed_at: "2026-12-04T12:00:00Z" }), note(1, "alpha ltd ")]);
    await press("Email selected");
    const box = document.querySelector("[role=dialog]")!;
    expect(box.textContent).toContain("Send by e-mail");
    expect([...box.querySelectorAll('[data-testid="attached-pdfs"] li')].map((entry) => entry.textContent)).toEqual(["delivery-note-DLN-1.pdf", "delivery-note-DLN-2.pdf"]);
    expect(box.textContent).toContain(NO_PACKS_TEXT);
    expect(box.querySelector<HTMLInputElement>("input")!.value).toBe("goods@alpha.acme.example");
    expect(posts).toEqual([]);
    expect(seen.updates).toEqual([]);

    await press("Send");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ kind: "delivery_note", to: ["goods@alpha.acme.example"], subject: "Delivery Notes DLN-1 and DLN-2 from Practice Shop" });
    expect(names(posts[0])).toEqual(["delivery-note-DLN-1.pdf", "delivery-note-DLN-2.pdf"]);
    expect(posts[0].text).toContain("DLN-2: delivery date 03/12/2026, job J-2, signed for by Pat Example on 04/12/2026");
    expect(seen.updates.map((update) => update.ids)).toEqual([[idOf(1), idOf(2)]]);
    expect(onSent.mock.calls.map(([ids]) => ids)).toEqual([[idOf(1), idOf(2)]]);
    expect(seen.audits).toEqual([`SEND delivery_notes ${idOf(1)}`, `SEND delivery_notes ${idOf(2)}`]);
  });

  it("no address on file is said, the To box is empty, and one sent before is said too", async () => {
    await show([note(1, "Gamma Ltd"), note(2, "Gamma Ltd", { emailed_at: "2026-12-03T09:00:00Z" })]);
    await press("Email selected");
    expect(seen.info.join(" ")).toContain("No email address on file for Gamma Ltd.");
    expect(seen.info.join(" ")).toContain("Already sent: DLN-2 (03/12/2026).");
    expect(document.querySelector<HTMLInputElement>("[role=dialog] input")!.value).toBe("");
    await press("Send");
    expect(posts).toEqual([]);
  });

  it("a note without items stops the lot and is named", async () => {
    items[idOf(2)] = [];
    await show([note(1, "Alpha Ltd"), note(2, "Alpha Ltd")]);
    await press("Email selected");
    expect(seen.errors).toEqual([expect.stringMatching(/^DLN-2: .*no items.* Nothing was sent\. Untick it to send the others\.$/)]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("one the database didn't confirm is named, and the list is read again", async () => {
    await show([note(1, "Alpha Ltd"), note(2, "Alpha Ltd")]);
    seen.refuse = [idOf(2)];
    await press("Email selected");
    await press("Send");
    expect(onSent.mock.calls.map(([ids]) => ids)).toEqual([[idOf(1)]]);
    expect(seen.errors).toEqual([expect.stringContaining("couldn't mark these as sent: DLN-2.")]);
    expect(onTrouble).toHaveBeenCalledTimes(1);
  });

  it("notes that hold different addresses of their own open the review, one email for each address, never an empty To box", async () => {
    const at = (n: number, email: string) => note(n, "Alpha Ltd", { customer_email: email });
    await show([at(1, "north@alpha.acme.example"), at(2, "south@alpha.acme.example"), at(3, " North@alpha.acme.example ")]);
    await press("Email selected");
    expect(cards()).toHaveLength(2);
    expect(posts).toEqual([]);
    await press("Send 2 emails");
    expect(posts.map((post) => [post.to, names(post)])).toEqual([
      [["north@alpha.acme.example"], ["delivery-note-DLN-1.pdf", "delivery-note-DLN-3.pdf"]], [["south@alpha.acme.example"], ["delivery-note-DLN-2.pdf"]],
    ]);
  });

  it("more than one email can hold: the review shows each part", async () => {
    await show(Array.from({ length: 21 }, (_, n) => note(n + 1, "Alpha Ltd")));
    await press("Email selected");
    expect(cards()).toHaveLength(2);
    expect(posts).toEqual([]);
  });
});

describe("several customers", () => {
  it("are reviewed first; each gets only its own notes and one with no address is skipped", async () => {
    await show([note(1, "Alpha Ltd", { customer_id: "a" }), note(2, "Beta Ltd"), note(3, "Alpha Ltd", { customer_id: "a" }), note(4, "Gamma Ltd")]);
    await press("Email selected");
    expect(cards()).toHaveLength(3);
    expect(cards()[2].textContent).toContain("No email address on file for Gamma Ltd.");
    expect(seen.info).toEqual([NO_PACKS_TEXT]);
    expect(posts).toEqual([]);
    await press("Send 2 emails");
    expect(posts.map((post) => [post.to, names(post)])).toEqual([
      [["goods@alpha.acme.example"], ["delivery-note-DLN-1.pdf", "delivery-note-DLN-3.pdf"]], [["goods@beta.acme.example"], ["delivery-note-DLN-2.pdf"]],
    ]);
    expect(atob(posts[1].attachment.content_base64)).toBe("%PDF-1.4 DLN-2 Beta Ltd 2");
    expect(posts[1].subject).toBe("Our note DLN-2");
    expect(seen.updates.map((update) => update.ids)).toEqual([[idOf(1), idOf(3)], [idOf(2)]]);
  });

  it("who a note is for is read again as the box opens: one moved to another customer since doesn't go to the old one", async () => {
    const ticked = [note(1, "Alpha Ltd"), note(2, "Alpha Ltd")];
    seen.rows.get(idOf(2))!.customer = "Beta Ltd";
    await show(ticked);
    await press("Email selected");
    expect(cards()).toHaveLength(2);
    await press("Send 2 emails");
    expect(posts.map((post) => [post.to[0], names(post).length])).toEqual([["goods@alpha.acme.example", 1], ["goods@beta.acme.example", 1]]);
  });

  it("a note linked to one customer but made out to another is left out by name", async () => {
    await show([note(1, "Alpha Ltd", { customer_id: "a" }), note(2, "Beta Ltd", { customer_id: "a" }), note(3, "Beta Ltd")]);
    await press("Email selected");
    expect(document.querySelector('[data-testid="bulk-left-out"]')!.textContent).toContain("DLN-2, Beta Ltd: It is made out to Beta Ltd but linked to Alpha Ltd.");
    await press("Send 2 emails");
    expect(posts.flatMap(names)).toEqual(["delivery-note-DLN-1.pdf", "delivery-note-DLN-3.pdf"]);
  });

  it.each([
    ["an edit", () => { seen.rows.get(idOf(1))!.updated_at = "2026-12-05T09:00:00+00:00"; }],
    ["another quantity", () => { items[idOf(1)] = [{ description: "Bracket", quantity: 9 }]; }],
  ])("%s after the box opened stops that email only, and says why", async (_name, change) => {
    await show([note(1, "Alpha Ltd"), note(2, "Beta Ltd")]);
    await press("Email selected");
    change();
    await press("Send 2 emails");
    expect(posts.map((post) => post.to[0])).toEqual(["goods@beta.acme.example"]);
    expect(cards().map((card) => card.getAttribute("data-status"))).toEqual(["failed", "sent"]);
    expect(cards()[0].textContent).toContain("DLN-1 was changed after you opened this box");
  });
});

describe("limits and who may", () => {
  it("more than 50 are refused before anything is read or made", async () => {
    await show(Array.from({ length: 51 }, (_, n) => note(n + 1, n % 2 ? "Alpha Ltd" : "Beta Ltd")));
    await press("Email selected");
    expect(seen.errors).toEqual(["You can email 50 delivery notes in one go and this would be 51. Untick 1, then send those in a second go."]);
    expect([seen.reads, seen.built]).toEqual([0, 0]);
  });

  it("without a mail provider several are refused in plain words", async () => {
    seen.connected = false;
    await show([note(1, "Alpha Ltd"), note(2, "Alpha Ltd")]);
    await press("Email selected");
    expect(seen.errors).toEqual([expect.stringContaining("Email them one at a time")]);
    expect(posts).toEqual([]);
  });

  it("workshop staff get the .zip but no email button; with nothing ticked every button is off", async () => {
    await show([note(1, "Alpha Ltd"), note(2, "Beta Ltd")], false);
    expect(button("Email selected")).toBeUndefined();
    await press("Download PDFs (.zip)");
    expect(seen.zips).toEqual([["delivery-note-DLN-1.pdf", "delivery-note-DLN-2.pdf"]]);
    expect(button("Print selected PDFs")!.title).toBe("Prints the delivery notes themselves, as their PDFs");
    expect(posts).toEqual([]);
    await show([]);
    for (const label of ["Email selected", "Download PDFs (.zip)", "Print selected PDFs"]) expect(button(label)!.disabled, label).toBe(true);
  });
});
