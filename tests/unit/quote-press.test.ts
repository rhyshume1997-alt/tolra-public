// @vitest-environment jsdom
/**
 * BOUNDARY (tests, module 3, Quotes): an opened quote takes over what the press on View began (lib/quotes/quote-press.ts).
 * Inputs: made-up quotes and a stand-in database that notes each request. Output: pass / fail only.
 * Proves: one request for each read however the quote is opened, each given out once, never after a change was saved or in another
 * company, asked again when it failed; and issued details that couldn't be read are always told as an error, never shown as a quote without any.
 */
import { readFileSync } from "node:fs";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ asked: [] as string[], fails: new Set<string>(), files: ["a.pdf"], stored: null as Promise<void> | null }));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    from(table: string) {
      let [one, key] = [false, ""];
      const query: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
          h.asked.push(`${table} ${key}`);
          const rows = table === "quote_attachments" ? h.files.map((name) => ({ id: name, file_name: name, file_path: name, size_bytes: 1, kind: "file" })) : [{ issuer_snapshot: { name: "Example A Ltd" }, customer_snapshot: null }];
          return Promise.resolve(h.fails.has(table) ? { data: null, error: { message: "boom" } } : { data: one ? rows[0] : rows, error: null }).then(ok, bad);
        },
      };
      for (const step of ["select", "order"]) query[step] = () => query;
      query.eq = (_column: string, value: string) => { key = value; return query; };
      query.maybeSingle = () => { one = true; return query; };
      query.insert = async (row: { file_name: string }) => { h.files = [...h.files, row.file_name]; return { error: null }; };
      return query;
    },
    // An upload waits for `stored`, so a test decides when it finishes.
    storage: { from: () => ({ upload: async () => { await h.stored; return { data: {}, error: null }; } }) },
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
  },
}));
vi.mock("@/lib/supabase-business", () => ({ getCurrentOrganizationId: async () => "org-a" }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => undefined }));
vi.mock("@/lib/use-user", () => ({ useMaybeUser: () => null, useUser: () => null }));

import { QuoteAttachments } from "@/components/quotes/quote-attachments-panel";
import { QuoteCards, type QuoteCardsProps } from "@/components/quotes/quote-cards";
import { setPageCompany } from "@/lib/page-company";
import { PRESS_MS } from "@/lib/record-press";
import type { QuoteItem, QuoteRow } from "@/lib/quotes/quote-model";
import { dropPressedQuoteFiles, pressQuote } from "@/lib/quotes/quote-press";
import { SNAPSHOTS_UNREAD } from "@/lib/quotes/quote-snapshots";
import { clearSalesCache } from "@/lib/quotes/sales-cache";
import { useOpenedQuote } from "@/lib/quotes/use-opened-quote";

const quote = { id: "q1", ref: "QUO-1 v2", version: 2, customer: "Made Up Ltd", rawStatus: "sent", status: "sent", value: 10 } as unknown as QuoteRow;
let linesFail = 0;
const readItems = vi.fn(async (of: QuoteRow): Promise<QuoteItem[]> => {
  if (linesFail > 0) { linesFail -= 1; throw new Error("boom"); }
  return [{ id: `line of ${of.id}`, description: "Made-up part", quantity: 1, unitPrice: 10 } as QuoteItem];
});
const ISSUED = "quotes q1", FILES = "quote_attachments QUO-1";
const times = (what: string) => h.asked.filter((name) => name === what).length;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });

let root: Root;
let opened: ReturnType<typeof useOpenedQuote>;
function Opened({ of }: { of: QuoteRow }) {
  opened = useOpenedQuote(of, readItems);
  return createElement(QuoteAttachments, { quoteRef: "QUO-1" });
}
const open = async (of = quote) => { await act(async () => { root.render(createElement(Opened, { of })); }); await settle(); };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h, { asked: [], fails: new Set(), files: ["a.pdf"], stored: null });
  linesFail = 0;
  readItems.mockClear();
  dropPressedQuoteFiles();
  clearSalesCache(); // nothing the last test pressed is left to use
  setPageCompany("org-a");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => { root.unmount(); }); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("the lines, the issued details and the attachments are asked for at the press, and not again as the quote opens", async () => {
  pressQuote(quote, readItems);
  await settle();
  expect([readItems.mock.calls.length, times(ISSUED), times(FILES)]).toEqual([1, 1, 1]);
  await open();
  expect([readItems.mock.calls.length, times(ISSUED), times(FILES)]).toEqual([1, 1, 1]);
  expect(opened).toMatchObject({ items: [{ id: "line of q1" }], issued: { issuer: { name: "Example A Ltd" } }, issuedError: null, error: null, readId: "q1" });
  expect(document.body.textContent).toContain("a.pdf");
});

it("each is given out once: the same quote read again, after a change of its own, asks again", async () => {
  pressQuote(quote, readItems);
  await open();
  await open({ ...quote });
  expect([readItems.mock.calls.length, times(ISSUED)]).toEqual([2, 2]);
});

