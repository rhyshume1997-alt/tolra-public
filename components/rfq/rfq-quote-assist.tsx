"use client";

/**
 * The quote builder's help when quoting from an RFQ (plan "email to invoice", PR 8). Shown only for a quote opened from an RFQ.
 * INPUTS: the RFQ (lib/rfq-intake/rfq-to-quote RfqQuoteFrom). OUTPUTS: replacement lines for the builder, always with unit price 0.
 *   - Read attachments: the text of the PDFs on the RFQ's e-mail (/api/mail/attachments/text; hidden when that answers 404, e.g. the
 *     switch is off or the route isn't there), parsed for quantity, material and part number; "Use" fills the line.
 *   - Draft with AI (only when the company's AI RFQ helper is on): /api/ai-helper/rfq reads the RFQ text (and the PDFs' text, when read)
 *     into spec lines. The model never gives a price (its schema has none).
 * MUST NOT CHANGE: no line gets a price here; prices come only from costing (Price this part) or a person. Nothing is saved or sent.
 */
import { useEffect, useState } from "react";
import { FileText, Sparkles } from "lucide-react";
import { toast } from "sonner";

import { useAiHelperStatus } from "@/components/ai-helper/use-ai-helper-status";
import { Button } from "@/components/ui/button";
import { RFQ_MAX_CHARS } from "@/lib/ai-helper/limits";
import { type RfqSuggestion, lineDescription } from "@/lib/ai-helper/rfq";
import { type RfqQuoteFrom, lineText, parseRfqText } from "@/lib/rfq-intake/rfq-to-quote";
import { supabase } from "@/lib/supabase";

export type AssistLine = { description: string; qty: number; unit: 0; part: string };

type TextAnswer = { documents?: Array<{ name: string; text?: string; error?: string; scanned?: boolean }> };

/** The AI suggestion's lines as builder lines: description with material, finish and date; quantity (1 when unclear); no price. */
export function aiLines(suggestion: Pick<RfqSuggestion, "lines">): AssistLine[] {
  return suggestion.lines.map((line) => ({ description: lineDescription(line) || "Item", qty: line.quantity ?? 1, unit: 0 as const, part: line.partNumber ?? "" }));
}

/** The attachments' text as one builder line, from what the parse found there and in the RFQ. */
export function attachmentLine(rfq: RfqQuoteFrom, pdfText: string): AssistLine {
  const found = parseRfqText(pdfText);
  return {
    description: lineText(rfq.part.description || "Item", rfq.part.material || found.material),
    qty: rfq.part.quantity ?? found.quantity ?? 1,
    unit: 0,
    part: found.partNumber ?? "",
  };
}

export function RfqQuoteAssist({ rfq, onLines }: { rfq: RfqQuoteFrom; onLines: (lines: AssistLine[]) => void }) {
  const { status } = useAiHelperStatus();
  const [emailId, setEmailId] = useState<string | null>(null);
  const [pdfText, setPdfText] = useState<string | null>(null);
  const [busy, setBusy] = useState<"read" | "ai" | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    if (!supabase || !rfq.assist) return;
    void supabase.from("inbound_emails").select("id").eq("rfq_id", rfq.id).limit(1).maybeSingle()
      .then(({ data }) => { if (live && data?.id) setEmailId(String(data.id)); });
    return () => { live = false; };
  }, [rfq.id, rfq.assist]);

  if (!rfq.assist) return null;

  async function readAttachments() {
    if (!emailId) return;
    setBusy("read");
    setNote(null);
    try {
      const res = await fetch(`/api/mail/attachments/text?email=${encodeURIComponent(emailId)}`);
      if (res.status === 404) { setEmailId(null); setNote("Attachments can't be read here yet."); return; }
      const answer = (await res.json().catch(() => ({}))) as TextAnswer & { error?: string };
      if (!res.ok) throw new Error(answer.error || "Couldn't read the attachments.");
      const docs = answer.documents ?? [];
      const text = docs.map((doc) => doc.text ?? "").filter(Boolean).join("\n\n");
      setPdfText(text);
      const read = docs.filter((doc) => doc.text && !doc.scanned).length;
      setNote(docs.length ? `Read ${read} of ${docs.length} PDF${docs.length === 1 ? "" : "s"}${docs.some((doc) => doc.scanned) ? " (scanned drawings have no text)" : ""}.` : "No PDFs on this e-mail.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't read the attachments.");
    } finally {
      setBusy(null);
    }
  }

  async function draftWithAi() {
    setBusy("ai");
    try {
      const text = [rfq.text, pdfText ?? ""].filter((part) => part.trim()).join("\n\n").slice(0, RFQ_MAX_CHARS);
      const res = await fetch("/api/ai-helper/rfq", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      const answer = (await res.json().catch(() => ({}))) as { suggestion?: RfqSuggestion; error?: string };
      if (!res.ok || !answer.suggestion) throw new Error(answer.error || "The AI helper couldn't read this RFQ.");
      if (!answer.suggestion.lines.length) { toast.info("The AI found no items to quote in this RFQ."); return; }
      onLines(aiLines(answer.suggestion));
      toast.success(`${answer.suggestion.lines.length} line${answer.suggestion.lines.length === 1 ? "" : "s"} drafted. Check them; prices come from Price this part or you.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The AI helper couldn't read this RFQ.");
    } finally {
      setBusy(null);
    }
  }

  const aiOn = status?.rfq_enabled === true;
  if (!emailId && !aiOn && pdfText === null && !note) return null;
  return (
    <div data-testid="rfq-quote-assist" className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
      <span className="text-slate-600">From the RFQ:</span>
      {emailId ? <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void readAttachments()}><FileText className="size-4" /> {busy === "read" ? "Reading…" : "Read attachments"}</Button> : null}
      {pdfText ? <Button type="button" size="sm" variant="outline" onClick={() => onLines([attachmentLine(rfq, pdfText)])}>Use what the PDFs say</Button> : null}
      {aiOn ? <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void draftWithAi()}><Sparkles className="size-4" /> {busy === "ai" ? "Drafting…" : "Draft with AI"}</Button> : null}
      {note ? <span className="text-xs text-slate-500">{note}</span> : null}
      <span className="w-full text-xs text-slate-500">Lines start with no price: use Price this part (your costing rates) or type it.</span>
    </div>
  );
}
