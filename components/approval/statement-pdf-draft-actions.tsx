"use client";

/**
 * BOUNDARY (Needs Approval): the buttons of a statement that belongs with its PDF (lib/email/statement-pdf-draft.ts), in place of a draft's usual ones.
 * Inputs: whether a save is running, and the page's own Edit, Full preview, Skip and Throw away (not there without `onThrowAway`). Outputs: why it can't go from here, and those clicks.
 * Must not change: no way to send it, copy it, open it in an e-mail app or mark it as sent is offered, with or without a provider: the draft
 * holds only the text, so the customer would get the statement without its PDF.
 */
import { Button } from "@/components/ui/button";
import { STATEMENT_WITH_PDF_TEXT } from "@/lib/email/statement-pdf-draft";

export function StatementPdfDraftActions({ saving, onEdit, onPreview, onSkip, onThrowAway }: { saving: boolean; onEdit: () => void; onPreview: () => void; onSkip: () => void; onThrowAway?: () => void }) {
  return (
    <div className="space-y-3">
      <p data-testid="statement-pdf-draft" className="text-sm font-medium text-slate-900">{STATEMENT_WITH_PDF_TEXT}</p>
      <div className="flex flex-col gap-2 md:flex-row md:items-center">
        <Button variant="outline" onClick={onEdit}>Edit</Button>
        <Button variant="outline" onClick={onPreview}>Full preview</Button>
        <Button variant="ghost" disabled={saving} className="text-slate-500 hover:text-slate-900 md:ml-auto" onClick={onSkip}>Skip</Button>
        {onThrowAway ? <Button variant="ghost" disabled={saving} className="text-slate-500 hover:text-slate-900" onClick={onThrowAway}>Throw away</Button> : null}
      </div>
    </div>
  );
}
