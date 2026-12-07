"use client";

/**
 * Customer complaints screen (Track F, proposal p195), route /jobs/complaints. Shown only while the company has Customer complaints switched on
 * and the person is admin or office. Record a customer's complaint or return against the job, invoice and delivery note from that customer, say
 * what is wrong, the qty and whether a return is wanted; Raise NCR adds a Problem (reason quality) on the job, so it shows on the job and in the
 * NCR register; Close ends it with a note.
 *
 * Inputs: the query ?email=&attachment= (Track A / Track C ids). Outputs: guarded database calls only (lib/complaints/store.ts). A missing
 * database update shows "not available yet" and changes nothing.
 * Must not change: nothing is sent to the customer and no credit, refund or price is made here; clearing the NCR stays on the job.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { type Complaint, STAGE_LABELS, complaintActions, complaintStage, qtyProblem, sortComplaints } from "@/lib/complaints/complaints";
import {
  type Choice, type CustomerRecords, closeComplaint, findRecord, loadComplaints, loadCustomerRecords, loadCustomers, loadRefs, raiseComplaintNcr, recordComplaint,
} from "@/lib/complaints/store";
import { fmtDate, toDateInput } from "@/lib/dates";
import { type FiledDocument, type FiledDocumentsClient, fileDocument, filedDocumentProblem } from "@/lib/filed-documents";
import { friendlyError } from "@/lib/friendly-error";
import { supabase } from "@/lib/supabase";
import { getCurrentOrganizationId } from "@/lib/supabase-business";
import { type Db, newRequestId } from "@/lib/supplier-side/db";
import { inboxLinkFromQuery } from "@/lib/supplier-side/email-link";
import { COMPLAINTS_ON_MARKER, canUseSupplierSide } from "@/lib/supplier-side/switches";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

export function ComplaintsScreen() {
  const on = useCompanyUiSwitch(COMPLAINTS_ON_MARKER);
  const { activeRole } = useUser();
  if (!canUseSupplierSide(activeRole)) return <p className="p-4">Customer complaints are for admin and office staff.</p>;
  if (!on) return <p className="p-4">Customer complaints is switched off for your company. An admin can switch it on in Settings, under Supplier and quality.</p>;
  if (!supabase) return <p className="p-4">Customer complaints need a connection.</p>;
  return <ComplaintsBody db={supabase as unknown as Db} />;
}

function ComplaintsBody({ db }: { db: Db }) {
  const [state, setState] = useState<"loading" | "ready" | "error" | "unavailable">("loading");
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [refs, setRefs] = useState<Map<string, string>>(new Map());
  const [adding, setAdding] = useState(false);
  const link = useMemo(() => inboxLinkFromQuery(typeof window === "undefined" ? "" : window.location.search), []);

  const load = useCallback(async () => {
    setState("loading");
    const loaded = await loadComplaints(db);
    if (loaded.status !== "ready") return setState(loaded.status);
    setComplaints(sortComplaints(loaded.value));
    setRefs(await loadRefs(db, loaded.value));
    setState("ready");
  }, [db]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (link.inboundEmailId) setAdding(true); }, [link]);

  return (
    <div className="space-y-4 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Customer complaints</h1>
        <Button className="bg-brand text-brand-ink" onClick={() => setAdding(true)}>Record complaint</Button>
      </div>
      <p className="text-slate-600">Raise NCR adds a quality Problem on the job; it shows in the <Link className="underline" href="/jobs/ncr">NCR register</Link> and is cleared on the job as today. Nothing is sent to the customer from here.</p>
      {state === "loading" ? <p className="text-slate-500">Loading complaints…</p> : null}
      {state === "unavailable" ? <p role="status">Customer complaints isn&apos;t available yet: the database update hasn&apos;t been applied.</p> : null}
      {state === "error" ? <p role="alert" className="text-red-700">Complaints can&apos;t be read right now. <Button variant="link" className="h-auto p-0" onClick={() => void load()}>Retry</Button></p> : null}
      {state === "ready" && adding ? <ComplaintForm db={db} link={link} onCancel={() => setAdding(false)} onSaved={() => { setAdding(false); void load(); }} /> : null}
      {state === "ready" ? (
        complaints.length ? (
          <div className="space-y-2">{complaints.map((c) => <ComplaintCard key={c.id} db={db} complaint={c} refs={refs} onChanged={load} />)}</div>
        ) : <p className="text-slate-600">No complaints yet. Press Record complaint to add one.</p>
      ) : null}
    </div>
  );
}

function ComplaintCard({ db, complaint: c, refs, onChanged }: { db: Db; complaint: Complaint; refs: Map<string, string>; onChanged: () => Promise<void> }) {
  const stage = complaintStage(c);
  const can = complaintActions(c);
  const [busy, setBusy] = useState(false);
  const [jobNo, setJobNo] = useState("");
  const [closing, setClosing] = useState(false);
  const [note, setNote] = useState("");
  const requestId = useRef<string | null>(null);

  async function raise() {
    let jobId: string | null = null;
    if (can.needsJob) {
      const found = await findRecord(db, "job", jobNo);
      if (found.status !== "ready" || !found.value) return void toast.error(jobNo.trim() ? `No job ${jobNo.trim()} was found.` : "Enter the job no. to raise the NCR on.");
      jobId = found.value;
    }
    requestId.current ??= newRequestId();
    setBusy(true);
    const result = await raiseComplaintNcr(db, c.id, jobId, requestId.current);
    setBusy(false);
    if (!result.ok) return void toast.error(result.message);
    requestId.current = null;
    toast.success("NCR raised: a quality Problem is now on the job.");
    await onChanged();
  }

  async function close() {
    setBusy(true);
    const result = await closeComplaint(db, c.id, note);
    setBusy(false);
    if (!result.ok) return void toast.error(result.message);
    setClosing(false);
    toast.success("Complaint closed");
    await onChanged();
  }

  const ref = (id: string | null, word: string) => (id ? `${word} ${refs.get(id) ?? "(not found)"}` : null);
  return (
    <article data-testid="complaint-card" className={`space-y-1 rounded-lg border p-3 ${stage === "closed" ? "opacity-70" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto font-medium">{c.customerName}</p>
        <span className="rounded border px-2 py-0.5 text-xs">{STAGE_LABELS[stage]}</span>
      </div>
      <p className="text-slate-600">Came in {fmtDate(c.receivedOn)}{c.qtyAffected ? ` · qty ${Number(c.qtyAffected)}` : ""} · {c.returnWanted ? "return wanted" : "no return"}</p>
      <p className="whitespace-pre-wrap">{c.whatWrong}</p>
      <p className="text-slate-600">{[ref(c.jobId, "Job"), ref(c.invoiceId, "Invoice"), ref(c.deliveryNoteId, "Delivery note")].filter(Boolean).join(" · ") || "No job, invoice or delivery note picked."}</p>
      {c.jobId ? <Link className="underline" href={`/jobs?job=${encodeURIComponent(c.jobId)}`}>Open the job</Link> : null}
      {c.closeNote ? <p className="text-slate-600">Closed {c.closedAt ? fmtDate(c.closedAt) : ""}: {c.closeNote}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {can.needsJob ? <Input aria-label="Job no. for the NCR" placeholder="Job no." maxLength={50} className="h-8 w-32" value={jobNo} onChange={(e) => setJobNo(e.target.value)} /> : null}
        {can.raiseNcr ? <Button size="sm" className="bg-brand text-brand-ink" disabled={busy} onClick={() => void raise()}>Raise NCR</Button> : null}
        {can.close && !closing ? <Button size="sm" variant="outline" disabled={busy} onClick={() => setClosing(true)}>Close…</Button> : null}
      </div>
      {closing ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="How it was settled" placeholder="How was it settled? (3 to 500 characters)" maxLength={500} className="h-8 w-72" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button size="sm" variant="outline" disabled={busy || note.trim().length < 3} onClick={() => void close()}>Close complaint</Button>
          <Button size="sm" variant="ghost" onClick={() => setClosing(false)}>Cancel</Button>
        </div>
      ) : null}
    </article>
  );
}

function ComplaintForm({ db, link, onSaved, onCancel }: { db: Db; link: ReturnType<typeof inboxLinkFromQuery>; onSaved: () => void; onCancel: () => void }) {
  const [customers, setCustomers] = useState<Choice[]>([]);
  const [customer, setCustomer] = useState("");
  const [records, setRecords] = useState<CustomerRecords>({ jobs: [], invoices: [], deliveryNotes: [] });
  const [receivedOn, setReceivedOn] = useState(() => toDateInput(new Date().toISOString()));
  const [jobNo, setJobNo] = useState("");
  const [invoiceRef, setInvoiceRef] = useState("");
  const [dnNumber, setDnNumber] = useState("");
  const [whatWrong, setWhatWrong] = useState("");
  const [qty, setQty] = useState("");
  const [returnWanted, setReturnWanted] = useState(false);
  const [file, setFile] = useState<FiledDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const customerId = useMemo(() => customers.find((c) => c.label.trim().toLowerCase() === customer.trim().toLowerCase())?.id ?? null, [customers, customer]);

  useEffect(() => { void loadCustomers(db).then((r) => { if (r.status === "ready") setCustomers(r.value); }); }, [db]);
  useEffect(() => {
    const name = customer.trim();
    if (!name) return;
    const t = setTimeout(() => { void loadCustomerRecords(db, name).then((r) => { if (r.status === "ready") setRecords(r.value); }); }, 300);
    return () => clearTimeout(t);
  }, [db, customer]);

  async function onUpload(picked: FileList | null) {
    const chosen = picked?.[0];
    if (upload.current) upload.current.value = "";
    if (!chosen || !supabase) return;
    const bad = filedDocumentProblem(chosen);
    if (bad) return void toast.error(bad);
    setBusy(true);
    try {
      setFile(await fileDocument(supabase as unknown as FiledDocumentsClient, await getCurrentOrganizationId(), "complaint", chosen, link.inboundEmailId ?? null));
    } catch (error) {
      toast.error(friendlyError(error, "Couldn't file that document."));
    } finally {
      setBusy(false);
    }
  }

  async function resolve(kind: "job" | "invoice" | "delivery_note", typed: string, word: string): Promise<{ ok: true; id: string | null } | { ok: false }> {
    if (!typed.trim()) return { ok: true, id: null };
    const found = await findRecord(db, kind, typed);
    if (found.status === "ready" && found.value) return { ok: true, id: found.value };
    toast.error(`No ${word} ${typed.trim()} was found.`);
    return { ok: false };
  }

  async function save() {
    if (!customer.trim()) return void toast.error("Enter the customer.");
    if (whatWrong.trim().length < 3) return void toast.error("Say what is wrong.");
    const badQty = qtyProblem(qty);
    if (badQty) return void toast.error(badQty);
    setBusy(true);
    const job = await resolve("job", jobNo, "job");
    const invoice = job.ok ? await resolve("invoice", invoiceRef, "invoice") : job;
    const dn = invoice.ok ? await resolve("delivery_note", dnNumber, "delivery note") : invoice;
    if (!job.ok || !invoice.ok || !dn.ok) return void setBusy(false);
    requestId.current ??= newRequestId();
    const result = await recordComplaint(db, {
      customerId, customerName: customer, receivedOn, jobId: job.id, invoiceId: invoice.id, deliveryNoteId: dn.id, whatWrong, qty, returnWanted,
      filedDocumentId: file?.id ?? null, inboundEmailId: link.inboundEmailId, inboundAttachmentId: link.inboundAttachmentId, requestId: requestId.current,
    });
    setBusy(false);
    if (!result.ok) return void toast.error(result.message);
    requestId.current = null;
    toast.success(`Complaint from ${customer.trim()} saved`);
    onSaved();
  }

  return (
    <section data-testid="complaint-form" className="space-y-3 rounded-lg border p-3">
      <h2 className="font-semibold">Record a complaint or return</h2>
      {link.inboundEmailId ? <p role="status" className="text-slate-600">From an email: the complaint will be linked to it.</p> : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1"><span className="block text-slate-600">Customer</span>
          <Input list="complaint-customers" maxLength={200} value={customer} onChange={(e) => setCustomer(e.target.value)} />
          <datalist id="complaint-customers">{customers.map((c) => <option key={c.id} value={c.label} />)}</datalist>
        </label>
        <label className="space-y-1"><span className="block text-slate-600">Came in on</span><Input type="date" value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-slate-600">Job no. (optional)</span>
          <Input list="complaint-jobs" maxLength={50} value={jobNo} onChange={(e) => setJobNo(e.target.value)} />
          <datalist id="complaint-jobs">{records.jobs.map((r) => <option key={r.id} value={r.label} />)}</datalist>
        </label>
        <label className="space-y-1"><span className="block text-slate-600">Invoice (optional)</span>
          <Input list="complaint-invoices" maxLength={50} value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} />
          <datalist id="complaint-invoices">{records.invoices.map((r) => <option key={r.id} value={r.label} />)}</datalist>
        </label>
        <label className="space-y-1"><span className="block text-slate-600">Delivery note (optional)</span>
          <Input list="complaint-dns" maxLength={50} value={dnNumber} onChange={(e) => setDnNumber(e.target.value)} />
          <datalist id="complaint-dns">{records.deliveryNotes.map((r) => <option key={r.id} value={r.label} />)}</datalist>
        </label>
        <label className="space-y-1"><span className="block text-slate-600">Qty affected (optional)</span><Input inputMode="decimal" maxLength={12} value={qty} onChange={(e) => setQty(e.target.value)} /></label>
        <label className="space-y-1 sm:col-span-2"><span className="block text-slate-600">What is wrong</span>
          <Textarea maxLength={2000} rows={3} value={whatWrong} onChange={(e) => setWhatWrong(e.target.value)} />
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={returnWanted} onChange={(e) => setReturnWanted(e.target.checked)} /> The customer wants to return parts</label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-slate-600">Photo or file:</span>{file ? <span>{file.file_name}</span> : <span className="text-slate-500">none</span>}
        <input ref={upload} type="file" accept="application/pdf,image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => void onUpload(e.target.files)} />
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => upload.current?.click()}>Upload file</Button>
      </div>
      <div className="flex gap-2">
        <Button disabled={busy} className="bg-brand text-brand-ink" onClick={() => void save()}>{busy ? "Saving…" : "Save complaint"}</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </section>
  );
}
