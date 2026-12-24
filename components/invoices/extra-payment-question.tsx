"use client";

/**
 * BOUNDARY (Invoices, payments; p207): the amber question inside the Record payment box when the amount is more than the invoice owes.
 * Inputs: the question (lib/invoices/record-payment.ts) and the two answers. Output: "Go back" (where the cursor starts) and "Yes, record".
 * Must not change: it saves nothing itself, and the second click of a double click on Save payment is never taken as a yes.
 */
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import type { ExtraQuestion } from "@/lib/invoices/record-payment";

export function ExtraPaymentQuestion({ question, saving, onBack, onYes }: { question: ExtraQuestion; saving: boolean; onBack: () => void; onYes: (extra: number) => void }) {
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { back.current?.focus(); }, []);
  return (
    <div role="alert" aria-label="More than is owed" className="grid gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <p>{question.text}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button ref={back} type="button" variant="outline" disabled={saving} onClick={(event) => { if (event.detail < 2) onBack(); }}>Go back</Button>
        <Button type="button" className="bg-green-600 text-white hover:bg-green-700" disabled={saving} onClick={(event) => { if (event.detail < 2) onYes(question.extra); }}>{saving ? "Saving…" : question.yes}</Button>
      </div>
    </div>
  );
}
