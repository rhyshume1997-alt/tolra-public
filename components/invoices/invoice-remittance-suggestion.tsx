"use client";

/**
 * BOUNDARY (Module: Invoices; Track D, plan PR 15 + addendum g): "Record payment on INV-0001?" from a customer's remittance e-mail.
 * Inputs: the invoice being viewed, the page's loaded invoices (so every invoice in one remittance gets its own line), and `onRecord`,
 * which the Invoices page wires to its own openPayment: today's Record payment box, starting at the invoice's balance due.
 * Output: the banner (one line per invoice the remittance names; UNSURE "Possible remittance from <sender> mentioning INV-0001 – check"
 * when the sender isn't the invoice's customer), and RemittanceAmountHint, which shows the e-mail's figures beside the amount field in
 * that box, as information only: no figure is ever claimed to be the amount paid or to match the balance.
 * Shows only when the company switch `inbox-flow:on` is on (off by default), for admin and office, on an issued invoice with a
 * balance. Reads only (lib/remittance-load).
 * Must not change: nothing here records, links or writes. A button only opens the box; the person checks it and clicks Save payment.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Mail } from "lucide-react";

import { Button } from "@/components/ui/button";
import { fmtDate } from "@/lib/dates";
import { INBOX_FLOW_SWITCH } from "@/lib/inbox-flow-switch";
import { gbp } from "@/lib/money";
import { loadInvoiceRemittances, loadRecordedPayments } from "@/lib/remittance-load";
import { type LiveRemittanceLine, type RecordedPayment, type RemittanceSuggestion, liveRemittanceLine, remittanceQuestion, remittanceUnsureHeadline } from "@/lib/remittance-match";
import { supabase } from "@/lib/supabase";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

/** What the Invoices page's rows give (InvoiceRow): only these fields are read. */
export type RemittancePageInvoice = { id?: string; reference: string; customer: string; rawStatus: string; balance: number; date?: string; unnumbered?: boolean };

const money = (value: number) => gbp(value, 2);

