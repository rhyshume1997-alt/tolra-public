"use client";

/**
 * Supplier quotes screen (Track F, proposal p194), route /purchase-orders/supplier-quotes. Shown only while the company has Supplier quotes
 * switched on and the person is admin or office. Record a supplier's quote against a material need (optionally a job number), see the quotes for
 * the same need side by side (total, cost per unit, lead time, valid until; cheapest and fastest marked when the quotes are for the same lines and quantities), choose one, and "Make PO from this quote": a DRAFT
 * purchase order saved through today's path, which a person then checks and issues on the Purchase orders page.
 *
 * Inputs: the query ?email=&attachment= (Track A / Track C ids). Outputs: guarded database calls only (lib/supplier-quotes/store.ts) and the
 * draft PO (lib/supplier-quotes/make-po.ts). A missing database update shows "not available yet" and changes nothing.
 * Must not change: prices are the suppliers' own, typed by a person; nothing is sent to a supplier from here.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCompanyProfile } from "@/lib/company";
import { fmtDate, toDateInput } from "@/lib/dates";
import { databaseHas124 } from "@/lib/db-features";
import { type FiledDocument, type FiledDocumentsClient, fileDocument, filedDocumentProblem } from "@/lib/filed-documents";
import { createPurchaseOrderWithIdempotency } from "@/lib/finance-create-idempotency";
import { friendlyError } from "@/lib/friendly-error";
import { findJob } from "@/lib/material-certs/store";
import { allocateNumber } from "@/lib/numbering";
import { lineNetPence, penceToPounds } from "@/lib/supplier-bills/match";
import { makeDraftPoFromQuote, poPriceProblem } from "@/lib/supplier-quotes/make-po";
import { type SupplierQuote, compareQuotes } from "@/lib/supplier-quotes/quotes";
import { chooseQuote, linkQuotePo, loadQuotes, recordQuote, withdrawQuote } from "@/lib/supplier-quotes/store";
import { supabase } from "@/lib/supabase";
import { startListAfresh } from "@/lib/kept-view";
import { getCurrentOrganizationId } from "@/lib/supabase-business";
import { type Db, newRequestId } from "@/lib/supplier-side/db";
import { inboxLinkFromQuery } from "@/lib/supplier-side/email-link";
import { SUPPLIER_QUOTES_ON_MARKER, canUseSupplierSide } from "@/lib/supplier-side/switches";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";
import { companyVat } from "@/lib/vat";

export function SupplierQuotesScreen() {
  const on = useCompanyUiSwitch(SUPPLIER_QUOTES_ON_MARKER);
  const { activeRole } = useUser();
  if (!canUseSupplierSide(activeRole)) return <p className="p-4">Supplier quotes are for admin and office staff.</p>;
  if (!on) return <p className="p-4">Supplier quotes is switched off for your company. An admin can switch it on in Settings, under Supplier and quality.</p>;
  if (!supabase) return <p className="p-4">Supplier quotes need a connection.</p>;
  return <QuotesBody db={supabase as unknown as Db} />;
}

type Line = { key: number; description: string; qty: string; unitPrice: string };
let lineKey = 0;
const blank = (): Line => ({ key: ++lineKey, description: "", qty: "1", unitPrice: "" });

function QuotesBody({ db }: { db: Db }) {
  const [state, setState] = useState<"loading" | "ready" | "error" | "unavailable">("loading");
  const [quotes, setQuotes] = useState<SupplierQuote[]>([]);
  const [adding, setAdding] = useState(false);
  const link = useMemo(() => inboxLinkFromQuery(typeof window === "undefined" ? "" : window.location.search), []);
  const today = toDateInput(new Date().toISOString());

  const load = useCallback(async () => {
    setState("loading");
    const loaded = await loadQuotes(db);
    if (loaded.status !== "ready") return setState(loaded.status);
    setQuotes(loaded.value);
    setState("ready");
  }, [db]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (link.inboundEmailId) setAdding(true); }, [link]);

  const groups = useMemo(() => compareQuotes(quotes, today), [quotes, today]);
  const needs = useMemo(() => groups.map((g) => g.need), [groups]);

  return (
    <div className="space-y-4 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Supplier quotes</h1>
        <Button className="bg-brand text-brand-ink" onClick={() => setAdding(true)}>Record quote</Button>
      </div>
      <p className="text-slate-600">Prices are the suppliers&apos; own. Make PO saves a draft purchase order; check and issue it on <Link className="underline" href="/purchase-orders" onClick={() => startListAfresh("/purchase-orders")}>Purchase orders</Link>.</p>
      {state === "loading" ? <p className="text-slate-500">Loading quotes…</p> : null}
      {state === "unavailable" ? <p role="status">Supplier quotes isn&apos;t available yet: the database update hasn&apos;t been applied.</p> : null}
      {state === "error" ? <p role="alert" className="text-red-700">Supplier quotes can&apos;t be read right now. <Button variant="link" className="h-auto p-0" onClick={() => void load()}>Retry</Button></p> : null}
      {state === "ready" && adding ? <QuoteForm db={db} needs={needs} link={link} onCancel={() => setAdding(false)} onSaved={() => { setAdding(false); void load(); }} /> : null}
      {state === "ready" ? (
        groups.length ? groups.map((g) => (
          <section key={g.need} data-testid="quote-group" className="space-y-2 rounded-lg border p-3">
            <h2 className="font-semibold">{g.need}</h2>
            {!g.likeForLike ? <p className="text-amber-800">These quotes aren&apos;t for the same lines and quantities, so none is marked cheapest. Compare the totals.</p> : null}
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {g.quotes.map((c) => <QuoteCard key={c.quote.id} db={db} compared={c} onChanged={load} />)}
            </div>
          </section>
        )) : <p className="text-slate-600">No supplier quotes yet. Press Record quote to add one.</p>
      ) : null}
    </div>
  );
}

function QuoteCard({ db, compared, onChanged }: { db: Db; compared: ReturnType<typeof compareQuotes>[number]["quotes"][number]; onChanged: () => Promise<void> }) {
  const { quote, total, unitCost, expired, cheapest, fastest } = compared;
  const { profile, loading: profileLoading } = useCompanyProfile();
  const [busy, setBusy] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmExpired, setConfirmExpired] = useState(false);
  const requestId = useRef<string | null>(null);
  /** A PO an earlier press made whose link to this quote failed: the next press only links it. */
  const madePo = useRef<{ poRef: string; poId: string } | null>(null);
  const priceProblem = poPriceProblem(quote);

  async function choose() {
    setBusy(true);
    const result = await chooseQuote(db, quote.id);
    setBusy(false);
    if (!result.ok) return void toast.error(result.message);
    toast.success(`Quote from ${quote.supplierName} chosen`);
    await onChanged();
  }

  async function makePo(acceptExpired = false) {
    if (!supabase) return;
    if (priceProblem) return void toast.error(priceProblem);
    // The PO's VAT comes from the company's details: never from a profile that hasn't loaded.
    if (profileLoading) return void toast.error("Your company details are still loading. Try again in a moment.");
    if (!profile) return void toast.error("Your company details can't be read, so the purchase order's VAT can't be set. Refresh and try again.");
    if (expired && !acceptExpired && !madePo.current) return void setConfirmExpired(true);
    requestId.current ??= newRequestId();
    setBusy(true);
    const vat = companyVat(profile);
    const client = supabase;
    const result = await makeDraftPoFromQuote({
      has124: await databaseHas124(),
      today: toDateInput(new Date().toISOString()),
      createPo: async (header, request) => createPurchaseOrderWithIdempotency(client, { requestId: request, organizationId: await getCurrentOrganizationId(), header, allocatePoRef: () => allocateNumber("PO") }),
      findPoId: async (poRef) => {
        const { data, error } = await client.from("purchase_orders").select("id").eq("po_ref", poRef).limit(1);
        if (error) throw error;
        return (data?.[0] as { id?: string } | undefined)?.id ?? null;
      },
      link: (quoteId, poId) => linkQuotePo(db, quoteId, poId),
    }, quote, { registered: vat.registered, choice: vat.defaultChoice }, requestId.current, { acceptExpired, madePo: madePo.current });
    setConfirmExpired(false);
    if (!result.ok) {
      setBusy(false);
      return void toast.error(result.message);
    }
    if (!result.linked) {
      // Keep the request id and the PO made: the next press links this PO, it never makes another.
      madePo.current = { poRef: result.poRef, poId: result.poId };
      setBusy(false);
      return void toast.error(`Draft ${result.poRef} saved, but not linked to the quote: ${result.linkMessage ?? ""} Press Make PO again to link it.`);
    }
    requestId.current = null;
    madePo.current = null;
    toast.success(`Draft purchase order ${result.poRef} saved from this quote. Check it and issue it on Purchase orders.`);
    await onChanged();
    setBusy(false);
  }

  async function withdraw() {
    setBusy(true);
    const result = await withdrawQuote(db, quote.id, reason);
    setBusy(false);
    if (!result.ok) return void toast.error(result.message);
    setWithdrawing(false);
    toast.success("Quote withdrawn");
    await onChanged();
  }

  return (
    <article data-testid="quote-card" className={`space-y-1 rounded-md border p-2 ${quote.status === "chosen" ? "border-green-600" : ""} ${expired ? "opacity-60" : ""}`}>
      <p className="font-medium">{quote.supplierName}{quote.supplierRef ? ` (${quote.supplierRef})` : ""}</p>
      <p>£{total} ex VAT{unitCost ? ` (£${unitCost} a unit)` : ""}{cheapest ? " · cheapest" : ""}{fastest ? " · fastest" : ""}</p>
      <p className="text-slate-600">Lead time {quote.leadTimeDays === null ? "not given" : `${quote.leadTimeDays} days`}; {quote.validUntil ? `valid until ${fmtDate(quote.validUntil)}${expired ? " (expired)" : ""}` : "no expiry given"}; dated {fmtDate(quote.quoteDate)}.</p>
      <ul className="text-slate-700">{quote.lines.map((l) => <li key={l.id}>{l.qty} × {l.description} @ £{l.unitPrice} = £{l.net}</li>)}</ul>
      <p>Status: <strong>{quote.status}</strong>{quote.chosenPoId ? " · purchase order made" : ""}</p>
      <div className="flex flex-wrap gap-2">
        {quote.status === "open" && !expired ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void choose()}>Choose</Button> : null}
        {quote.status !== "withdrawn" && !quote.chosenPoId && !priceProblem ? <Button size="sm" className="bg-brand text-brand-ink" disabled={busy || profileLoading} onClick={() => void makePo()}>{expired ? "Make PO (quote expired)…" : "Make PO from this quote"}</Button> : null}
        {quote.chosenPoId ? <Link className="underline" href={`/purchase-orders?po=${encodeURIComponent(quote.chosenPoId)}`}>Open the purchase order</Link> : null}
        {quote.status !== "withdrawn" && !quote.chosenPoId && !withdrawing ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => setWithdrawing(true)}>Withdraw…</Button> : null}
      </div>
      {quote.status !== "withdrawn" && !quote.chosenPoId && priceProblem ? <p data-testid="quote-price-places" className="text-amber-800">{priceProblem}</p> : null}
      {confirmExpired ? (
        <div data-testid="expired-quote-confirm" className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-2">
          <p>This quote expired on {quote.validUntil ? fmtDate(quote.validUntil) : ""}: the supplier may not hold these prices. The draft PO will say so; check the prices with them before you issue it.</p>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void makePo(true)}>Make the draft PO anyway</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmExpired(false)}>Cancel</Button>
          </div>
        </div>
      ) : null}
      {withdrawing ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="Why withdraw it" placeholder="Why? (3 to 500 characters)" maxLength={500} className="h-8 w-56" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button size="sm" variant="outline" disabled={busy || reason.trim().length < 3} onClick={() => void withdraw()}>Withdraw</Button>
          <Button size="sm" variant="ghost" onClick={() => setWithdrawing(false)}>Cancel</Button>
        </div>
      ) : null}
    </article>
  );
}

