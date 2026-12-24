// @vitest-environment jsdom
/**
 * Copying a quote keeps its link to the RFQ, when it is for the same customer and the box stays ticked. The rule, the box and the read are the
 * real ones over in-memory tables; the quotes page is too big to mount for this, so where it uses them is a page pin. The browser journey is
 * in tests/e2e/rfq-edit.spec.ts.
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fakePostgrest } from "../support/fake-postgrest";

const held = vi.hoisted(() => ({ client: null as unknown, toasts: [] as string[] }));
vi.mock("@/lib/supabase", () => ({ get supabase() { return held.client; }, isSupabaseConfigured: true }));
vi.mock("sonner", () => ({ toast: { warning: (text: string) => held.toasts.push(text) } }));

import { CopyRfqLinkBox, openCopyRfqLink } from "@/components/quotes/copy-rfq-link";
import { copyRfqId } from "@/lib/quotes/copy-rfq-link";

const setup = (quote: Record<string, unknown>) => { const fake = fakePostgrest({ quotes: [{ id: "q1", ...quote }] }); held.client = fake.client; return fake; };
const LINK = { rfqId: "r1", rfqCustomer: "Northbank Pumps", rfqDescription: "Shafts", copiedCustomer: "Northbank Pumps", keep: true };
beforeEach(() => { held.toasts = []; vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("which RFQ a copy is saved with", () => {
  const copy = { mode: "copy" as const, rfqId: "r1", keep: true, copiedCustomer: "Northbank Pumps", customer: " northbank pumps " };
  it("the original's, only for a copy, ticked, for the same customer", () => {
    expect(copyRfqId(copy)).toBe("r1");
    expect(copyRfqId({ ...copy, mode: "edit" })).toBeNull();
    expect(copyRfqId({ ...copy, mode: undefined })).toBeNull();
    expect(copyRfqId({ ...copy, keep: false })).toBeNull();
    expect(copyRfqId({ ...copy, customer: "Someone Else Ltd" })).toBeNull();
    expect(copyRfqId({ ...copy, rfqId: null })).toBeNull();
    expect(copyRfqId({ ...copy, copiedCustomer: "", customer: "" })).toBeNull();
  });
});

describe("opening a copy", () => {
  it("reads the link afresh; an edit asks nothing; a quote with no RFQ offers nothing", async () => {
    const fake = setup({ rfq_id: "r1", rfqs: { customer: "Northbank Pumps", description: "Shafts" } });
    expect(await openCopyRfqLink("copy", { id: "q1", customer: "Northbank Pumps" })).toEqual(LINK);
    expect(await openCopyRfqLink("edit", { id: "q1", customer: "Northbank Pumps" })).toBeNull();
    expect(fake.state.requests).toHaveLength(1);
    setup({ rfq_id: null, rfqs: null });
    expect(await openCopyRfqLink("copy", { id: "q1", customer: "Northbank Pumps" })).toBeNull();
    expect(held.toasts).toEqual([]);
  });

  it("a read that fails still opens the copy, unlinked, and says so", async () => {
    setup({ rfq_id: "r1" }).state.failing.add("quotes");
    expect(await openCopyRfqLink("copy", { id: "q1", customer: "Northbank Pumps" })).toBeNull();
    expect(held.toasts).toEqual(["Couldn't check which RFQ this quote came from, so the copy won't be linked to it."]);
  });
});

describe("the box", () => {
  const box = (customer: string, link: typeof LINK | null = LINK) => renderToStaticMarkup(createElement(CopyRfqLinkBox, { link, customer, onKeep: () => {} }));
  it("is ticked and names the RFQ; gone for another customer or no link", () => {
    expect(box("Northbank Pumps")).toContain("Keep the link to the RFQ from Northbank Pumps");
    expect(box("Northbank Pumps")).toContain('checked=""');
    expect(box("Someone Else Ltd")).toBe("");
    expect(box("Northbank Pumps", null)).toBe("");
    expect(box("Northbank Pumps", { ...LINK, rfqCustomer: "" })).toContain("Keep the link to the RFQ this quote came from");
  });

  it("unticking tells the page", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const told: boolean[] = [];
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(createElement(CopyRfqLinkBox, { link: LINK, customer: "Northbank Pumps", onKeep: (keep) => told.push(keep) })));
    await act(async () => host.querySelector("input")!.click());
    expect(told).toEqual([false]);
    await act(async () => root.unmount());
  });
});

describe("the page", () => {
  const page = readFileSync("app/(dashboard)/quotes/page.tsx", "utf8").replace(/\r\n/g, "\n");
  const between = (from: string, to: string) => { const start = page.indexOf(from); expect(start, from).toBeGreaterThan(-1); return page.slice(start, page.indexOf(to, start)); };

  it("reads the link as the builder opens, forgets it as it closes, and saves it with the new quote", () => {
    expect(between("async function openFromQuote(", "setBuilderOpen(true);")).toContain("openCopyRfqLink(mode, quote)");
    expect(between("function closeBuilder(open: boolean) {", "\n  }\n")).toContain("if (!open) setCopyLink(null);");
    // An RFQ the builder was opened from still wins, and the id is part of the one insert (so of its double-press guard).
    expect(between("const quoteHeader = {", "};")).toContain("...(fromRfq ? { rfq_id: fromRfq.id } : copiedRfqId ? { rfq_id: copiedRfqId } : {})");
  });
});