// The e-mail's figures for the invoice whose Record payment box was opened from the banner. Cleared when the box closes.
type Hint = { invoiceId: string; receivedAt: string | null; mentions: number[] };
let hint: Hint | null = null;
const listeners = new Set<() => void>();
function setHint(next: Hint | null) {
  hint = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * In the Record payment box, beside the amount (which starts at the balance due): "Remittance email of 03/12/2026 mentions £350.00,
 * £100.00. The amount starts at the balance due: change it to what was paid." Information only, never a claim about which was paid.
 */
export function RemittanceAmountHint({ invoiceId }: { invoiceId: string | null | undefined }) {
  const current = useSyncExternalStore(subscribe, () => hint, () => null);
  useEffect(() => () => setHint(null), []);
  if (!current || !invoiceId || current.invoiceId !== invoiceId) return null;
  return <RemittanceHintText hint={current} />;
}

export function RemittanceHintText({ hint: h }: { hint: Hint }) {
  const when = h.receivedAt ? ` of ${fmtDate(h.receivedAt)}` : "";
  return (
    <p data-testid="remittance-amount-hint" className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
      {h.mentions.length ? `Remittance email${when} mentions ${h.mentions.map(money).join(", ")}.` : `The remittance email${when} gives no figure for this invoice.`}
      {" The amount starts at the balance due: change it to what was paid, checked against the bank."}
    </p>
  );
}

export function InvoiceRemittanceSuggestion<T extends RemittancePageInvoice>({ invoice, invoices, onRecord, disabled }: { invoice: T; invoices: readonly T[]; onRecord: (invoice: T) => void; disabled?: boolean }) {
  const on = useCompanyUiSwitch(INBOX_FLOW_SWITCH);
  const { activeRole } = useUser();
  const status = invoice.rawStatus.trim().toLowerCase();
  const allowed = on && (activeRole === "admin" || activeRole === "office") && Boolean(invoice.id) && !invoice.unnumbered && status !== "draft" && invoice.balance > 0;
  const [found, setFound] = useState<RemittanceSuggestion[]>([]);
  // The payments already on the named invoices: "loading" until the first answer, null when they couldn't be read.
  const [payments, setPayments] = useState<RecordedPayment[] | null | "loading">("loading");

  useEffect(() => {
    setFound([]);
    if (!allowed || !invoice.id || !supabase) return;
    let live = true;
    const list = invoices.filter((i) => i.id && !i.unnumbered).map((i) => ({ id: i.id!, ref: i.reference, customer: i.customer, status: i.rawStatus, balance: i.balance }));
    void loadInvoiceRemittances(supabase, { id: invoice.id, ref: invoice.reference, issuedOn: invoice.date ?? null }, list).then((s) => { if (live) setFound(s); });
    return () => { live = false; };
    // The page's list changes on every payment: reload only for another invoice or when it is switched on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, invoice.id, invoice.reference]);

  // The payments already on the invoices this remittance names, read again whenever one of their balances changes (a payment was
  // just recorded), so a payment recorded from this e-mail is not offered a second time.
  const named = (found[0]?.lines ?? []).map((l) => l.invoiceId).filter((id): id is string => Boolean(id));
  const balanceKey = named.map((id) => `${id}:${invoices.find((i) => i.id === id)?.balance ?? ""}`).join("|");
  useEffect(() => {
    setPayments("loading");
    if (!balanceKey || !supabase) return;
    let live = true;
    void loadRecordedPayments(supabase, balanceKey.split("|").map((k) => k.split(":")[0])).then((p) => { if (live) setPayments(p); });
    return () => { live = false; };
  }, [balanceKey]);

  if (!allowed || !found.length) return null;
  const record = (line: LiveRemittanceLine, s: RemittanceSuggestion) => {
    const row = invoices.find((i) => i.id === line.invoiceId);
    if (!row || !line.canRecord) return;
    setHint({ invoiceId: row.id!, receivedAt: s.receivedAt, mentions: line.mentions });
    onRecord(row);
  };
  return <InvoiceRemittanceView suggestion={found[0]} currentId={invoice.id!} balances={new Map(invoices.map((i) => [i.id ?? "", i.balance]))} payments={payments} onRecord={record} disabled={disabled} />;
}

/**
 * The banner (no state): exported so it can be rendered in unit tests. `balances` are the page's live balances and `payments` those
 * already on the named invoices: each line is worked out again from them (lib/remittance-match liveRemittanceLine). While they are
 * still being read ("loading") no button is offered; when they couldn't be read (null) the buttons stay, with a warning.
 */
export function InvoiceRemittanceView({ suggestion, currentId, balances, payments = [], onRecord, disabled }: {
  suggestion: RemittanceSuggestion; currentId: string; balances: ReadonlyMap<string, number>; payments?: readonly RecordedPayment[] | null | "loading";
  onRecord: (line: LiveRemittanceLine, s: RemittanceSuggestion) => void; disabled?: boolean;
}) {
  const lines = [...suggestion.lines]
    .sort((a, b) => (a.invoiceId === currentId ? -1 : b.invoiceId === currentId ? 1 : 0))
    .map((line) => liveRemittanceLine(line, suggestion, line.invoiceId ? balances.get(line.invoiceId) : null, Array.isArray(payments) ? payments : []));
  const checking = payments === "loading";
  // From an address we don't hold for this invoice's customer (a payments bureau, a bank), or saying the money isn't paid yet
  // ("Unpaid", "scheduled for 12/12"): UNSURE, same button, no claim.
  const unsure = !(lines.find((l) => l.invoiceId === currentId) ?? lines[0])?.senderKnown || suggestion.notYetPaid;
  const when = suggestion.receivedAt ? ` (email of ${fmtDate(suggestion.receivedAt)})` : "";
  return (
    <div data-testid={unsure ? "invoice-remittance-unsure" : "invoice-remittance-suggestion"} className={`space-y-2 rounded-lg border px-3 py-2 text-sm ${unsure ? "border-amber-200 bg-amber-50 text-amber-950" : "border-green-200 bg-green-50 text-green-950"}`}>
      <p className="font-semibold">
        {unsure ? `${remittanceUnsureHeadline(suggestion)}${when}` : `Looks like a remittance${when}${lines.length > 1 ? `: it names ${lines.length} invoices` : ""}.`}
      </p>
      <ul className="space-y-2">
        {lines.map((line) => (
          <li key={line.ref} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {line.canRecord && !checking ? (
              <Button size="sm" className="bg-green-600 text-white hover:bg-green-700" disabled={disabled} onClick={() => onRecord(line, suggestion)}>{remittanceQuestion(line.ref)}</Button>
            ) : <span className="font-mono font-semibold">{line.ref}</span>}
            <span className="text-xs text-slate-700">
              {line.mentions.length ? `Email mentions ${line.mentions.map(money).join(", ")}` : "No figure in the email"}
              {line.balance !== null ? ` · balance due ${money(line.balance)}` : ""}
              {line.alreadyRecorded ? ` · already recorded on ${fmtDate(line.alreadyRecorded.createdAt)} (${money(line.alreadyRecorded.amount)}${line.alreadyRecorded.paidOn ? ` paid ${fmtDate(line.alreadyRecorded.paidOn)}` : ""}), is it this one? If not, use Record payment on the invoice.` : ""}
              {line.canRecord && line.otherRecorded.length ? ` · ${money(line.otherRecorded[0].amount)}${line.otherRecorded[0].paidOn ? ` paid ${fmtDate(line.otherRecorded[0].paidOn)}` : ""} is already on this invoice: check it isn't this payment` : ""}
              {line.state === "paid" ? " · already paid" : line.state === "closed" ? " · not open for payment" : line.state === "unknown" ? " · not one of our invoices on this list" : ""}
              {line.state === "open" && !line.senderKnown && !unsure ? " · from an address we don't hold for this customer: check" : ""}
            </span>
          </li>
        ))}
      </ul>
      {suggestion.notYetPaid ? <p data-testid="remittance-not-yet-paid" className="text-xs font-medium text-amber-800">The email says unpaid, scheduled or not paid yet: check the money has arrived in the bank before recording.</p> : null}
      {checking ? <p className="text-xs text-slate-600">Checking the payments already recorded…</p> : null}
      {payments === null ? <p data-testid="remittance-payments-unchecked" className="text-xs font-medium text-amber-800">Couldn&rsquo;t check the payments already recorded: check the invoice&rsquo;s payments before recording.</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Link className="inline-flex items-center gap-1 text-xs font-semibold underline" href={`/rfq?email=${encodeURIComponent(suggestion.emailId)}`}><Mail className="size-3.5" /> Open email</Link>
        <span className="text-xs text-slate-600">The amount starts at the balance due. Nothing is recorded until you check it and click Save payment.</span>
      </div>
    </div>
  );
}
