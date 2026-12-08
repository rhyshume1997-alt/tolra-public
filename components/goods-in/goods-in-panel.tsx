"use client";

/**
 * Goods in on a purchase order (Track F, proposal p191). Shown inside the PO's detail box only while the company has Goods in switched on and
 * the person is admin or office. Book in some or all lines (part deliveries too), add the supplier's delivery note number and file (a PO file,
 * 067), and void the latest goods receipt if it was a mistake. The database decides everything (lib/goods-in/store.ts calls its functions).
 *
 * Inputs: the PO's id, ref, status and stored items; onChanged (the page reloads its list after a booking); the inbox link the page read
 * before cleaning its address. When the page was opened from an inbox email (?po=<this PO, or none>&email=...&attachment=..., Track A /
 * Track C), the receipt carries those ids.
 * Outputs: none of its own; every change is a guarded database call. A missing database update shows "not available yet" and changes nothing.
 * Must not change: the one-receipt-per-press rule (one request id per press, re-sent on a retry), or that quantities are pre-filled with what is
 * outstanding (the person confirms by pressing Book in).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { PackageCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fmtDate, toDateInput } from "@/lib/dates";
import { type DocumentAttachment, DOCUMENT_ATTACHMENT_ACCEPT, addAttachment, attachmentProblem, listAttachments } from "@/lib/document-attachments";
import { friendlyError } from "@/lib/friendly-error";
import { type GoodsReceipt, canBookIn, lineProgress, planReceipt, voidableReceiptId } from "@/lib/goods-in/receipts";
import { loadReceipts, receiveLines, voidReceipt } from "@/lib/goods-in/store";
import type { StoredPoItem } from "@/lib/purchase-order-lines";
import { supabase } from "@/lib/supabase";
import { type Db, newRequestId } from "@/lib/supplier-side/db";
import { type InboxLink, inboxLinkForPo, inboxLinkFromQuery } from "@/lib/supplier-side/email-link";
import { GOODS_IN_ON_MARKER, canUseSupplierSide } from "@/lib/supplier-side/switches";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

type Props = {
  purchaseOrderId: string; poRef: string; status: string; items: StoredPoItem[] | null | undefined; onChanged: () => void | Promise<void>;
  /** The inbox ids the page read from its address before cleaning it (lib/supplier-side/email-link.ts inboxLinkForPo). */
  inboxLink?: InboxLink | null;
};

export function GoodsInPanel(props: Props) {
  const on = useCompanyUiSwitch(GOODS_IN_ON_MARKER);
  const { activeRole } = useUser();
  if (!on || !canUseSupplierSide(activeRole) || !supabase || props.purchaseOrderId.startsWith("demo-")) return null;
  return <GoodsInBody {...props} db={supabase as unknown as Db} />;
}

