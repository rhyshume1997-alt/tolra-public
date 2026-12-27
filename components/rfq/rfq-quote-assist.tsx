"use client";

/**
 * The quote builder's help when quoting from an RFQ (plan "email to invoice", PR 8). Shown only for a quote opened from an RFQ.
 * INPUTS: the RFQ (lib/rfq-intake/rfq-to-quote RfqQuoteFrom). OUTPUTS: replacement lines for the builder, always with unit price 0.
 *   - Read attachments: PDF text, OCR and STEP summaries on the RFQ's e-mail (/api/mail/attachments/text; hidden when that answers 404, e.g. the
 *     switch is off or the route isn't there), parsed for quantity, material and part number; "Use" fills the line.
 *   - Draft with AI (only when the company's AI RFQ helper is on): /api/ai-helper/rfq reads the RFQ and drawing text
 *     into spec lines. The model never gives a price (its schema has none).
 * MUST NOT CHANGE: no line gets a price here; prices come only from costing (Price this part) or a person. Nothing is saved or sent.
 */
import { useEffect, useRef, useState } from "react";
import { FileText, Sparkles } from "lucide-react";
import { toast } from "sonner";

import { useAiHelperStatus } from "@/components/ai-helper/use-ai-helper-status";
import { Button } from "@/components/ui/button";
import { type DrawingAnswer, type DrawingDocument, drawingNote, draftText } from "@/lib/rfq-intake/drawing-text";
import { type RfqSuggestion, lineDescription } from "@/lib/ai-helper/rfq";
import { type RfqQuoteFrom, lineText, parseRfqText } from "@/lib/rfq-intake/rfq-to-quote";
import { supabase } from "@/lib/supabase";

export type AssistLine = { description: string; qty: number; unit: 0; part: string };

/** The AI suggestion's lines as builder lines: description with material, finish and date; quantity (1 when unclear); no price. */
export function aiLines(suggestion: Pick<RfqSuggestion, "lines">): AssistLine[] {
  return suggestion.lines.map((line) => ({ description: lineDescription(line) || "Item", qty: line.quantity ?? 1, unit: 0 as const, part: line.partNumber ?? "" }));
}

/** What "Price this part" starts from (description, quantity, material), as the lines the assist just put in the builder say. */
export type PanelStart = RfqQuoteFrom["part"];

/** The first AI line's starting values for the costing panel, or null with no lines. */
export function aiStart(suggestion: Pick<RfqSuggestion, "lines">): PanelStart | null {
  const line = suggestion.lines[0];
  return line ? { description: line.description ?? "", quantity: line.quantity ?? null, material: line.material ?? null } : null;
}

/** The attachments' text as one builder line, from what the parse found there and in the RFQ. The RFQ's own part number is never replaced by the PDFs'. */
export function attachmentLine(rfq: RfqQuoteFrom, pdfText: string): AssistLine {
  const found = parseRfqText(pdfText);
  return {
    description: lineText(rfq.part.description || "Item", rfq.part.material || found.material),
    qty: rfq.part.quantity ?? found.quantity ?? 1,
    unit: 0,
    part: rfq.partNumber ?? found.partNumber ?? "",
  };
}

/** The costing panel's starting values after "Use what the PDFs say": the RFQ's own, with what the PDFs add where it left a blank. */
export function attachmentStart(rfq: RfqQuoteFrom, pdfText: string): PanelStart {
  const found = parseRfqText(pdfText);
  return { description: rfq.part.description, quantity: rfq.part.quantity ?? found.quantity, material: rfq.part.material || found.material };
}

type AssistProps = { rfq: RfqQuoteFrom; onLines: (lines: AssistLine[], start?: PanelStart | null) => void };

/** With the switch off nothing is shown and nothing is asked of the server (not even the AI status): the strip's hooks live below. */
export function RfqQuoteAssist(props: AssistProps) {
  return props.rfq.assist ? <AssistStrip key={props.rfq.id} {...props} /> : null;
}

/** What the AI said about the text it read, for the person to see next to the lines it drafted (the same two warnings as the RFQ panel). */
export const AI_SUSPICIOUS = "This RFQ contains text that reads like instructions to the AI. It was treated as plain text and nothing was done because of it. Check every line.";
export const AI_TRUNCATED = "Only the first lines were read. Add the rest by hand.";

