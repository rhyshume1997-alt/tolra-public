"use client";

/**
 * The Inbox's "Rules" dialog (module 6, Business Inbox; admin and office only, because the Inbox page is). Lists every company rule with what it
 * has hidden or relabelled so far, adds a rule, deletes a rule, and runs "Apply to existing" when the person chooses.
 * Inputs: the signed-in session (the browser client), whether p200 is applied. Outputs: rule changes through p200's functions only (inbox-business.ts);
 * onChanged after a change that can alter the list.
 * Must not change: a rule never hides unsure, unlabelled, bounce, supplier or known-customer mail, mail that answers one we sent, or mail a person
 * restored (the database enforces it; the text below says so); deleting a rule leaves what it already did (the dialog says so); nothing here
 * touches the mailbox. Without p200 the dialog says it needs the database update and offers nothing else.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  addInboxRule, applyInboxRules, deleteInboxRule, describeEffect, describeRule, loadInboxRules, P200_NEEDED, RULE_MATCH_LABELS, RULE_MATCH_TYPES, ruleDraftProblem,
  type InboxRule, type RuleDraft, type RuleEffect, type RuleMatchType,
} from "@/lib/integrations/microsoft/inbox-business";
import { INBOX_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";
import { inboxLabel } from "@/lib/integrations/microsoft/inbox-list";
import { supabase } from "@/lib/supabase";

const select = "min-h-11 w-full min-w-0 rounded-lg border border-input bg-surface px-3 text-base text-ink sm:min-h-10 sm:text-sm";
const EMPTY: RuleDraft = { matchType: "domain", matchValue: "", action: "hide", kind: null };

export function InboxRulesDialog({ open, onOpenChange, onChanged }: { open: boolean; onOpenChange: (open: boolean) => void; onChanged: () => void }) {
  const [state, setState] = useState<"loading" | "ready" | "needs_update" | "error">("loading");
  const [rules, setRules] = useState<InboxRule[]>([]);
  const [effects, setEffects] = useState<Map<string, RuleEffect>>(new Map());
  const [draft, setDraft] = useState<RuleDraft>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const read = useCallback(async () => {
    if (!supabase) return;
    setState("loading");
    const r = await loadInboxRules(supabase);
    if (!r.ok) return setState(r.reason === "needs_update" ? "needs_update" : "error");
    setRules(r.rules);
    setEffects(r.effects);
    setState("ready");
  }, []);
  useEffect(() => { if (open) void read(); }, [open, read]);

  async function add() {
    if (!supabase || busy) return;
    const p = ruleDraftProblem(draft);
    setProblem(p);
    if (p) return;
    setBusy(true);
    try {
      const r = await addInboxRule(supabase, draft);
      if (!r.ok) return void setProblem(r.message);
      toast.success(r.data.created === false ? "That rule already exists." : "Rule added. It applies to new mail. Use Apply to existing to run it on mail already here.");
      setDraft({ ...EMPTY, matchType: draft.matchType });
      await read();
    } finally {
      setBusy(false);
    }
  }
  async function remove(rule: InboxRule) {
    if (!supabase || busy) return;
    setBusy(true);
    try {
      const r = await deleteInboxRule(supabase, rule.id);
      if (!r.ok) return void toast.error(r.message);
      toast.success("Rule deleted. E-mails it already hid or relabelled stay as they are.");
      await read();
      onChanged();
    } finally {
      setBusy(false);
    }
  }
  async function applyAll() {
    if (!supabase || busy) return;
    setBusy(true);
    try {
      const r = await applyInboxRules(supabase);
      setConfirmApply(false);
      if (!r.ok) return void toast.error(r.message);
      toast.success(`Applied: ${r.hidden} hidden, ${r.relabelled} relabelled.`);
      await read();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Inbox rules</DialogTitle>
          <DialogDescription>Rules tidy the Business inbox. They only change what Tolra shows; nothing is moved, deleted or flagged in Outlook.</DialogDescription>
        </DialogHeader>
        {state === "needs_update" ? <p className="text-sm text-slate-600">{P200_NEEDED}</p>
          : state === "error" ? <p className="text-sm text-slate-600">The rules can&apos;t be read right now.</p>
          : state === "loading" ? <p className="text-sm text-slate-500">Loading the rules…</p> : (
            <div className="min-w-0 space-y-5">
              <ul className="space-y-2" aria-label="Rules">
                {rules.length === 0 ? <li className="text-sm text-slate-500">No rules yet.</li> : rules.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium text-slate-900">{describeRule(r, inboxLabel)}</p>
                      <p className="text-xs text-slate-500">{describeEffect(r, effects.get(r.id))}</p>
                    </div>
                    <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy} aria-label={`Delete rule: ${describeRule(r, inboxLabel)}`} onClick={() => void remove(r)}>Delete</Button>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-slate-500">Deleting a rule deletes only the rule. Mail it already hid or relabelled stays as it is; restore or relabel it by hand.</p>

              <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void add(); }} aria-label="Add a rule">
                <label className="grid gap-1 text-sm font-medium text-slate-700">Match
                  <select className={select} value={draft.matchType} onChange={(e) => setDraft({ ...draft, matchType: e.target.value as RuleMatchType })}>
                    {RULE_MATCH_TYPES.map((t) => <option key={t} value={t}>{RULE_MATCH_LABELS[t]}</option>)}
                  </select>
                </label>
                <label className="grid gap-1 text-sm font-medium text-slate-700">Text
                  <Input className="max-sm:min-h-11!" value={draft.matchValue} maxLength={200} onChange={(e) => setDraft({ ...draft, matchValue: e.target.value })}
                    placeholder={draft.matchType === "sender" ? "alerts@example.com" : draft.matchType === "domain" ? "example.com" : draft.matchType === "sender_pattern" ? "noreply" : "weekly digest"} />
                </label>
                <label className="grid gap-1 text-sm font-medium text-slate-700">Then
                  <select className={select} value={draft.action === "hide" ? "hide" : `kind:${draft.kind ?? ""}`}
                    onChange={(e) => setDraft(e.target.value === "hide" ? { ...draft, action: "hide", kind: null } : { ...draft, action: "set_kind", kind: (e.target.value.slice(5) || null) as RuleDraft["kind"] })}>
                    <option value="hide">Hide from the Business inbox</option>
                    <option value="kind:">Set the label to…</option>
                    {INBOX_KINDS.map((k) => <option key={k} value={`kind:${k}`}>{`Set the label to ${inboxLabel(k)}`}</option>)}
                  </select>
                </label>
                <div className="flex items-end"><Button type="submit" className="min-h-11 w-full sm:min-h-10 sm:w-auto" disabled={busy}>Add rule</Button></div>
                {problem ? <p role="alert" className="text-sm text-red-700 sm:col-span-2">{problem}</p> : null}
              </form>
              <p className="text-xs text-slate-500">A rule never hides unsure or unlabelled mail, delivery failures, supplier mail, mail from a known customer, replies to e-mails we sent, or mail you restored.</p>

              <div className="space-y-2 border-t border-slate-200 pt-4">
                <p className="text-sm text-slate-700">New mail is checked against the rules as it arrives. To run them on mail already stored:</p>
                {confirmApply ? (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" className="min-h-11 sm:min-h-9" disabled={busy} onClick={() => void applyAll()}>Yes, apply to all stored e-mails</Button>
                    <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy} onClick={() => setConfirmApply(false)}>Cancel</Button>
                  </div>
                ) : <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" disabled={busy || rules.length === 0} onClick={() => setConfirmApply(true)}>Apply to existing…</Button>}
              </div>
            </div>
          )}
      </DialogContent>
    </Dialog>
  );
}
