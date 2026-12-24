"use client";

/**
 * BOUNDARY (module 3, RFQ): the "Edit RFQ" box and the "move it on" choice on an RFQ's card.
 * Inputs: the RFQ's id (its fields are read afresh when the box opens, never taken from the list), and whether it came from an e-mail.
 * Outputs: a saved change or move, told to the page with `onSaved` or `onMoved` so it reads its list again.
 * Must not change: nothing is sent, no e-mail is logged and no quote is changed; every write goes through lib/rfq-edit.ts, which refuses one
 * made on an old version or once the RFQ has a quote. A refused save leaves what was typed on screen.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { friendlyError } from "@/lib/friendly-error";
import { RFQ_REFUSED, RFQ_STATUSES, type RfqForm, type RfqStatus, type RfqToEdit, canMoveRfq, materialChoices, moveRfq, readRfqToEdit, rfqStatusLabel, saveRfqEdit } from "@/lib/rfq-edit";
import { supabase } from "@/lib/supabase";
import { useSaving } from "@/lib/use-saving";
import { userMessage } from "@/lib/validation/schemas";

const SELECT = "h-9 w-full rounded-lg border bg-white px-3 text-sm font-normal text-slate-900";
const FIELD = "grid gap-1 text-sm font-medium text-slate-700";

/** `rfqId` null: closed. `onStale`: the list on the page is behind (a quote was made, or someone else changed the RFQ, meanwhile), so read it again without closing the box. */
export function EditRfqDialog({ rfqId, fromEmail, onClose, onSaved, onStale }: { rfqId: string | null; fromEmail: boolean; onClose: () => void; onSaved: () => void; onStale: () => void }) {
  const { saving, run } = useSaving();
  const [rfq, setRfq] = useState<RfqToEdit | null>(null);
  const [form, setForm] = useState<RfqForm | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setRfq(null);
    setForm(null);
    setProblem(null);
    if (!rfqId) return;
    let live = true;
    void (async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const found = await readRfqToEdit(supabase, rfqId);
        if (!live) return;
        if (found) { setRfq(found); setForm(found.form); } else setProblem("This RFQ isn't there any more.");
      } catch (err) {
        if (live) setProblem(friendlyError(err, "Couldn't open this RFQ. Close this and try again."));
      }
    })();
    return () => { live = false; };
  }, [rfqId]);

  const set = (key: keyof RfqForm) => (event: { target: { value: string } }) => { const { value } = event.target; setForm((current) => (current ? { ...current, [key]: value } : current)); };

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!rfq || !form) return;
    void run(async () => {
      setProblem(null);
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const outcome = await saveRfqEdit(supabase, rfq, form);
        if (outcome.kind === "unchanged") return onClose();
        if (outcome.kind === "saved") {
          toast.success("RFQ updated");
          return onSaved();
        }
        if (outcome.kind === "quoted") {
          // The stage goes back to what it was and its choice goes; everything else typed stays, and can be saved.
          setRfq({ ...rfq, quote: outcome.quote, quoteKnown: true });
          setForm({ ...form, status: rfq.form.status });
        }
        if (outcome.kind !== "unchecked") onStale();
        setProblem(outcome.kind === "quoted" ? `${RFQ_REFUSED.quoted} Nothing was saved. Press Save again to save any other changes.` : RFQ_REFUSED[outcome.kind]);
      } catch (err) {
        setProblem(userMessage(err, "Couldn't save the RFQ. Try again."));
      }
    });
  }

  return (
    <Dialog open={Boolean(rfqId)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Edit RFQ</DialogTitle><DialogDescription>Correct what the customer asked for. Nothing is sent.</DialogDescription></DialogHeader>
        {rfq && form ? (
          <form onSubmit={save} className="grid gap-3">
            <label className={FIELD}>Customer<Input required value={form.customer} onChange={set("customer")} /></label>
            <div className="grid items-start gap-3 md:grid-cols-2">
              <div className="grid gap-1">
                <label className={FIELD}>Email<Input type="email" inputMode="email" autoComplete="off" aria-describedby={fromEmail ? "rfq-email-hint" : undefined} value={form.email} onChange={set("email")} /></label>
                {fromEmail ? <p id="rfq-email-hint" className="text-xs text-slate-500">Replies from Tolra still go to the sender of the original e-mail.</p> : null}
              </div>
              <label className={FIELD}>Phone<Input type="tel" inputMode="tel" autoComplete="off" value={form.phone} onChange={set("phone")} /></label>
            </div>
            <label className={FIELD}>Description<Textarea required value={form.description} onChange={set("description")} /></label>
            <div className="grid gap-3 md:grid-cols-3">
              <label className={FIELD}>Quantity<Input type="number" inputMode="numeric" min="0" step="1" value={form.quantity} onChange={set("quantity")} /></label>
              <label className={FIELD}>Material
                <select className={SELECT} value={form.material} onChange={set("material")}>
                  <option value="">Choose material</option>
                  {materialChoices(rfq.form.material).map((material) => <option key={material} value={material}>{material}</option>)}
                </select>
              </label>
              <label className={FIELD}>Value<Input type="number" inputMode="decimal" min="0" step="0.01" value={form.value} onChange={set("value")} /></label>
            </div>
            <label className={FIELD}>Notes<Textarea value={form.notes} onChange={set("notes")} /></label>
            {rfq.quote ? <p className="text-sm text-slate-600">This RFQ has quote <strong>{rfq.quote.ref}</strong>, so its stage follows the quote. Changes here do not change the quote.</p>
              : !rfq.quoteKnown ? <p className="text-sm text-amber-800">Couldn&apos;t check whether this RFQ has a quote, so its stage can&apos;t be changed here.</p>
              : canMoveRfq(rfq.form.status, undefined) ? (
                <label className={FIELD}>Where it has got to
                  <select className={SELECT} value={form.status} onChange={set("status")}>
                    {RFQ_STATUSES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
              ) : null}
            {problem ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{problem}</p> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={saving} className="bg-brand text-brand-ink hover:bg-brand-hover">{saving ? "Saving..." : "Save changes"}</Button>
            </div>
          </form>
        ) : problem ? <p role="alert" className="text-sm text-red-800">{problem}</p> : <p role="status" className="text-sm text-slate-500">Loading...</p>}
      </DialogContent>
    </Dialog>
  );
}

/** The card's choice of New, Clarification or Ready. It saves at once; it can be moved straight back. Renders nothing once a quote decides the stage. */
export function MoveRfqSelect({ rfq, onMoved }: { rfq: { id: string; customer: string; status: string }; onMoved: (to: RfqStatus | null) => void }) {
  const { saving, run } = useSaving();
  if (!canMoveRfq(rfq.status, undefined)) return null;

  function move(to: RfqStatus) {
    void run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const outcome = await moveRfq(supabase, rfq.id, to);
        if (outcome.kind === "saved" || outcome.kind === "unchanged") {
          toast.success(`Moved to ${rfqStatusLabel(to)}`);
          return onMoved(to);
        }
        toast.error(outcome.kind === "clash" ? "Someone else has changed this RFQ. Nothing was moved. The list has been read again." : RFQ_REFUSED[outcome.kind]);
        if (outcome.kind !== "unchecked") onMoved(null);
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't move the RFQ. Try again."));
      }
    });
  }

  return (
    <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700"><span>Move to</span><select aria-label={`Move RFQ from ${rfq.customer}`} disabled={saving} value={rfq.status} onChange={(event) => move(event.target.value as RfqStatus)} className="h-9 rounded-lg border bg-white px-3 text-sm font-normal text-slate-900 pointer-coarse:h-11">
      {RFQ_STATUSES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select></label>
  );
}
