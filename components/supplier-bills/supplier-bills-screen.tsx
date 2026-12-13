"use client";

/**
 * Supplier bills screen (Track F, proposal p193), route /purchase-orders/bills. Shown only while the company has Supplier bills switched on and
 * the person is admin or office. Lists bills and credit notes; opens one to Approve for payment (admin or office; Approve anyway
 * with a reason when a blocking match flag shows; a bill on a PO with no lines also needs the "Approve without line match" tick, with the PO's
 * value against the bill shown), Reject or Void; New bill / New credit note; and the supplier statement check (nothing saved).
 * "Approved" only marks the bill for whoever pays: nothing here pays, posts, sends or talks to Xero.
 *
 * Inputs: the query ?po=<id> (start a bill on that PO), ?email=&attachment= (Track A / Track C ids). Outputs: guarded database calls only
 * (lib/supplier-bills/store.ts). A missing database update shows "not available yet" and changes nothing.
 * Must not change: every approval, rejection and void is a person's press; the flags shown on an existing bill are the database's.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { BillForm } from "@/components/supplier-bills/bill-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fmtDate } from "@/lib/dates";
import { BILL_HINTS, type SupplierBill, checkStatement } from "@/lib/supplier-bills/bills";
import { type BillKind, FLAG_LABELS, type MatchFlag, needsReason, poComparison } from "@/lib/supplier-bills/match";
import { type MatchContext, type PoChoice, approveBill, loadBills, loadMatchContext, loadPoChoices, rejectBill, voidBill, voidBillWithCredits } from "@/lib/supplier-bills/store";
import { supabase } from "@/lib/supabase";
import type { Db } from "@/lib/supplier-side/db";
import { inboxLinkFromQuery } from "@/lib/supplier-side/email-link";
import { SUPPLIER_BILLS_ON_MARKER, canUseSupplierSide } from "@/lib/supplier-side/switches";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

export function SupplierBillsScreen() {
  const on = useCompanyUiSwitch(SUPPLIER_BILLS_ON_MARKER);
  const { activeRole } = useUser();
  if (!canUseSupplierSide(activeRole)) return <p className="p-4">Supplier bills are for admin and office staff.</p>;
  if (!on) return <p className="p-4">Supplier bills is switched off for your company. An admin can switch it on in Settings, under Supplier and quality.</p>;
  if (!supabase) return <p className="p-4">Supplier bills need a connection.</p>;
  return <BillsBody db={supabase as unknown as Db} />;
}

const label = (flag: string) => FLAG_LABELS[flag as MatchFlag] ?? flag;

function BillsBody({ db }: { db: Db }) {
  const [state, setState] = useState<"loading" | "ready" | "error" | "unavailable">("loading");
  const [bills, setBills] = useState<SupplierBill[]>([]);
  const [poChoices, setPoChoices] = useState<PoChoice[]>([]);
  const [view, setView] = useState<{ mode: "list" } | { mode: "new"; kind: BillKind } | { mode: "bill"; id: string } | { mode: "statement" }>({ mode: "list" });
  const link = useMemo(() => inboxLinkFromQuery(typeof window === "undefined" ? "" : window.location.search), []);

  // A refresh keeps the screen as it is (an open bill stays open, with its reason box); only the first read shows "Loading".
  const load = useCallback(async () => {
    setState((s) => (s === "ready" ? s : "loading"));
    const [loaded, pos] = await Promise.all([loadBills(db, { all: true }), loadPoChoices(db)]);
    if (loaded.status !== "ready") return setState(loaded.status);
    setBills(loaded.value);
    setPoChoices(pos.status === "ready" ? pos.value : []);
    setState("ready");
  }, [db]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (link.purchaseOrderId || link.inboundEmailId) setView({ mode: "new", kind: "bill" }); }, [link]);

  const poRef = (id: string | null) => (id ? poChoices.find((p) => p.id === id)?.ref ?? "PO" : "");
  const open = view.mode === "bill" ? bills.find((b) => b.id === view.id) ?? null : null;
  const openLiveCredits = open && open.kind === "bill" ? bills.filter((c) => c.creditsBillId === open.id && c.status !== "void") : [];

  return (
    <div className="space-y-4 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Supplier bills</h1>
        <Button variant="outline" onClick={() => setView({ mode: "list" })}>All bills</Button>
        <Button variant="outline" onClick={() => setView({ mode: "statement" })}>Statement check</Button>
        <Button variant="outline" onClick={() => setView({ mode: "new", kind: "credit" })}>New credit note</Button>
        <Button className="bg-brand text-brand-ink" onClick={() => setView({ mode: "new", kind: "bill" })}>New bill</Button>
      </div>
      <p className="text-slate-600">Approving marks a bill for payment. Nothing here pays a supplier or sends anything to Xero. <Link className="underline" href="/purchase-orders">Purchase orders</Link></p>
      {state === "loading" ? <p className="text-slate-500">Loading bills…</p> : null}
      {state === "unavailable" ? <p role="status">Supplier bills isn&apos;t available yet: the database update hasn&apos;t been applied.</p> : null}
      {state === "error" ? <p role="alert" className="text-red-700">Supplier bills can&apos;t be read right now. <Button variant="link" className="h-auto p-0" onClick={() => void load()}>Retry</Button></p> : null}
      {state === "ready" && view.mode === "new" ? (
        <BillForm db={db} kind={view.kind} poChoices={poChoices} bills={bills} startPoId={link.purchaseOrderId} inboundEmailId={link.inboundEmailId}
          graphAttachmentId={link.graphAttachmentId} onCancel={() => setView({ mode: "list" })}
          onSaved={(id) => { void load().then(() => setView({ mode: "bill", id })); }} />
      ) : null}
      {state === "ready" && view.mode === "statement" ? <StatementCheck bills={bills} /> : null}
      {state === "ready" && open ? <BillDetail db={db} bill={open} liveCredits={openLiveCredits} poRef={poRef(open.purchaseOrderId)} onChanged={load} /> : null}
      {state === "ready" && view.mode === "list" ? (
        bills.length ? (
          <table className="w-full text-left">
            <thead><tr className="text-slate-500"><th>Date</th><th>Supplier</th><th>Ref</th><th>Kind</th><th>PO</th><th>Total £</th><th>Status</th><th>Match</th></tr></thead>
            <tbody>
              {[...bills].reverse().map((b) => (
                <tr key={b.id} data-testid="supplier-bill-row" className="cursor-pointer border-t hover:bg-slate-50" onClick={() => setView({ mode: "bill", id: b.id })}>
                  <td className="py-1">{fmtDate(b.billDate)}</td><td>{b.supplierName}</td><td>{b.supplierRef}</td><td>{b.kind === "bill" ? "Bill" : "Credit"}</td>
                  <td>{poRef(b.purchaseOrderId)}</td><td>{b.total}</td><td>{b.status}</td>
                  <td className={needsReason(b.matchFlags) ? "text-amber-800" : "text-slate-500"}>{b.matchFlags.length ? b.matchFlags.map(label).join(", ") : "OK"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="text-slate-600">No supplier bills yet. Press New bill to enter one.</p>
      ) : null}
    </div>
  );
}

function BillDetail({ db, bill, liveCredits, poRef, onChanged }: { db: Db; bill: SupplierBill; liveCredits: SupplierBill[]; poRef: string; onChanged: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [action, setAction] = useState<"approve" | "reject" | "void" | null>(null);
  const [confirmWithCredits, setConfirmWithCredits] = useState(false);
  const [busy, setBusy] = useState(false);
  const [withoutLineMatch, setWithoutLineMatch] = useState(false);
  const [context, setContext] = useState<MatchContext | null>(null);
  // The flags can change between entering and approving (another bill approved, a receipt voided): when the database asks for a reason,
  // the reason box opens, so approving is never a dead end.
  const [askReason, setAskReason] = useState(false);
  useEffect(() => { setAskReason(false); setConfirmWithCredits(false); }, [bill.id]);
  const blocking = needsReason(bill.matchFlags) || askReason;
  const lineless = bill.matchFlags.includes("no_line_match");

  // The PO against this bill, read again now (approved bills less credit notes, this bill left out), for the "without line match" tick.
  useEffect(() => {
    setWithoutLineMatch(false);
    if (!lineless || !bill.purchaseOrderId || bill.status !== "entered") return void setContext(null);
    let live = true;
    void loadMatchContext(db, bill.purchaseOrderId, bill.id).then((loaded) => { if (live) setContext(loaded.status === "ready" ? loaded.value : null); });
    return () => { live = false; };
  }, [db, bill.id, bill.purchaseOrderId, bill.status, lineless]);
  const comparison = context ? poComparison(context.items, context.vatEnabled, context.billedValuePence, bill.net, context.totalValue) : null;

  async function run(kind: "approve" | "reject" | "void" | "void_with_credits") {
    setBusy(true);
    const result = kind === "approve" ? await approveBill(db, bill.id, blocking ? reason : null, lineless && withoutLineMatch)
      : kind === "reject" ? await rejectBill(db, bill.id, reason)
      : kind === "void_with_credits" ? await voidBillWithCredits(db, bill.id, reason)
      : await voidBill(db, bill.id, reason);
    setBusy(false);
    if (!result.ok) {
      toast.error(result.message);
      // The database asks for a reason (the match got worse since entry; its refusal changed nothing): open the reason box and stay here,
      // so the next press sends a reason. Any other refusal re-reads the bills.
      if (kind === "approve" && result.message === BILL_HINTS.needs_reason) {
        setAskReason(true);
        setAction("approve");
        return;
      }
      // A bill refused with has_credits can be voided together with its live credit notes after an explicit confirmation showing how many go too.
      if (kind === "void" && bill.kind === "bill" && result.message === BILL_HINTS.has_credits) {
        await onChanged();
        setConfirmWithCredits(true);
        return;
      }
      if (kind === "approve") await onChanged();
      return;
    }
    const creditCount = liveCredits.length;
    toast.success(
      kind === "approve" ? `${bill.supplierRef} approved for payment`
        : kind === "reject" ? `${bill.supplierRef} rejected`
        : kind === "void_with_credits" ? `${bill.supplierRef} and ${creditCount} credit note${creditCount === 1 ? "" : "s"} voided`
        : `${bill.supplierRef} voided`,
    );
    setAction(null);
    setConfirmWithCredits(false);
    setReason("");
    await onChanged();
  }

  return (
    <section data-testid="supplier-bill-detail" className="space-y-2 rounded-lg border p-3">
      <h2 className="font-semibold">{bill.kind === "bill" ? "Bill" : "Credit note"} {bill.supplierRef} from {bill.supplierName}</h2>
      <p>Dated {fmtDate(bill.billDate)}{bill.dueDate ? `, due ${fmtDate(bill.dueDate)}` : ""}{poRef ? `, against ${poRef}` : ", no purchase order"}. Status: <strong>{bill.status}</strong>.</p>
      <p>Net £{bill.net}, VAT £{bill.vat}, total £{bill.total}.</p>
      {bill.lines.length ? (
        <table className="w-full text-left">
          <thead><tr className="text-slate-500"><th>PO line</th><th>Description</th><th>Qty</th><th>Unit price</th><th>Net £</th></tr></thead>
          <tbody>{bill.lines.map((l) => <tr key={l.id} className="border-t"><td>{l.poLineIndex === null ? "-" : l.poLineIndex + 1}</td><td>{l.description}</td><td>{l.qty}</td><td>{l.unitPrice}</td><td>{l.net}</td></tr>)}</tbody>
        </table>
      ) : null}
      {bill.matchFlags.length ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2"><p className="font-medium">Match when entered</p><ul className="list-disc pl-5">{bill.matchFlags.map((f) => <li key={f}>{label(f)}</li>)}</ul></div>
      ) : <p className="text-green-700">Match when entered: no flags.</p>}
      {bill.status === "approved" ? <p>Approved {bill.approvedAt ? fmtDate(bill.approvedAt) : ""}{bill.approveReason ? ` anyway: ${bill.approveReason}` : ""}.</p> : null}
      {bill.rejectReason ? <p>Rejected: {bill.rejectReason}</p> : null}
      {bill.voidReason ? <p>Void: {bill.voidReason}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {bill.status === "entered" && !blocking ? <Button disabled={busy} className="bg-brand text-brand-ink" onClick={() => void run("approve")}>Approve for payment</Button> : null}
        {bill.status === "entered" && blocking ? <Button disabled={busy} variant="outline" onClick={() => setAction("approve")}>{lineless ? "Approve without line match…" : "Approve anyway…"}</Button> : null}
        {bill.status === "entered" ? <Button disabled={busy} variant="outline" onClick={() => setAction("reject")}>Reject…</Button> : null}
        {bill.status !== "void" ? <Button disabled={busy} variant="ghost" onClick={() => { setConfirmWithCredits(false); setAction("void"); }}>Void…</Button> : null}
      </div>
      {action === "approve" && lineless ? (
        <div data-testid="without-line-match" className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-2">
          <p className="font-medium">No lines on this bill are matched to {poRef || "the purchase order"}.</p>
          {comparison ? (
            <p>PO value £{comparison.poNet}; already billed £{comparison.billedBefore}; this bill £{comparison.thisBill};{" "}
              <strong>{comparison.left.startsWith("-") ? `over the PO by £${comparison.left.slice(1)}` : `£${comparison.left} left on the PO`}</strong>.</p>
          ) : <p>Loading the purchase order…</p>}
          <label className="flex items-center gap-2"><input type="checkbox" checked={withoutLineMatch} disabled={!comparison} onChange={(e) => setWithoutLineMatch(e.target.checked)} />
            Approve without line match: I have checked this bill against the purchase order.</label>
        </div>
      ) : null}
      {action === "void" && confirmWithCredits ? (
        <div data-testid="void-with-credits-confirm" className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-2">
          <p className="font-medium">
            {liveCredits.length > 0
              ? `${liveCredits.length} credit note${liveCredits.length === 1 ? "" : "s"} (${liveCredits.map((c) => c.supplierRef).join(", ")}) name${liveCredits.length === 1 ? "s" : ""} this bill.`
              : "Live credit notes name this bill."}
            {" "}Void this bill and {liveCredits.length === 1 ? "that credit note" : "its credit notes"} together?
          </p>
          <p className="text-xs text-slate-700">The same void reason will be recorded on the bill and each linked credit note. Nothing is deleted.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={busy || reason.trim().length < 3} onClick={() => void run("void_with_credits")}>
              {liveCredits.length > 0
                ? `Void bill and ${liveCredits.length} credit note${liveCredits.length === 1 ? "" : "s"}`
                : "Void bill and its credit notes"}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmWithCredits(false)}>Cancel</Button>
          </div>
        </div>
      ) : null}
      {action ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="Reason" placeholder={action === "approve" ? "Why approve it anyway? (3 to 500 characters)" : "Why? (3 to 500 characters)"} maxLength={500} className="w-80" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button disabled={busy || reason.trim().length < 3 || (action === "approve" && lineless && !withoutLineMatch)} onClick={() => void run(action)}>
            {action === "approve" ? (lineless ? "Approve without line match" : "Approve anyway") : action === "reject" ? "Reject" : "Void"}</Button>
          <Button variant="ghost" onClick={() => { setAction(null); setConfirmWithCredits(false); }}>Cancel</Button>
        </div>
      ) : null}
    </section>
  );
}

function StatementCheck({ bills }: { bills: SupplierBill[] }) {
  const suppliers = useMemo(() => [...new Set(bills.map((b) => b.supplierName))].sort((a, b) => a.localeCompare(b, "en-GB")), [bills]);
  const [supplier, setSupplier] = useState("");
  const [balance, setBalance] = useState("");
  const [refs, setRefs] = useState("");
  const theirs = bills.filter((b) => b.supplierName.toLowerCase() === supplier.toLowerCase());
  const check = supplier ? checkStatement(theirs, balance, refs) : null;
  return (
    <section data-testid="statement-check" className="space-y-2 rounded-lg border p-3">
      <h2 className="font-semibold">Supplier statement check</h2>
      <p className="text-slate-600">Compare a supplier&apos;s statement with what Tolra holds. Nothing is saved.</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="space-y-1"><span className="block text-slate-600">Supplier</span>
          <select aria-label="Supplier" className="h-9 w-full rounded-md border px-2" value={supplier} onChange={(e) => setSupplier(e.target.value)}>
            <option value="">Pick a supplier</option>{suppliers.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span className="block text-slate-600">Balance on their statement £</span><Input inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} /></label>
        <label className="space-y-1 sm:col-span-3"><span className="block text-slate-600">Refs on the statement (one per line, optional)</span>
          <textarea aria-label="Refs on the statement" className="min-h-20 w-full rounded-md border p-2" value={refs} onChange={(e) => setRefs(e.target.value)} /></label>
      </div>
      {check ? (
        <div className="space-y-1">
          <p>Approved £{check.approved}; awaiting approval £{check.awaiting}; in Tolra £{check.inTolra}.</p>
          {check.difference !== null ? <p className={check.difference === "0.00" ? "text-green-700" : "font-medium text-amber-800"}>Difference from the statement: £{check.difference}</p> : null}
          {check.missingRefs.length ? <p className="text-amber-800">On the statement but not in Tolra: {check.missingRefs.join(", ")}</p> : null}
          <ul>{check.bills.map((b) => <li key={b.id} className={b.status === "void" || b.status === "rejected" ? "text-slate-400" : ""}>{fmtDate(b.billDate)} {b.kind === "credit" ? "Credit" : "Bill"} {b.supplierRef}: £{b.total} ({b.status})</li>)}</ul>
        </div>
      ) : null}
    </section>
  );
}
