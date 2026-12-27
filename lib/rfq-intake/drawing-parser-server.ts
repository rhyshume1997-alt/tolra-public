import "server-only";

/**
 * Server-only drawing analysis. Only the deployment selects the destination and credential.
 * The session supplies the organisation. Never forward file names, prices or service diagnostics.
 */
import { drawingParserConfig } from "@/lib/server/costing-engine";
import { z } from "zod";
import { cappedStream } from "@/lib/m365/graph";
import { MAX_PDF_TEXT, tidyText, withinTime } from "@/lib/rfq-intake/pdf-text";

const COMMERCIAL = /[£$€¥₹]|price|pricing|cost|subtotal|amount|discount|unit\s*rate|total\s*(?:due|[:=]|\d)|\bvat(?![a-z])|(?<![a-z])(?:GBP|USD|EUR|CAD(?=\s*\d)|AUD|JPY|CHF)(?![a-z])|\d\s*(?:each|\/pc)\b/i;

/** Remove commercial rows from either PDF text source before display, revision detection or drafting. */
export function drawingText(text: string): string {
  const lines = text.split("\n");
  const commercial = lines.map((line) => COMMERCIAL.test(line) || COMMERCIAL.test(line.replace(/ /g, "")));
  // A price label or currency symbol can be extracted separately from its value.
  return lines.filter((line, i) => !commercial[i] && !((commercial[i - 1] || commercial[i + 1]) && /^[\d., ]+$/.test(line))).join("\n").trim();
}

const scan = z.object({ text: z.string().max(MAX_PDF_TEXT), pages_processed: z.number().int().min(1).max(5), truncated: z.boolean() });
const step = z.object({ summary: z.string().trim().min(1).max(600).regex(/^[^\r\n]+$/) });

export function drawingParser(organizationId: string) {
  const config = drawingParserConfig();
  if (!config) return null;
  const { base, token } = config;

  async function call(endpoint: "parse-step" | "ocr-pdf", bytes: Uint8Array, deadline: number) {
    const ms = Math.min(20_000, deadline - Date.now());
    if (ms < 1_000) throw new Error("Drawing analysis deadline reached.");
    const body = new FormData();
    body.append("file", new Blob([new Uint8Array(bytes)]), endpoint === "parse-step" ? "drawing.step" : "drawing.pdf");
    const response = fetch(`${base}/${endpoint}`, {
      method: "POST", body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(ms),
      headers: { Authorization: `Bearer ${token}`, "X-Org-Id": organizationId },
    }).then(async (res) => {
      if (!res.ok || !res.body) throw new Error("Drawing analysis failed.");
      return new Response(cappedStream(res.body, 128 * 1024)).json();
    });
    return withinTime(response, ms);
  }

  return {
    async ocr(bytes: Uint8Array, deadline: number) {
      const result = scan.parse(await call("ocr-pdf", bytes, deadline));
      const text = drawingText(tidyText(result.text).text);
      if (!/[\p{L}\p{N}]{2}/u.test(text)) throw new Error("No usable scan text.");
      return { text, truncated: result.truncated };
    },
    async geometry(bytes: Uint8Array, deadline: number) {
      const { summary } = step.parse(await call("parse-step", bytes, deadline));
      const text = drawingText(tidyText(summary).text);
      if (!text) throw new Error("No geometry.");
      return text;
    },
  };
}