function AssistStrip({ rfq, onLines }: AssistProps) {
  const { status } = useAiHelperStatus();
  const [warning, setWarning] = useState<{ suspicious: boolean; text: string } | null>(null);
  const [emailId, setEmailId] = useState<string | null | undefined>(supabase ? undefined : null);
  const [documents, setDocuments] = useState<DrawingDocument[] | null>(null);
  const [busy, setBusy] = useState<"read" | "ai" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // The RFQ this strip is for right now. A slow answer that arrives after the builder was closed or opened on another RFQ is dropped:
  // it must never put lines into a different quote.
  const current = useRef<string | null>(null);
  useEffect(() => {
    current.current = rfq.id;
    return () => { current.current = null; };
  }, [rfq.id]);

  useEffect(() => {
    let live = true;
    if (!supabase || !rfq.assist) return;
    void supabase.from("inbound_emails").select("id").eq("rfq_id", rfq.id).limit(1).maybeSingle()
      .then(({ data }) => { if (live) setEmailId(data?.id ? String(data.id) : null); },
        () => { if (live) setEmailId(null); });
    return () => { live = false; };
  }, [rfq.id, rfq.assist]);

  async function readAttachments(): Promise<DrawingDocument[]> {
    if (!emailId) return [];
    const forRfq = rfq.id;
    setNote(null);
    setDocuments(null);
    try {
      const res = await fetch(`/api/mail/attachments/text?email=${encodeURIComponent(emailId)}`);
      if (current.current !== forRfq) return [];
      if (res.status === 404) { setEmailId(null); setNote("Attachments can't be read here yet."); return []; }
      const answer = (await res.json()) as DrawingAnswer;
      if (current.current !== forRfq) return [];
      if (!res.ok || !Array.isArray(answer.documents)) throw new Error();
      setDocuments(answer.documents);
      setNote(drawingNote(answer));
      return answer.documents;
    } catch {
      if (current.current === forRfq) setNote("Attachments couldn't be read. Only the RFQ text is available.");
      return [];
    }
  }

  async function readForReview() {
    setBusy("read");
    await readAttachments();
    if (current.current === rfq.id) setBusy(null);
  }

  const geometry = documents?.flatMap((d) => d.kind === "step" && d.text ? [d.text] : []) ?? [];
  const pdfText = documents?.filter((d) => d.kind !== "step").map((d) => d.text).filter(Boolean).join("\n\n");

  function applyDrawings(summary?: string) {
    // Never combine dimensions from several models into one part.
    const drawingText = [pdfText, summary].filter(Boolean).join("\n\n");
    const line = attachmentLine(rfq, drawingText);
    const start = attachmentStart(rfq, drawingText);
    if (summary) {
      line.description = [line.description, summary].join(" · ").slice(0, 500);
      start.description = [start.description, summary].filter(Boolean).join(" · ").slice(0, 500);
    }
    onLines([line], start);
  }

  async function draftWithAi() {
    const forRfq = rfq.id;
    setBusy("ai");
    try {
      const docs = documents ?? (emailId ? await readAttachments() : []);
      if (current.current !== forRfq) return;
      const { text, truncated: shortened } = draftText(rfq.text, docs);
      const res = await fetch("/api/ai-helper/rfq", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      const answer = (await res.json().catch(() => ({}))) as { suggestion?: RfqSuggestion; error?: string };
      if (current.current !== forRfq) return;
      if (!res.ok || !answer.suggestion) throw new Error(answer.error || "The AI helper couldn't read this RFQ.");
      if (!answer.suggestion.lines.length) { toast.info("The AI found no items to quote in this RFQ."); return; }
      onLines(aiLines(answer.suggestion), aiStart(answer.suggestion));
      const { suspicious, truncated } = answer.suggestion;
      setWarning(suspicious ? { suspicious: true, text: AI_SUSPICIOUS } : truncated || shortened ? { suspicious: false, text: AI_TRUNCATED } : null);
      toast.success(`${answer.suggestion.lines.length} line${answer.suggestion.lines.length === 1 ? "" : "s"} drafted. Check them; prices come from Price this part or you.`);
    } catch (err) {
      if (current.current === forRfq) toast.error(err instanceof Error ? err.message : "The AI helper couldn't read this RFQ.");
    } finally {
      if (current.current === forRfq) setBusy(null);
    }
  }

  const aiOn = status?.rfq_enabled === true;
  if (!emailId && !aiOn && documents === null && !note && !warning) return null;
  return (
    <div data-testid="rfq-quote-assist" className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
      <span className="text-slate-600">From the RFQ:</span>
      {emailId ? <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void readForReview()}><FileText className="size-4" /> {busy === "read" ? "Reading…" : "Read attachments"}</Button> : null}
      {pdfText || geometry.length === 1 ? <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => applyDrawings(geometry.length === 1 ? geometry[0] : undefined)}>{geometry.length === 1 ? "Use drawing details" : "Use what the PDFs say"}</Button> : null}
      {aiOn ? <Button type="button" size="sm" variant="outline" disabled={busy !== null || emailId === undefined} onClick={() => void draftWithAi()}><Sparkles className="size-4" /> {busy === "ai" ? "Drafting…" : "Draft with AI"}</Button> : null}
      {note ? <span className="text-xs text-slate-500">{note}</span> : null}
      {documents?.map((d) => d.kind === "step" && d.text ? (
        <div key={d.id} className="w-full text-xs text-slate-600">
          {d.name} · {d.text}
          {geometry.length > 1 ? <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => applyDrawings(d.text)}>Use this model</Button> : null}
        </div>
      ) : null)}
      {aiOn && emailId ? <span className="w-full text-xs text-slate-500">Draft with AI includes text and measurements from supported drawings.</span> : null}
      {warning ? <p role="alert" data-testid="rfq-assist-warning" className={`w-full rounded p-2 text-xs ${warning.suspicious ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-800"}`}>{warning.text}</p> : null}
      <span className="w-full text-xs text-slate-500">Lines start with no price: use Price this part (your costing rates) or type it.</span>
    </div>
  );
}