function GoodsInBody({ purchaseOrderId, poRef, status, items, onChanged, inboxLink, db }: Props & { db: Db }) {
  const [state, setState] = useState<"loading" | "ready" | "error" | "unavailable">("loading");
  const [receipts, setReceipts] = useState<GoodsReceipt[]>([]);
  const [files, setFiles] = useState<DocumentAttachment[]>([]);
  const [entered, setEntered] = useState<Record<number, string>>({});
  const [receivedOn, setReceivedOn] = useState(() => toDateInput(new Date().toISOString()));
  const [dnRef, setDnRef] = useState("");
  const [dnFile, setDnFile] = useState("");
  const [acceptOver, setAcceptOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const requestId = useRef<string | null>(null);
  const upload = useRef<HTMLInputElement>(null);

  const link = useMemo(
    () => inboxLinkForPo(inboxLink ?? inboxLinkFromQuery(typeof window === "undefined" ? "" : window.location.search), purchaseOrderId),
    [inboxLink, purchaseOrderId],
  );

  const load = useCallback(async () => {
    setState("loading");
    const loaded = await loadReceipts(db, purchaseOrderId);
    if (loaded.status !== "ready") return setState(loaded.status);
    setReceipts(loaded.value);
    setEntered({}); // "This delivery" starts blank: staff type what actually arrived (no assumed full delivery)
    try {
      setFiles(await listAttachments({ kind: "purchase_order", id: purchaseOrderId }));
    } catch {
      setFiles([]);
    }
    setState("ready");
  }, [db, purchaseOrderId, items]);
  useEffect(() => { void load(); }, [load]);

  const progress = useMemo(() => lineProgress(items, receipts), [items, receipts]);
  const plan = useMemo(() => planReceipt(progress, entered), [progress, entered]);
  const voidable = voidableReceiptId(receipts, status);
  const bookable = canBookIn(status) && progress.length > 0;

  async function onUpload(picked: FileList | null) {
    const file = picked?.[0];
    if (upload.current) upload.current.value = "";
    if (!file) return;
    const problem = attachmentProblem(file);
    if (problem) return void toast.error(problem);
    setBusy(true);
    try {
      const added = await addAttachment({ kind: "purchase_order", id: purchaseOrderId }, file);
      setFiles((current) => [...current, added]);
      setDnFile(added.id);
      toast.success(`${added.file_name} filed on ${poRef}`);
    } catch (error) {
      toast.error(friendlyError(error, "Couldn't file the delivery note."));
    } finally {
      setBusy(false);
    }
  }

  // A changed form is a new press: a retry after a lost reply re-sends the same id only while nothing has changed.
  const changed = () => { requestId.current = null; };

  async function bookIn() {
    if (plan.problems.length) return void toast.error(plan.problems[0]);
    if (plan.over.length && !acceptOver) return void toast.error("That is more than was ordered. Tick \"Accept over-delivery\" if it really arrived.");
    requestId.current ??= newRequestId();
    setBusy(true);
    const result = await receiveLines(db, {
      purchaseOrderId, lines: plan.lines, receivedOn, supplierDnRef: dnRef, dnAttachmentId: dnFile || null, acceptOver,
      inboundEmailId: link?.inboundEmailId ?? null, graphAttachmentId: link?.graphAttachmentId ?? null, requestId: requestId.current,
    });
    setBusy(false);
    if (!result.ok) {
      toast.error(result.message);
      // A lost reply: the receipt may have been saved, so read the receipts again (the same request id stays, a retry books nothing twice).
      if (result.outcomeUnknown) {
        await load();
        await onChanged();
      }
      return;
    }
    requestId.current = null;
    setDnRef("");
    setDnFile("");
    setAcceptOver(false);
    const now = result.value.po_status === "received" ? "Received" : "Part received";
    toast.success(result.value.repeat ? `Already booked in as ${result.value.grn_no}. ${poRef} is ${now}.` : `${result.value.grn_no} booked in. ${poRef} is now ${now}.`);
    await load();
    await onChanged();
  }

  async function confirmVoid(id: string) {
    setBusy(true);
    const result = await voidReceipt(db, id, voidReason);
    setBusy(false);
    if (!result.ok) {
      toast.error(result.message);
      if (result.outcomeUnknown) {
        await load();
        await onChanged();
      }
      return;
    }
    setVoiding(null);
    setVoidReason("");
    toast.success(`${result.value.grn_no} voided`);
    await load();
    await onChanged();
  }

  return (
    <section data-testid="goods-in-panel" className="space-y-3 rounded-lg border p-3">
      <h3 className="flex items-center gap-2 font-semibold"><PackageCheck className="size-4" /> Goods in</h3>
      {state === "loading" ? <p className="text-slate-500">Loading goods receipts…</p> : null}
      {state === "unavailable" ? <p role="status" className="text-slate-600">Goods in isn&apos;t available yet: the database update hasn&apos;t been applied. Mark received works as before.</p> : null}
      {state === "error" ? <p role="alert" className="text-red-700">Goods receipts can&apos;t be read right now. <Button variant="link" className="h-auto p-0" onClick={() => void load()}>Retry</Button></p> : null}
      {state === "ready" ? (
        <>
          {status === "received" && !receipts.some((r) => !r.voidedAt) ? (
            <p role="status" data-testid="goods-in-legacy" className="rounded-md bg-amber-50 p-2 text-amber-900">This order was marked received without a goods receipt (before Goods in was used), so no quantities are recorded below. The delivery isn&apos;t in doubt; there is just no receipt on record. A supplier bill for it will show &ldquo;no receipt&rdquo; for approval with a reason.</p>
          ) : null}
          {link?.inboundEmailId ? <p role="status" className="text-slate-600">Booking in from an email: the receipt will be linked to it.</p> : null}
          {progress.length === 0 ? <p className="text-slate-600">This order has no lines, so it is booked in as a whole with Mark received.</p> : (
            <table className="w-full text-left text-sm">
              <thead><tr className="text-slate-500"><th className="py-1">Line</th><th>Ordered</th><th>Received</th><th>Outstanding</th>{bookable ? <th>This delivery</th> : null}</tr></thead>
              <tbody>
                {progress.map((line) => (
                  <tr key={line.index} className="border-t">
                    <td className="py-1 pr-2">{line.index + 1}. {line.description}</td>
                    <td>{line.ordered}</td>
                    <td>{line.received}</td>
                    <td className={line.outstanding > 0 ? "font-medium" : "text-green-700"}>{line.outstanding > 0 ? line.outstanding : "Done"}</td>
                    {bookable ? (
                      <td><Input aria-label={`Quantity received on line ${line.index + 1}`} inputMode="decimal" className="h-8 w-24" value={entered[line.index] ?? ""}
                        onChange={(event) => { changed(); setEntered((current) => ({ ...current, [line.index]: event.target.value })); }} /></td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {bookable ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1"><span className="block text-slate-600">Received on</span><Input type="date" value={receivedOn} onChange={(e) => { changed(); setReceivedOn(e.target.value); }} /></label>
              <label className="space-y-1"><span className="block text-slate-600">Supplier&apos;s delivery note no.</span><Input maxLength={100} value={dnRef} onChange={(e) => { changed(); setDnRef(e.target.value); }} /></label>
              <label className="space-y-1 sm:col-span-2"><span className="block text-slate-600">Delivery note file</span>
                <span className="flex flex-wrap items-center gap-2">
                  <select aria-label="Delivery note file" className="h-9 rounded-md border px-2" value={dnFile} onChange={(e) => { changed(); setDnFile(e.target.value); }}>
                    <option value="">None</option>
                    {files.map((file) => <option key={file.id} value={file.id}>{file.file_name}</option>)}
                  </select>
                  <input ref={upload} type="file" accept={DOCUMENT_ATTACHMENT_ACCEPT} className="hidden" onChange={(e) => void onUpload(e.target.files)} />
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => upload.current?.click()}>Upload file</Button>
                </span>
              </label>
              {plan.over.length ? (
                <label className="flex items-center gap-2 text-amber-800 sm:col-span-2"><input type="checkbox" checked={acceptOver} onChange={(e) => { changed(); setAcceptOver(e.target.checked); }} />
                  Accept over-delivery on line {plan.over.map((i) => i + 1).join(", ")} (more than ordered)</label>
              ) : null}
              <div className="sm:col-span-2"><Button disabled={busy} onClick={() => void bookIn()} className="bg-brand text-brand-ink">{busy ? "Saving…" : "Book in"}</Button></div>
            </div>
          ) : null}
          {receipts.length ? (
            <ul className="space-y-1">
              {receipts.map((r) => (
                <li key={r.id} data-testid="goods-receipt" className={r.voidedAt ? "text-slate-400 line-through" : ""}>
                  <span className="font-medium">{r.grnNo}</span> {fmtDate(r.receivedOn)}{r.supplierDnRef ? `, DN ${r.supplierDnRef}` : ""}{r.inFull ? ", in full" : ""}
                  {r.lines.length ? `: ${r.lines.map((l) => `line ${l.lineIndex + 1} × ${l.qtyReceived}`).join(", ")}` : ""}
                  {r.overDeliveryAccepted ? " (over-delivery accepted)" : ""}
                  {r.voidedAt ? ` (void: ${r.voidReason ?? ""})` : null}
                  {voidable === r.id && voiding !== r.id ? <Button variant="link" className="ml-2 h-auto p-0" disabled={busy} onClick={() => setVoiding(r.id)}>Void</Button> : null}
                  {voiding === r.id ? (
                    <span className="mt-1 flex flex-wrap items-center gap-2 no-underline">
                      <Input aria-label="Why void it" placeholder="Why? (3 to 500 characters)" maxLength={500} className="h-8 w-64" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
                      <Button size="sm" variant="outline" disabled={busy || voidReason.trim().length < 3} onClick={() => void confirmVoid(r.id)}>Void {r.grnNo}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setVoiding(null)}>Cancel</Button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
