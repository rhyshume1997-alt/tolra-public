import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { highlightSegments } from "@/lib/inbox/highlight";
import { HighlightedText } from "@/components/inbox/highlighted-text";

const render = (text: string, resolveHref?: (r: string, t: string) => string | null) =>
  renderToStaticMarkup(createElement(HighlightedText, { text, resolveHref }));

describe("inbox highlight", () => {
  it("escapes markup in the text", () => {
    const html = render("<script>alert(1)</script> urgent");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("urgent</mark>");
  });
  it("is case-insensitive and keeps the original casing", () => {
    const segs = highlightSegments("URGENT Overdue quote");
    expect(segs.filter((s) => s.kind === "word").map((s) => s.text)).toEqual(["URGENT", "Overdue", "quote"]);
  });
  it("covers the text exactly with no overlap", () => {
    const text = "Please see PO 4471 and QUO-1042 for J-2001, invoice INV-2024-9 delivery DN-55 drawing rev";
    const segs = highlightSegments(text);
    expect(segs.map((s) => s.text).join("")).toBe(text);
    const refs = segs.filter((s) => s.kind === "ref").map((s) => s.refType);
    expect(refs).toEqual(["po", "quote", "job", "invoice", "delivery_note"]);
  });
  it("a reference is not also split into a word", () => {
    const segs = highlightSegments("INV-12 and PO-77");
    expect(segs.filter((s) => s.text === "INV-12" || s.text === "PO-77").every((s) => s.kind === "ref")).toBe(true);
    expect(segs.filter((s) => s.kind === "word")).toEqual([]);
  });
  it("links only when a resolver returns a route", () => {
    expect(render("QUO-1042")).not.toContain("<a");
    const html = render("QUO-1042 and J-9", (r) => (r.startsWith("QUO") ? "/quotes?ref=QUO-1042" : null));
    expect(html.match(/<a /g)?.length).toBe(1);
    expect(html).toContain('href="/quotes?ref=QUO-1042"');
  });
  it("returns nothing for empty text", () => {
    expect(highlightSegments("")).toEqual([]);
  });
});
