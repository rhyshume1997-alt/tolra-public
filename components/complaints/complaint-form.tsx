"use client";

/**
 * The New complaint dialog, the Close-with-a-note dialog and the inbox picker ("New complaint from this email"). Inputs: the link options
 * (customers, jobs, invoices, delivery notes), a starting draft (empty, or filled from an inbox e-mail) and the inbox choices. Outputs: a
 * saved complaint (onSaved) through lib/complaints/store addComplaint, a closing note (onClose of the close dialog), or the chosen e-mail's
 * draft (onPick). Must not change: saving needs the person's Save click and carries one request id per opened form (a double click or a
 * retry makes one complaint); nothing here sends e-mail; the inbox label is Track A's (lib/integrations/microsoft/inbox-kinds.ts).
 */
import { useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  CLOSE_NOTE_MAX, COMPLAINT_KINDS, DESCRIPTION_MAX, closeNoteProblem, complaintProblem, newRequestId, type ComplaintDraft, type ComplaintKind,
} from "@/lib/complaints/complaints";
import { addComplaint, complaintErrorText, type Created, type InboxChoice, type LinkOptions } from "@/lib/complaints/store";
import { fmtDate } from "@/lib/dates";
import { INBOX_KIND_LABELS } from "@/lib/integrations/microsoft/inbox-kinds";
import { supabase } from "@/lib/supabase";

export const SELECT = "min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm";

type Links = { customerId: string | null; jobId: string | null; invoiceId: string | null; deliveryNoteId: string | null };

export function LinkSelects({ options, value, onChange }: { options: LinkOptions; value: Links; onChange: (next: Links) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className="text-sm">Customer
        <select className={SELECT} value={value.customerId ?? ""} onChange={(e) => onChange({ ...value, customerId: e.target.value || null })}>
          <option value="">None</option>
          {options.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="text-sm">Job
        <select className={SELECT} value={value.jobId ?? ""} onChange={(e) => onChange({ ...value, jobId: e.target.value || null })}>
          <option value="">None</option>
          {options.jobs.map((j) => <option key={j.id} value={j.id}>{[j.job_no, j.customer].filter(Boolean).join(" · ") || "Job"}</option>)}
        </select>
      </label>
      <label className="text-sm">Invoice
        <select className={SELECT} value={value.invoiceId ?? ""} onChange={(e) => onChange({ ...value, invoiceId: e.target.value || null })}>
          <option value="">None</option>
          {options.invoices.map((i) => <option key={i.id} value={i.id}>{[i.invoice_ref, i.customer].filter(Boolean).join(" · ") || "Invoice"}</option>)}
        </select>
      </label>
      <label className="text-sm">Delivery note
        <select className={SELECT} value={value.deliveryNoteId ?? ""} onChange={(e) => onChange({ ...value, deliveryNoteId: e.target.value || null })}>
          <option value="">None</option>
          {options.deliveryNotes.map((d) => <option key={d.id} value={d.id}>{[d.dn_number, d.customer].filter(Boolean).join(" · ") || "Delivery note"}</option>)}
        </select>
      </label>
    </div>
  );
}

/** Quantity affected (0 or more, blank for "not given") and whether the customer wants to return the parts. */
export function QtyReturnFields({ value, onChange }: { value: { qty: string; returnWanted: boolean }; onChange: (next: { qty: string; returnWanted: boolean }) => void }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm">Quantity affected
        <Input inputMode="decimal" value={value.qty} placeholder="Not given" onChange={(e) => onChange({ ...value, qty: e.target.value })} />
      </label>
      <label className="flex min-h-11 items-center gap-2 self-end text-sm">
        <input type="checkbox" className="size-4" checked={value.returnWanted} onChange={(e) => onChange({ ...value, returnWanted: e.target.checked })} />
        The customer wants to return them
      </label>
    </div>
  );
}

