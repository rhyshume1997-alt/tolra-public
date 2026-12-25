"use client";

/**
 * The RFQ card's customer line (plan "email to invoice", PR 3), with the company switch inbox-flow:on only.
 * INPUTS: the RFQ (its sender name and e-mail); the company's saved customers (archived left out), read once by the hook.
 * OUTPUTS: "Acme Ltd (matched by email)" / "(matched by name)"; a domain or shared-address suggestion with a Use button (never used
 * until clicked); or Create customer (a dialog: name prefilled, the RFQ's e-mail, Save). The Quote link then opens the quote with that
 * customer (lib/rfq-intake/customer-match rfqQuoteHref).
 * MUST NOT CHANGE: a suggestion is never used without a click; nothing is written except the customer a person saves; off with the switch.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ReadyLink } from "@/components/ui/ready-link";
import { type CustomerRecord, fetchPickerCustomers, newCustomerDraft, saveCustomer } from "@/lib/customers";
import { customerNameProblem } from "@/lib/customers/join";
import { friendlyError } from "@/lib/friendly-error";
import { type CustomerMatch, matchRfqCustomer, quoteCustomerName, rfqQuoteHref, suggestionChoices } from "@/lib/rfq-intake/customer-match";

type MatchRfq = { id: string; customer: string; email: string };

export type RfqCustomerMatches = {
  enabled: boolean;
  /** null while loading, or when the customers couldn't be read (then nothing is matched or offered). */
  customers: CustomerRecord[] | null;
  /** The customers are still being read: Quote waits (a click then would open with the RFQ's name instead of the match). */
  loading: boolean;
  matchFor: (rfq: MatchRfq) => CustomerMatch | null;
  chosen: (rfqId: string) => string | undefined;
  choose: (rfqId: string, name: string | null) => void;
  quoteHref: (rfq: MatchRfq) => string;
  reload: () => Promise<void>;
};

/** The saved customers and the per-RFQ choices. Off (no read, plain /quotes?rfq= links) unless `enabled`. */
export function useRfqCustomerMatches(enabled: boolean): RfqCustomerMatches {
  const [customers, setCustomers] = useState<CustomerRecord[] | null>(null);
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [failed, setFailed] = useState(false);
  const reload = useCallback(async () => {
    try {
      setCustomers(await fetchPickerCustomers());
      setFailed(false);
    } catch (err) {
      console.error(err);
      setCustomers(null);
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);
  return useMemo(() => {
    // Each RFQ is matched once against these customers, however often its card is drawn. Read again, they are matched again.
    const found = new Map<string, CustomerMatch>();
    const matchFor = (rfq: MatchRfq) => {
      if (!enabled || !customers) return null;
      const key = JSON.stringify([rfq.id, rfq.customer, rfq.email]);
      const match = found.get(key) ?? matchRfqCustomer(customers, rfq);
      found.set(key, match);
      return match;
    };
    return {
      enabled,
      customers,
      loading: enabled && customers === null && !failed,
      matchFor,
      chosen: (rfqId) => picked.get(rfqId),
      choose: (rfqId, name) => setPicked((old) => {
        const next = new Map(old);
        if (name) next.set(rfqId, name); else next.delete(rfqId);
        return next;
      }),
      quoteHref: (rfq) => {
        const match = matchFor(rfq);
        return rfqQuoteHref(rfq.id, match ? quoteCustomerName(match, picked.get(rfq.id), rfq.customer) : null, rfq.customer);
      },
      reload,
    };
  }, [enabled, customers, failed, picked, reload]);
}

/** The RFQ's Quote button: with the switch on it waits until the customers have been read (a read that failed doesn't block it). */
export function RfqQuoteButton({ rfq, matches, label = "Quote", className }: { rfq: MatchRfq; matches: RfqCustomerMatches; label?: string; className?: string }) {
  if (matches.loading) return <Button type="button" disabled className={className} title="Checking the saved customers...">{label}</Button>;
  return <Button asChild className={className}><ReadyLink href={matches.quoteHref(rfq)}>{label}</ReadyLink></Button>;
}

export function RfqCustomerMatch({ rfq, matches }: { rfq: MatchRfq; matches: RfqCustomerMatches }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const match = matches.matchFor(rfq);
  if (!match) return null;
  const chosen = matches.chosen(rfq.id);

  async function create() {
    setSaving(true);
    try {
      const taken = await customerNameProblem(name);
      if (taken) { toast.error(taken); return; }
      const saved = await saveCustomer({ ...newCustomerDraft(name.trim()), email: rfq.email.trim() });
      toast.success(`${saved.name} added to customers`);
      setCreating(false);
      matches.choose(rfq.id, saved.name);
      await matches.reload();
    } catch (err) {
      toast.error(friendlyError(err, "Couldn't add the customer. Try again."));
    } finally {
      setSaving(false);
    }
  }

  const createButton = (
    <Button type="button" size="sm" variant="outline" className="ml-1 h-7" onClick={() => { setName(rfq.customer); setCreating(true); }}>Create customer</Button>
  );
  let line: React.ReactNode;
  if (chosen) {
    line = <><strong className="font-semibold text-slate-800">{chosen}</strong> (chosen) <button type="button" className="underline" onClick={() => matches.choose(rfq.id, null)}>Undo</button></>;
  } else if (match.kind === "email" || match.kind === "name") {
    line = <><strong className="font-semibold text-slate-800">{match.customer.name}</strong> (matched by {match.kind})</>;
  } else if (match.kind === "suggest") {
    const choices = suggestionChoices(match.customers);
    line = (
      <>
        {match.reason === "domain" ? `Same company (@${match.domain})?` : match.reason === "name" ? "More than one customer has this name:" : "More than one customer has this address:"}{" "}
        {choices.map((choice, i) => choice.pick ? (
          <Button key={choice.key} type="button" size="sm" variant="outline" className="ml-1 h-7" title={choice.detail || undefined} onClick={() => matches.choose(rfq.id, choice.name)}>Use {choice.name}</Button>
        ) : (
          <span key={choice.key}>{i ? ", " : ""}<strong className="font-semibold text-slate-700">{choice.name}</strong>{choice.detail ? ` (${choice.detail})` : ""}</span>
        ))}
        {choices.some((choice) => !choice.pick) ? " Same name: pick the right one in the quote." : null}
        {match.reason === "domain" ? createButton : null}
      </>
    );
  } else {
    line = <>Not a saved customer. {createButton}</>;
  }

  return (
    <>
      <p data-testid="customer-match" data-match={chosen ? "chosen" : match.kind} className="mt-2 text-xs text-slate-500">Customer: {line}</p>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create customer</DialogTitle>
            <DialogDescription>Saved to Customers with this RFQ&apos;s e-mail{rfq.email ? ` (${rfq.email})` : ""}. Use the company name, not the sender&apos;s.</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void create(); }}>
            <Input aria-label="Customer name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={200} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCreating(false)}>Cancel</Button>
              <Button type="submit" disabled={saving || !name.trim()}>{saving ? "Saving..." : "Save customer"}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
