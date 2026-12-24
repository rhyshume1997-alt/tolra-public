"use client";

/**
 * BOUNDARY (module 5, Customers): "Join duplicates": the line under a name that several saved records share, its button, and the dialog.
 * Inputs: the saved records with that name, which are archived, and whether this person may join. Outputs: one join (lib/customers/join) and
 * `onJoined`, after which the page reads its lists again.
 * Must not change: nothing is joined before a person has chosen the record to keep, given a reason and pressed Join records; an archived
 * record can't be kept; the e-mail address that comes off is named before Join records is pressed; a refusal shows inside the dialog and changes nothing; nothing is ever e-mailed.
 */
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { JOIN_REASON_MAX, type JoinClient, type SavedCustomer, defaultKeep, duplicateWords, joinCustomers, joinEmailNote, joinReasonProblem } from "@/lib/customers/join";
import { supabase } from "@/lib/supabase";

export function DuplicateNameNote({ count, canJoin }: { count: number; canJoin: boolean }) {
  return <span className="block text-xs font-normal text-amber-700" data-testid="customer-duplicate">{duplicateWords(count)}{canJoin ? null : ". Ask an admin to join them"}</span>;
}

const DETAILS: Array<[string, (customer: SavedCustomer) => string | undefined]> = [
  ["Contact", (c) => c.contactName], ["Email", (c) => c.email], ["Phone", (c) => c.phone], ["Mobile", (c) => c.mobile], ["Address", (c) => c.address], ["Notes", (c) => c.notes],
];

export function JoinCustomersDialog({ group, archived, onClose, onJoined }: { group: readonly SavedCustomer[]; archived: ReadonlySet<string>; onClose: () => void; onJoined: () => void }) {
  const [keep, setKeep] = useState(() => defaultKeep(group, archived));
  const [picked, setPicked] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const name = (group.find((customer) => customer.id === keep) ?? group[0]).name.trim();
  const others = group.filter((customer) => customer.id !== keep);
  // Two records: the other one. More: the person says which goes in now, and repeats it for the rest.
  const duplicate = !keep ? undefined : others.length === 1 ? others[0] : others.find((customer) => customer.id === picked);
  const kept = group.find((customer) => customer.id === keep);
  const emailNote = kept && duplicate ? joinEmailNote(kept, duplicate) : null;
  const recordName = (id: string) => `Record ${group.findIndex((customer) => customer.id === id) + 1}`;

  async function join() {
    if (inFlight.current || !keep || !duplicate) return;
    if (!supabase) { setRefusal("Supabase is not configured."); return; }
    inFlight.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const result = await joinCustomers(supabase as unknown as JoinClient, keep, duplicate.id, reason);
      if (!result.ok) { setRefusal(result.error); return; }
      toast.success(`${name} joined. The other record is archived as '${result.renamedTo}'.`);
      onJoined();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent onInteractOutside={(event) => event.preventDefault()} onOpenAutoFocus={(event) => { event.preventDefault(); cancel.current?.focus(); }}>
        <DialogHeader className="pr-8">
          <DialogTitle>Join {group.length === 2 ? "two" : group.length} records for {name}?</DialogTitle>
          <DialogDescription>
            The one you keep takes over the other&apos;s orders, delivery notes and chasing pause. Any detail it has blank is filled from the other.
            Details it already has are not changed. The other record is renamed &apos;{name} (joined)&apos; and archived.
            Its email address is taken off it. Quotes, jobs and invoices are not changed.
          </DialogDescription>
        </DialogHeader>
        <fieldset className="grid gap-3 sm:grid-cols-2" disabled={busy}>
          <legend className="sr-only">Which record to keep</legend>
          {group.map((customer) => {
            const isArchived = archived.has(customer.id);
            return (
              <div key={customer.id} data-testid="join-record" className={`min-w-0 space-y-2 rounded-lg border p-3 text-sm ${keep === customer.id ? "border-brand" : "border-slate-200"}`}>
                <p className="font-semibold">{recordName(customer.id)}: {customer.name.trim()}{isArchived ? <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-xs font-normal text-slate-700">Archived</span> : null}</p>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                  {DETAILS.map(([label, value]) => <div key={label} className="contents"><dt className="text-slate-500">{label}</dt><dd className="whitespace-pre-line break-words">{value(customer)?.trim() || "-"}</dd></div>)}
                </dl>
                <label className="flex min-h-11 items-center gap-2 font-medium">
                  <input type="radio" name="join_keep" className="size-4" checked={keep === customer.id} disabled={isArchived} onChange={() => { setKeep(customer.id); setPicked(""); setRefusal(null); }} />
                  {isArchived ? "Archived, so it can't be the one you keep" : "Keep this one"}
                </label>
              </div>
            );
          })}
        </fieldset>
        {keep && others.length > 1 ? (
          <label className="grid gap-1 text-xs text-slate-500">Which one to join into it now (do this again for the rest)
            <select name="join_duplicate" className="h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900" value={picked} disabled={busy} onChange={(event) => { setPicked(event.target.value); setRefusal(null); }}>
              <option value="">Choose a record...</option>
              {others.map((customer) => <option key={customer.id} value={customer.id}>{recordName(customer.id)}{customer.email ? ` (${customer.email})` : ""}</option>)}
            </select>
          </label>
        ) : null}
        {emailNote ? <p data-testid="join-email-note" aria-live="polite" className="break-words rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{emailNote}</p> : null}
        <label className="grid gap-1 text-xs text-slate-500">Why are these the same customer? (required, kept in the history)
          <Textarea name="join_reason" rows={2} maxLength={JOIN_REASON_MAX} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} placeholder="For example: typed in twice" />
        </label>
        {refusal ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{refusal}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button ref={cancel} variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          {/* A second click of a double click (detail 2) never joins: the first one may have been meant for something else. */}
          <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={busy || !duplicate || Boolean(joinReasonProblem(reason))} onClick={(event) => { if (event.detail < 2) void join(); }}>{busy ? "Joining..." : "Join records"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