it("a quote opened without a press reads by itself, and so does another quote than the one pressed", async () => {
  await open();
  expect([readItems.mock.calls.length, times(ISSUED), times(FILES)]).toEqual([1, 1, 1]);
  pressQuote({ ...quote, id: "q2", ref: "QUO-2", version: 1 }, readItems);
  await open({ ...quote });
  expect(opened.items).toMatchObject([{ id: "line of q1" }]);
  expect(times(ISSUED)).toBe(2);
});

it("nothing begun before a change was saved is used", async () => {
  pressQuote(quote, readItems);
  await settle();
  clearSalesCache("org-a");
  await open();
  expect([readItems.mock.calls.length, times(ISSUED), times(FILES)]).toEqual([2, 2, 2]);
});

it("nothing begun too long ago is used", async () => {
  vi.useFakeTimers();
  pressQuote(quote, readItems);
  await vi.advanceTimersByTimeAsync(PRESS_MS);
  vi.useRealTimers();
  await open();
  expect([readItems.mock.calls.length, times(ISSUED), times(FILES)]).toEqual([2, 2, 2]);
});

it("a read that failed at the press is asked for again before anything is said", async () => {
  linesFail = 1;
  h.fails = new Set(["quotes", "quote_attachments"]);
  pressQuote(quote, readItems);
  await settle();
  h.fails = new Set();
  await open();
  expect(opened).toMatchObject({ items: [{ id: "line of q1" }], issued: { issuer: { name: "Example A Ltd" } }, issuedError: null, error: null });
  expect(document.body.textContent).toContain("a.pdf");
  expect(document.body.textContent).not.toContain("not available");
});

it("issued details that fail both times are an error, never a quote without any", async () => {
  h.fails = new Set(["quotes"]);
  pressQuote(quote, readItems);
  await open();
  expect(times(ISSUED)).toBe(2);
  expect(opened.issued).toBeNull();
  expect(opened.issuedError).toBe(SNAPSHOTS_UNREAD);
  expect(opened.items).toHaveLength(1);
});

it("lines that fail both times are an error, never a quote with none", async () => {
  linesFail = 2;
  pressQuote(quote, readItems);
  await open();
  expect(readItems).toHaveBeenCalledTimes(2);
  expect(opened.error).toBeTruthy();
});

it("a list of attachments begun before an upload finished is not used, though the quote it was for has been closed", async () => {
  let finish = () => undefined as void;
  h.stored = new Promise((done) => { finish = done; });
  await open();
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { value: [new File(["x"], "b.pdf")] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => { root.render(null); });
  pressQuote(quote, readItems);
  await settle();
  finish();
  await settle();
  await open();
  expect(document.body.textContent).toContain("b.pdf");
});

it("an opening React draws twice (its strict mode) still ends with everything, the second reads being its own", async () => {
  pressQuote(quote, readItems);
  await act(async () => { root.render(createElement(StrictMode, null, createElement(Opened, { of: quote }))); });
  await settle();
  expect([readItems.mock.calls.length, times(ISSUED), times(FILES)]).toEqual([2, 2, 2]);
  expect(opened).toMatchObject({ items: [{ id: "line of q1" }], issued: { issuer: { name: "Example A Ltd" } }, issuedError: null, error: null, loading: false, readId: "q1" });
  expect(document.body.textContent).toContain("a.pdf");
});

it("nothing begun in one company is used in another", async () => {
  pressQuote(quote, readItems);
  await settle();
  setPageCompany("org-b");
  await open();
  expect([readItems.mock.calls.length, times(ISSUED), times(FILES)]).toEqual([2, 2, 2]);
});

it("a quote that was never saved has nothing to begin", () => {
  pressQuote({ ...quote, id: undefined }, readItems);
  expect([readItems.mock.calls.length, h.asked]).toEqual([0, []]);
});

it("View begins them at the press, on the cards and in the table, and opens at the click as before", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const [onPressView, onView] = [vi.fn(), vi.fn()];
  const props = { quotes: [quote], limit: 10, besideTable: false, selectedRefs: [], onTick() {}, isVisible: () => true, saving: false, archive: { canManage: false, manual: new Map(), setState: async () => undefined }, phaseFor: () => "open", validUntil: () => null, onView, onPressView, onSend() {}, onDownload() {} } as unknown as QuoteCardsProps;
  await act(async () => { root.render(createElement(QuoteCards, props)); });
  const view = [...document.querySelectorAll("button")].find((button) => button.textContent === "View")!;
  await act(async () => { view.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  expect([onPressView.mock.calls, onView.mock.calls]).toEqual([[[quote]], []]);
  await act(async () => { view.click(); });
  expect([onPressView.mock.calls.length, onView.mock.calls]).toEqual([1, [[quote]]]);

  const page = readFileSync("app/(dashboard)/quotes/page.tsx", "utf8");
  expect(page).toContain("onPointerDown={() => pressQuote(quote, fetchQuoteItems)} onClick={() => setViewingQuote(quote)}");
  expect(page).toContain("onView={setViewingQuote} onPressView={(quote) => pressQuote(quote, fetchQuoteItems)}");
});
