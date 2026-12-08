"use client";

/**
 * New supplier bill or credit note (Track F, proposal p193). The person types or checks every figure; the PO's lines can be copied in as a
 * starting point (description, the qty booked in and not yet billed, the PO price), and "Fill net and VAT" adds the lines up. The 3-way match
 * flags and the PO's value against this bill show while typing (lib/supplier-bills/match.ts) and the database works them out again on Save. Nothing is paid, posted or sent.
 *
 * Inputs: the PO choices, the live bills (for a credit note's "credits bill" pick), an optional starting PO and the inbox email/attachment ids
 * (Track A / Track C). Outputs: onSaved(billId) after a successful save. The bill file goes to the filed-documents box (p196) by hand upload.
 * Must not change: one request id per Save press (re-sent on a retry); amounts are sent exactly as typed.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { EmailAttachments } from "@/components/rfq/email-attachments";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toDateInput } from "@/lib/dates";
import { type FiledDocument, type FiledDocumentsClient, fileDocument, filedDocumentProblem } from "@/lib/filed-documents";
import { friendlyError } from "@/lib/friendly-error";
import { type SupplierBill, creditRoom } from "@/lib/supplier-bills/bills";
import { emailAttachmentNames } from "@/lib/supplier-bills/email-attachment-names";
import { suggestBillFromEmail } from "@/lib/supplier-bills/email-prefill";
import { type BillKind, FLAG_LABELS, type MatchFlag, figuresProblem, lineNetPence, matchFlags, needsReason, penceToPounds, poComparison, toUnits, unlinkedLineRate } from "@/lib/supplier-bills/match";
import { type MatchContext, type PoChoice, enterBill, loadMatchContext } from "@/lib/supplier-bills/store";
import { supabase } from "@/lib/supabase";
import { getCurrentOrganizationId } from "@/lib/supabase-business";
import { type Db, newRequestId } from "@/lib/supplier-side/db";

type Line = { key: number; poLine: number | null; description: string; qty: string; unitPrice: string };
type Props = {
  db: Db;
  kind: BillKind;
  poChoices: PoChoice[];
  bills: SupplierBill[];
  startPoId?: string | null;
  inboundEmailId?: string | null;
  graphAttachmentId?: string | null;
  onSaved: (billId: string) => void;
  onCancel: () => void;
};

let lineKey = 0;
const blank = (): Line => ({ key: ++lineKey, poLine: null, description: "", qty: "1", unitPrice: "" });

export function BillForm({ db, kind, poChoices, bills, startPoId, inboundEmailId, graphAttachmentId, onSaved, onCancel }: Props) {
  const [poId, setPoId] = useState(startPoId ?? "");
  const [context, setContext] = useState<MatchContext | null>(null);
  const [supplierName, setSupplierName] = useState("");
  const [supplierRef, setSupplierRef] = useState("");
  const [billDate, setBillDate] = useState(() => toDateInput(new Date().toISOString()));
  const [dueDate, setDueDate] = useState("");
  const [creditsBillId, setCreditsBillId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [net, setNet] = useState("");
  const [vat, setVat] = useState("");
  const [file, setFile] = useState<FiledDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string | null>(null);
  /** The purchase order or credited bill changed: lines linked to the old PO's lines are unlinked (their index means nothing on another PO). */
  const changePo = (next: string) => {
    if (next === poId) return;
    setPoId(next);
    setLines((current) => current.map((l) => (l.poLine === null ? l : { ...l, poLine: null })));
  };
  const upload = useRef<HTMLInputElement>(null);

  const [suggested, setSuggested] = useState<string | null>(null);
  // From an e-mail: suggest the PO it names and the invoice number it states (never amounts), for the person to check against the invoice.
  useEffect(() => {
    if (!inboundEmailId || !supabase) return;
    let live = true;
    void (async () => {
      const { data } = await supabase!.from("inbound_emails").select("subject, body_text, from_name, from_address").eq("id", inboundEmailId).maybeSingle();
      if (!data || !live) return;
      const names = await emailAttachmentNames(inboundEmailId);
      if (!live) return;
      const row = data as { subject?: string; body_text?: string };
      const found = suggestBillFromEmail({ subject: row.subject ?? "", bodyText: row.body_text ?? "", attachmentNames: names }, poChoices.map((p) => ({ id: p.id, ref: p.ref })));
      const bits: string[] = [];
      if (found.poId && !startPoId) { setPoId(found.poId); bits.push(`purchase order ${poChoices.find((p) => p.id === found.poId)?.ref ?? ""}`); }
      if (found.supplierRef) { setSupplierRef((cur) => cur || found.supplierRef!); bits.push(`invoice no. ${found.supplierRef}`); }
      if (bits.length) setSuggested(bits.join(" and "));
    })();
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboundEmailId]);

  useEffect(() => {
    if (!poId) return void setContext(null);
    let live = true;
    void loadMatchContext(db, poId).then((loaded) => {
      if (!live) return;
      if (loaded.status !== "ready") return void toast.error(loaded.status === "error" ? loaded.message : "Goods in isn't available yet.");
      setContext(loaded.value);
      setSupplierName((name) => name || loaded.value.supplier);
    });
    return () => { live = false; };
  }, [db, poId]);

  const total = useMemo(() => {
    const n = toUnits(net.trim(), 2);
    const v = toUnits(vat.trim(), 2);
    return n !== null && v !== null ? penceToPounds(n + v) : "";
  }, [net, vat]);
  const figures = useMemo(() => ({ net, vat, lines: lines.map((l) => ({ poLine: l.poLine, qty: l.qty, unitPrice: l.unitPrice })) }), [net, vat, lines]);
  const problem = figuresProblem(figures, total || "x");
  const flags: MatchFlag[] = useMemo(() => problem ? [] : matchFlags({
    kind, hasPo: Boolean(poId), poItems: context?.items, poVatEnabled: context?.vatEnabled ?? false, poTotalValue: context?.totalValue,
    received: context?.received ?? new Map(), billedBefore: context?.billedBefore ?? new Map(), billedValuePence: context?.billedValuePence ?? BigInt(0),
    creditRoom: kind === "credit" && creditsBillId ? creditRoom(bills, creditsBillId) : null, ...figures,
  }), [problem, kind, poId, context, figures, creditsBillId, bills]);
  const comparison = kind === "bill" && context ? poComparison(context.items, context.vatEnabled, context.billedValuePence, net, context.totalValue) : null;
  const creditable = bills.filter((b) => b.kind === "bill" && (b.status === "entered" || b.status === "approved")
    && (!supplierName.trim() || b.supplierName.toLowerCase() === supplierName.trim().toLowerCase()));

  /** The PO's lines as a starting point: what was booked in and not yet billed, at the PO's price. The person checks every figure. */
  function copyPoLines() {
    if (!context) return;
    const copied = context.items.flatMap((item, index): Line[] => {
      const description = String(item?.description ?? "").trim();
      if (!description) return [];
      const open = Math.max(0, (context.received.get(index) ?? 0) - (context.billedBefore.get(index) ?? 0));
      return [{ key: ++lineKey, poLine: index, description, qty: open > 0 ? String(Math.round(open * 1000) / 1000) : "1", unitPrice: item.unit_price === undefined ? "" : String(item.unit_price) }];
    });
    setLines(copied.length ? copied : [blank()]);
  }

  /** Adds the typed lines up into Net, and VAT at the PO's rates (a starting point the person checks against the bill). */
  function fillFromLines() {
    const nets = lines.map((l) => lineNetPence(l.qty, l.unitPrice));
    if (nets.some((n) => n === null)) return void toast.error("Check each line's qty and price first.");
    const sum = nets.reduce<bigint>((a, n) => a + (n as bigint), BigInt(0));
    setNet(penceToPounds(sum));
    if (!context || !context.vatEnabled) return setVat("0.00");
    let numerator = BigInt(0);
    lines.forEach((l, i) => {
      const item = l.poLine === null ? undefined : context.items[l.poLine];
      // A line not on the PO is at the rate the match checks it at (the PO's shared rate); standard 20% only when the PO's rates differ.
      const rate = l.poLine === null ? unlinkedLineRate(context.items, context.vatEnabled) ?? BigInt(2000)
        : item?.vat_exempt ? BigInt(0) : toUnits(String(item?.vat_pct ?? 20), 2) ?? BigInt(2000);
      numerator += (nets[i] as bigint) * rate;
    });
    const pence = (numerator * BigInt(2) + BigInt(10000)) / BigInt(20000);
    setVat(penceToPounds(pence));
  }

  async function onUpload(picked: FileList | null) {
    const chosen = picked?.[0];
    if (upload.current) upload.current.value = "";
    if (!chosen || !supabase) return;
    const bad = filedDocumentProblem(chosen);
    if (bad) return void toast.error(bad);
    setBusy(true);
    try {
      const orgId = await getCurrentOrganizationId();
      setFile(await fileDocument(supabase as unknown as FiledDocumentsClient, orgId, kind === "bill" ? "supplier_bill" : "supplier_credit", chosen, inboundEmailId ?? null));
    } catch (error) {
      toast.error(friendlyError(error, "Couldn't file that document."));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!supplierName.trim()) return void toast.error("Enter the supplier.");
    if (!supplierRef.trim()) return void toast.error(`Enter the supplier's ${kind === "bill" ? "invoice" : "credit note"} number.`);
    if (problem) return void toast.error(problem);
    if (lines.some((l) => !l.description.trim())) return void toast.error("Each line needs a description.");
    requestId.current ??= newRequestId();
    setBusy(true);
    const result = await enterBill(db, {
      kind, supplierId: null, supplierName, supplierRef, billDate, dueDate: dueDate || null, purchaseOrderId: poId || null,
      creditsBillId: kind === "credit" ? creditsBillId || null : null, net, vat, total, lines: lines.map((l) => ({ ...l })),
      filedDocumentId: file?.id ?? null, poAttachmentId: null, inboundEmailId: inboundEmailId ?? null, graphAttachmentId: graphAttachmentId ?? null,
      requestId: requestId.current,
    });
    setBusy(false);
    if (!result.ok) return void toast.error(result.message);
    requestId.current = null;
    toast.success(`${kind === "bill" ? "Bill" : "Credit note"} ${supplierRef.trim()} saved${result.value.flags?.length ? " with match flags to check" : ""}.`);
    onSaved(result.value.supplier_bill_id);
  }

  // A changed form is a new press: a retry after a lost reply re-sends the same id only while nothing has changed (the database refuses an
  // id re-used with other figures, and would otherwise hand back the first bill).
  useEffect(() => { requestId.current = null; }, [kind, supplierName, supplierRef, billDate, dueDate, poId, creditsBillId, net, vat, lines, file?.id]);

  const setLine = (key: number, patch: Partial<Line>) => setLines((current) => current.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <section data-testid="bill-form" className="space-y-3 rounded-lg border p-3 text-sm">
      <h2 className="font-semibold">{kind === "bill" ? "New supplier bill" : "New supplier credit note"}</h2>
      {inboundEmailId ? <p role="status" className="text-slate-600">From an email: the {kind === "bill" ? "bill" : "credit note"} will be linked to it.</p> : null}
      {suggested ? <p role="status" data-testid="bill-suggested" className="rounded-md bg-amber-50 p-2 text-amber-900">Suggested from the email: {suggested}. Check them against the invoice below. Tolra doesn&apos;t read the amounts: type them from the invoice.</p> : null}
      {inboundEmailId ? <EmailAttachments emailId={inboundEmailId} /> : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1"><span className="block text-slate-600">Purchase order {kind === "bill" ? "(leave empty if there is none)" : "(optional)"}</span>
          <select aria-label="Purchase order" className="h-9 w-full rounded-md border px-2" value={poId} onChange={(e) => changePo(e.target.value)}>
            <option value="">No purchase order</option>
            {poChoices.map((po) => <option key={po.id} value={po.id}>{po.ref} {po.supplier ? `(${po.supplier})` : ""}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span className="block text-slate-600">Supplier</span><Input maxLength={200} value={supplierName} onChange={(e) => setSupplierName(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">{kind === "bill" ? "Their invoice no." : "Their credit note no."}</span><Input maxLength={100} value={supplierRef} onChange={(e) => setSupplierRef(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">Date on it</span><Input type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">Due date (optional)</span><Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
        {kind === "credit" ? (
          <label className="space-y-1"><span className="block text-slate-600">Credits bill (optional)</span>
            <select aria-label="Credits bill" className="h-9 w-full rounded-md border px-2" value={creditsBillId} onChange={(e) => {
              // A credit note is on the same purchase order as the bill it credits (the database refuses any other).
              setCreditsBillId(e.target.value);
              const credited = bills.find((b) => b.id === e.target.value);
              if (credited) changePo(credited.purchaseOrderId ?? "");
            }}>
              <option value="">None</option>
              {creditable.map((b) => <option key={b.id} value={b.id}>{b.supplierRef} ({b.supplierName}, £{b.total})</option>)}
            </select>
          </label>
        ) : null}
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Lines</span>
          {context ? <Button type="button" size="sm" variant="outline" onClick={copyPoLines}>Copy lines from {context.poRef}</Button> : null}
          <Button type="button" size="sm" variant="outline" onClick={() => setLines((c) => [...c, blank()])}>Add line</Button>
        </div>
        {lines.length ? (
          <table className="w-full text-left">
            <thead><tr className="text-slate-500"><th>PO line</th><th>Description</th><th>Qty</th><th>Unit price</th><th>Net</th><th /></tr></thead>
            <tbody>
              {lines.map((l) => {
                const lineNet = lineNetPence(l.qty, l.unitPrice);
                return (
                  <tr key={l.key} className="border-t">
                    <td>
                      <select aria-label="PO line" className="h-8 rounded-md border px-1" value={l.poLine ?? ""} disabled={!context}
                        onChange={(e) => setLine(l.key, { poLine: e.target.value === "" ? null : Number(e.target.value) })}>
                        <option value="">None</option>
                        {(context?.items ?? []).map((item, i) => (String(item?.description ?? "").trim() ? <option key={i} value={i}>{i + 1}</option> : null))}
                      </select>
                    </td>
                    <td><Input aria-label="Description" maxLength={500} className="h-8" value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} /></td>
                    <td><Input aria-label="Qty" inputMode="decimal" className="h-8 w-20" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} /></td>
                    <td><Input aria-label="Unit price" inputMode="decimal" className="h-8 w-24" value={l.unitPrice} onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} /></td>
                    <td>{lineNet === null ? "-" : `£${penceToPounds(lineNet)}`}</td>
                    <td><Button type="button" size="sm" variant="ghost" onClick={() => setLines((c) => c.filter((x) => x.key !== l.key))}>Remove</Button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : <p className="text-slate-600">{kind === "bill" && poId
          ? "No lines: the bill is checked against the PO's value and VAT only, and it can be approved only by ticking \"Approve without line match\". Copy the PO's lines to match it line by line."
          : `No lines: the ${kind === "bill" ? "bill" : "credit note"} is checked on its net and VAT only.`}</p>}
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <label className="space-y-1"><span className="block text-slate-600">Net £</span><Input inputMode="decimal" value={net} onChange={(e) => setNet(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">VAT £</span><Input inputMode="decimal" value={vat} onChange={(e) => setVat(e.target.value)} /></label>
        <div className="space-y-1"><span className="block text-slate-600">Total £</span><p className="h-9 py-2 font-medium">{total || "-"}</p></div>
        {lines.length ? <div className="sm:col-span-3"><Button type="button" size="sm" variant="outline" onClick={fillFromLines}>Fill net and VAT from the lines</Button>
          <span className="ml-2 text-slate-500">Then check them against the {kind === "bill" ? "bill" : "credit note"}.</span></div> : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-slate-600">File:</span>
        {file ? <span>{file.file_name}</span> : <span className="text-slate-500">none</span>}
        <input ref={upload} type="file" accept="application/pdf,image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => void onUpload(e.target.files)} />
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => upload.current?.click()}>Upload file</Button>
      </div>

      {comparison ? (
        <p data-testid="po-comparison" className={comparison.left.startsWith("-") ? "font-medium text-amber-800" : "text-slate-600"}>
          {context?.poRef}: value £{comparison.poNet}, already billed £{comparison.billedBefore}, this bill £{comparison.thisBill}, {comparison.left.startsWith("-") ? `over the PO by £${comparison.left.slice(1)}` : `£${comparison.left} left on the PO`}.
        </p>
      ) : null}
      {problem && (net || vat || lines.length) ? <p className="text-amber-800">{problem}</p> : null}
      {flags.length ? (
        <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-2">
          <p className="font-medium text-amber-900">Match: {needsReason(flags) ? "needs checking before approval" : "shown for information"}</p>
          <ul className="list-disc pl-5">{flags.map((f) => <li key={f}>{FLAG_LABELS[f]}</li>)}</ul>
        </div>
      ) : !problem ? <p className="text-green-700">Match: no flags.</p> : null}

      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void save()} className="bg-brand text-brand-ink">{busy ? "Saving…" : "Save"}</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </section>
  );
}