export function ComplaintFormDialog({ draft, sourceLabel, options, onClose, onSaved }: {
  draft: ComplaintDraft | null;
  /** The inbox e-mail this draft came from, in words, or null. */
  sourceLabel: string | null;
  options: LinkOptions;
  onClose: () => void;
  onSaved: (created: Created) => void;
}) {
  const [form, setForm] = useState<ComplaintDraft | null>(draft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One request id per opened form: a second Save (or a retry after a lost answer) returns the same complaint.
  const requestKey = useRef("");
  useEffect(() => { setForm(draft); setError(null); requestKey.current = newRequestId(); }, [draft]);

  async function save() {
    if (!form || !supabase || saving) return;
    const problem = complaintProblem(form);
    if (problem) return setError(problem);
    if (!requestKey.current) requestKey.current = newRequestId();
    setSaving(true);
    setError(null);
    try {
      onSaved(await addComplaint(supabase, form, requestKey.current));
    } catch (err) {
      setError(complaintErrorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={Boolean(form)} onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>New complaint or return</DialogTitle>
          <DialogDescription>{sourceLabel ? `From the inbox e-mail "${sourceLabel}". Check the details, then save.` : "Record what the customer reported."}</DialogDescription>
        </DialogHeader>
        {form ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">Type
                <select className={SELECT} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as ComplaintKind })}>
                  {COMPLAINT_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                </select>
              </label>
              <label className="text-sm">Customer&apos;s e-mail
                <Input type="email" value={form.customerEmail} onChange={(e) => setForm({ ...form, customerEmail: e.target.value })} />
              </label>
            </div>
            <label className="block text-sm">What happened
              <Textarea rows={6} maxLength={DESCRIPTION_MAX} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </label>
            <LinkSelects options={options} value={form} onChange={(links) => setForm({ ...form, ...links })} />
            <QtyReturnFields value={form} onChange={(next) => setForm({ ...form, ...next })} />
            {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
              <Button data-testid="complaint-save" disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Close a complaint with a note saying how it was settled (p198's close_complaint needs 3 to 1000 characters). */
export function CloseComplaintDialog({ open, busy, onClose, onConfirm }: { open: boolean; busy: boolean; onClose: () => void; onConfirm: (note: string) => void }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setNote(""); setError(null); } }, [open]);
  function confirm() {
    const problem = closeNoteProblem(note);
    if (problem) return setError(problem);
    onConfirm(note.trim());
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Close this complaint?</DialogTitle>
          <DialogDescription>Say how it was settled. Only an admin can reopen it afterwards.</DialogDescription>
        </DialogHeader>
        <label className="block text-sm">How it was settled
          <Textarea rows={4} maxLength={CLOSE_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button data-testid="complaint-close-confirm" disabled={busy} onClick={confirm}>Close complaint</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function InboxPickerDialog({ open, choices, error, onClose, onPick }: {
  open: boolean;
  choices: InboxChoice[] | null;
  error: string | null;
  onClose: () => void;
  onPick: (email: InboxChoice) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>New complaint from an inbox e-mail</DialogTitle>
          <DialogDescription>E-mails the inbox labelled as a complaint or return are listed first.</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-sm text-red-600">{error}</p>
          : !choices ? <p className="text-sm text-slate-500">Loading…</p>
          : !choices.length ? <p className="text-sm text-slate-500">No inbox e-mails yet.</p> : (
            <ul className="max-h-[60vh] space-y-2 overflow-y-auto">
              {choices.map((email) => (
                <li key={email.id} className="flex items-start justify-between gap-3 rounded-md border p-3">
                  <div className="min-w-0 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{email.subject || "(no subject)"}</span>
                      {email.kind ? <Badge variant={email.kind === "complaint" ? "default" : "secondary"}>{INBOX_KIND_LABELS[email.kind]}</Badge> : null}
                    </div>
                    <div className="text-xs text-slate-500">{[email.from_name, email.from_address].filter(Boolean).join(" · ")}{email.received_at ? ` · ${fmtDate(email.received_at)}` : ""}</div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => onPick(email)}>New complaint from this email</Button>
                </li>
              ))}
            </ul>
          )}
      </DialogContent>
    </Dialog>
  );
}