function QuoteForm({ db, needs, link, onSaved, onCancel }: { db: Db; needs: string[]; link: ReturnType<typeof inboxLinkFromQuery>; onSaved: () => void; onCancel: () => void }) {
  const [supplierName, setSupplierName] = useState("");
  const [supplierRef, setSupplierRef] = useState("");
  const [quoteDate, setQuoteDate] = useState(() => toDateInput(new Date().toISOString()));
  const [validUntil, setValidUntil] = useState("");
  const [lead, setLead] = useState("");
  const [need, setNeed] = useState("");
  const [jobNo, setJobNo] = useState("");
  const [lines, setLines] = useState<Line[]>(() => [blank()]);
  const [file, setFile] = useState<FiledDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const setLine = (key: number, patch: Partial<Line>) => setLines((c) => c.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const total = lines.reduce<bigint | null>((a, l) => { const n = lineNetPence(l.qty, l.unitPrice); return a === null || n === null ? null : a + n; }, BigInt(0));

  async function onUpload(picked: FileList | null) {
    const chosen = picked?.[0];
    if (upload.current) upload.current.value = "";
    if (!chosen || !supabase) return;
    const bad = filedDocumentProblem(chosen);
    if (bad) return void toast.error(bad);
    setBusy(true);
    try {
      setFile(await fileDocument(supabase as unknown as FiledDocumentsClient, await getCurrentOrganizationId(), "supplier_quote", chosen, link.inboundEmailId ?? null));
    } catch (error) {
      toast.error(friendlyError(error, "Couldn't file that document."));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!supplierName.trim()) return void toast.error("Enter the supplier.");
    if (!need.trim()) return void toast.error("Say what the quote is for.");
    if (total === null || lines.some((l) => !l.description.trim())) return void toast.error("Check each line: a description, a qty over 0 and a unit price.");
    setBusy(true);
    let jobId: string | null = null;
    if (jobNo.trim()) {
      const found = await findJob(db, jobNo);
      if (found.status !== "ready" || !found.value) {
        setBusy(false);
        return void toast.error(`No job ${jobNo.trim()} was found.`);
      }
      jobId = found.value.id;
    }
    requestId.current ??= newRequestId();
    const result = await recordQuote(db, {
      supplierName, supplierRef, quoteDate, validUntil: validUntil || null, leadTimeDays: lead, need, jobId, purchaseOrderId: null, lines,
      filedDocumentId: file?.id ?? null, inboundEmailId: link.inboundEmailId, graphAttachmentId: link.graphAttachmentId, requestId: requestId.current,
    });
    setBusy(false);
    if (!result.ok) return void toast.error(result.message);
    requestId.current = null;
    toast.success(`Quote from ${supplierName.trim()} saved`);
    onSaved();
  }

  return (
    <section data-testid="quote-form" className="space-y-3 rounded-lg border p-3">
      <h2 className="font-semibold">Record a supplier quote</h2>
      {link.inboundEmailId ? <p role="status" className="text-slate-600">From an email: the quote will be linked to it.</p> : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 sm:col-span-2"><span className="block text-slate-600">What it is for (quotes with the same text are compared)</span>
          <Input list="quote-needs" maxLength={300} value={need} onChange={(e) => setNeed(e.target.value)} />
          <datalist id="quote-needs">{needs.map((n) => <option key={n} value={n} />)}</datalist>
        </label>
        <label className="space-y-1"><span className="block text-slate-600">Supplier</span><Input maxLength={200} value={supplierName} onChange={(e) => setSupplierName(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">Their quote no. (optional)</span><Input maxLength={100} value={supplierRef} onChange={(e) => setSupplierRef(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">Quote date</span><Input type="date" value={quoteDate} onChange={(e) => setQuoteDate(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">Valid until (optional)</span><Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">Lead time in days (optional)</span><Input inputMode="numeric" maxLength={3} value={lead} onChange={(e) => setLead(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">Job no. (optional)</span><Input maxLength={50} value={jobNo} onChange={(e) => setJobNo(e.target.value)} /></label>
      </div>
      <table className="w-full text-left">
        <thead><tr className="text-slate-500"><th>Description</th><th>Qty</th><th>Unit price £</th><th>Net £</th><th /></tr></thead>
        <tbody>
          {lines.map((l) => {
            const net = lineNetPence(l.qty, l.unitPrice);
            return (
              <tr key={l.key} className="border-t">
                <td><Input aria-label="Description" maxLength={500} className="h-8" value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} /></td>
                <td><Input aria-label="Qty" inputMode="decimal" className="h-8 w-20" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} /></td>
                <td><Input aria-label="Unit price" inputMode="decimal" className="h-8 w-24" value={l.unitPrice} onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} /></td>
                <td>{net === null ? "-" : penceToPounds(net)}</td>
                <td>{lines.length > 1 ? <Button type="button" size="sm" variant="ghost" onClick={() => setLines((c) => c.filter((x) => x.key !== l.key))}>Remove</Button> : null}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setLines((c) => [...c, blank()])}>Add line</Button>
        <span className="ml-auto font-medium">Total £{total === null ? "-" : penceToPounds(total)} ex VAT</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-slate-600">File:</span>{file ? <span>{file.file_name}</span> : <span className="text-slate-500">none</span>}
        <input ref={upload} type="file" accept="application/pdf,image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => void onUpload(e.target.files)} />
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => upload.current?.click()}>Upload file</Button>
      </div>
      <div className="flex gap-2">
        <Button disabled={busy} className="bg-brand text-brand-ink" onClick={() => void save()}>{busy ? "Saving…" : "Save quote"}</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </section>
  );
}
