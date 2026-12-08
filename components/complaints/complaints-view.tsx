"use client";

/**
 * Customer complaints and returns (/customers/complaints), behind the company switch complaints:on (OFF by default) and admin and office only.
 * Inputs: the confirmed company switch, the rows read by lib/complaints/store, and ?email=<inbox e-mail id> (the inbox's "New complaint from
 * this email" link). Outputs: the list, a detail panel (status, links, quantity, return wanted, Raise NCR, Close with a note, admin Reopen,
 * Draft reply, files) and the New complaint dialogs.
 * Must not change: with the switch off nothing is read and nothing is shown but the notice; every write is one of p198's RPCs; Raise NCR asks
 * first and goes only through raise_complaint_ncr; closing asks for a note; only an admin sees Reopen; Draft reply only OPENS the send box
 * (components/email/send-email-button.tsx), whose own Send click is the only send.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { CloseComplaintDialog, ComplaintFormDialog, InboxPickerDialog, LinkSelects, QtyReturnFields, SELECT } from "@/components/complaints/complaint-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DocumentAttachments } from "@/components/document-attachments";
import { SendEmailDialog, type SendEmailRequest } from "@/components/email/send-email-button";
import { RoleGate } from "@/components/role-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useCompanyProfile } from "@/lib/company";
import {
  COMPLAINTS_NOT_READY, COMPLAINTS_OFF_NOTICE, COMPLAINTS_ON_MARKER, EMPTY_DRAFT, SETTABLE_STATUSES, canReopenComplaints, complaintReplyRequest,
  detailsOf, draftFromInboxEmail, kindLabel, newRequestId, raiseNcrBlocker, statusLabel, type Complaint, type ComplaintDetails, type ComplaintDraft,
  type InboxEmail, type SettableStatus,
} from "@/lib/complaints/complaints";
import {
  CLOSED_CAP_NOTICE, addMissingLinks, attemptSave, closedHistoryCapped, closeComplaint, complaintErrorText, loadComplaints, mergeLinkOptions, loadInboxChoices, loadInboxEmail, loadLinkOptions, raiseComplaintNcr, reopenComplaint,
  setComplaintStatus, updateComplaint, type InboxChoice, type LinkOptions,
} from "@/lib/complaints/store";
import { fmtDate } from "@/lib/dates";
import { DEMO_MODE } from "@/lib/demo";
import { supabase } from "@/lib/supabase";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

const NO_OPTIONS: LinkOptions = { customers: [], jobs: [], invoices: [], deliveryNotes: [] };

export function ComplaintsView({ fromEmailId }: { fromEmailId?: string | null }) {
  return (
    <RoleGate allowed={["admin", "office"]}>
      <ComplaintsBody fromEmailId={fromEmailId ?? null} />
    </RoleGate>
  );
}

function ComplaintsBody({ fromEmailId }: { fromEmailId: string | null }) {
  const on = useCompanyUiSwitch(COMPLAINTS_ON_MARKER);
  const available = !DEMO_MODE && Boolean(supabase);
  const { profile: company } = useCompanyProfile();
  const { activeRole } = useUser();
  const [rows, setRows] = useState<Complaint[] | null>(null);
  const [state, setState] = useState<"idle" | "ready" | "unavailable" | "error">("idle");
  const [options, setOptions] = useState<LinkOptions>(NO_OPTIONS);
  const [optionsLoaded, setOptionsLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ComplaintDraft | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [choices, setChoices] = useState<InboxChoice[] | null>(null);
  const [choicesError, setChoicesError] = useState<string | null>(null);
  const [reply, setReply] = useState<SendEmailRequest | null>(null);
  const [confirmNcr, setConfirmNcr] = useState(false);
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const ncrKeys = useRef(new Map<string, string>());
  const openedEmail = useRef<string | null>(null);
  const triedLinks = useRef(new Set<string>());

  const reload = useCallback(async () => {
    if (!supabase) return;
    try {
      const result = await loadComplaints(supabase);
      if (!result.available) return setState("unavailable");
      setRows(result.rows);
      setState("ready");
    } catch (err) {
      console.error(err);
      setState("error");
    }
  }, []);

  useEffect(() => {
    if (!on || !available || !supabase) return;
    void reload();
    void loadLinkOptions(supabase).then((loaded) => { setOptions(loaded); setOptionsLoaded(true); }).catch((err) => console.error(err));
  }, [on, available, reload]);

  // A linked record older than the lists' first 200 is read by id, so it shows by name instead of "None".
  useEffect(() => {
    if (!optionsLoaded || !rows?.length || !supabase) return;
    void addMissingLinks(supabase, options, rows, triedLinks.current)
      .then((extra) => { if (extra) setOptions((current) => mergeLinkOptions(current, extra)); })
      .catch((err) => console.error(err));
  }, [optionsLoaded, rows, options]);

  const customerByEmail = useCallback((address: string | null) => {
    const match = options.customers.filter((c) => address && c.email?.trim().toLowerCase() === address.trim().toLowerCase());
    return match.length === 1 ? match[0].id : null;
  }, [options.customers]);

  const startFromEmail = useCallback((email: InboxEmail) => {
    setPicking(false);
    setSourceLabel(email.subject?.trim() || "(no subject)");
    setDraft(draftFromInboxEmail(email, customerByEmail(email.from_address)));
  }, [customerByEmail]);

  // The inbox's link: /customers/complaints?email=<id> opens the form filled from that e-mail (once).
  useEffect(() => {
    if (!on || state !== "ready" || !fromEmailId || openedEmail.current === fromEmailId || !supabase) return;
    openedEmail.current = fromEmailId;
    const existing = rows?.find((c) => c.inbound_email_id === fromEmailId);
    if (existing) { setSelectedId(existing.id); return; }
    void loadInboxEmail(supabase, fromEmailId).then((email) => {
      if (email) startFromEmail(email);
      else toast.error("That inbox e-mail can't be found.");
    }).catch((err) => toast.error(complaintErrorText(err)));
  }, [on, state, fromEmailId, rows, startFromEmail]);

  async function openPicker() {
    if (!supabase) return;
    setPicking(true);
    setChoices(null);
    setChoicesError(null);
    try {
      setChoices(await loadInboxChoices(supabase));
    } catch (err) {
      setChoicesError(complaintErrorText(err));
    }
  }

  const selected = useMemo(() => rows?.find((c) => c.id === selectedId) ?? null, [rows, selectedId]);
  const names = useMemo(() => ({
    customer: new Map(options.customers.map((c) => [c.id, c.name])),
    customerEmail: new Map(options.customers.map((c) => [c.id, c.email])),
    job: new Map(options.jobs.map((j) => [j.id, j.job_no ?? ""])),
    invoice: new Map(options.invoices.map((i) => [i.id, i.invoice_ref ?? ""])),
    deliveryNote: new Map(options.deliveryNotes.map((d) => [d.id, d.dn_number ?? ""])),
  }), [options]);

  /** Runs a write and says how it went. True only when it saved: a dialog that asked for it closes on that, so a failed save keeps what was typed. */
  async function run(action: () => Promise<void>, done: string): Promise<boolean> {
    setBusy(true);
    const result = await attemptSave(action);
    if (!result.saved) {
      toast.error(complaintErrorText(result.error));
      setBusy(false);
      return false;
    }
    toast.success(done);
    await reload(); // never throws: it shows its own error state
    setBusy(false);
    return true;
  }

  function raiseNcr(complaint: Complaint) {
    if (!supabase) return;
    // One request key per complaint while the page is open: a retry after a lost answer returns the same NCR.
    const key = ncrKeys.current.get(complaint.id) ?? newRequestId();
    ncrKeys.current.set(complaint.id, key);
    void run(async () => { await raiseComplaintNcr(supabase!, complaint.id, key); }, "NCR raised. It is in the NCR register as a quality Problem on the job.");
    setConfirmNcr(false);
  }

  function draftReply(complaint: Complaint) {
    setReply(complaintReplyRequest(complaint, {
      companyName: company?.name ?? "",
      customerName: complaint.customer_id ? names.customer.get(complaint.customer_id) : null,
      customerEmail: complaint.customer_id ? names.customerEmail.get(complaint.customer_id) : null,
      jobNo: complaint.job_id ? names.job.get(complaint.job_id) : null,
      invoiceRef: complaint.invoice_id ? names.invoice.get(complaint.invoice_id) : null,
    }));
  }

  if (!on) return <p className="text-sm text-slate-500">{COMPLAINTS_OFF_NOTICE}</p>;
  if (!available) return <p className="text-sm text-slate-500">Complaints are not available in this mode.</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Complaints and returns</h1>
          <p className="mt-2 text-sm text-slate-500">Customer complaints and returns, linked to the customer, job and invoice. Raise an NCR from one, and reply from here.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="min-h-11" disabled={state !== "ready"} onClick={() => void openPicker()}>New complaint from an e-mail</Button>
          <Button className="min-h-11" disabled={state !== "ready"} onClick={() => { setSourceLabel(null); setDraft({ ...EMPTY_DRAFT }); }}>New complaint</Button>
        </div>
      </div>

      {state === "unavailable" ? <p className="text-sm text-slate-500">{COMPLAINTS_NOT_READY}</p>
        : state === "error" ? <p className="text-sm text-slate-500">Complaints can&apos;t be read right now.</p>
        : state !== "ready" || !rows ? <Skeleton className="h-60" />
        : !rows.length ? <p className="text-sm text-slate-500">No complaints or returns yet.</p> : (<>
          {closedHistoryCapped(rows) ? <p data-testid="complaints-closed-cap" className="text-sm text-slate-500">{CLOSED_CAP_NOTICE}</p> : null}
          <Table>
            <TableHeader><TableRow>
              {["Logged", "Type", "Customer", "Job", "Status", "NCR", "Description"].map((h) => <TableHead key={h}>{h}</TableHead>)}
            </TableRow></TableHeader>
            <TableBody>
              {rows.map((c) => (
                <TableRow key={c.id} className={c.id === selectedId ? "bg-slate-50" : "cursor-pointer"} onClick={() => setSelectedId(c.id)}>
                  <TableCell>{fmtDate(c.created_at)}</TableCell>
                  <TableCell>{kindLabel(c.kind)}</TableCell>
                  <TableCell>{(c.customer_id && names.customer.get(c.customer_id)) || c.customer_email || ""}</TableCell>
                  <TableCell>{(c.job_id && names.job.get(c.job_id)) || ""}</TableCell>
                  <TableCell><Badge variant={c.status === "open" ? "default" : "secondary"}>{statusLabel(c.status)}</Badge></TableCell>
                  <TableCell>{c.ncr_problem_id ? "Raised" : ""}</TableCell>
                  <TableCell className="max-w-md truncate">{c.description}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>)}

      {selected ? (
        <ComplaintDetail
          key={selected.id}
          complaint={selected}
          options={options}
          busy={busy}
          canReopen={canReopenComplaints(activeRole)}
          onStatus={(status) => void run(() => setComplaintStatus(supabase!, selected.id, status), "Status saved")}
          onDetails={(details) => void run(() => updateComplaint(supabase!, selected.id, details), "Details saved")}
          onRaiseNcr={() => setConfirmNcr(true)}
          onClose={() => setClosing(true)}
          onReopen={() => void run(() => reopenComplaint(supabase!, selected.id), "Complaint reopened")}
          onDraftReply={() => draftReply(selected)}
        />
      ) : null}

      <ComplaintFormDialog
        draft={draft}
        sourceLabel={sourceLabel}
        options={options}
        onClose={() => setDraft(null)}
        onSaved={(created) => {
          setDraft(null);
          setSelectedId(created.id);
          toast.success(created.repeat ? "This complaint was already saved. It is open below." : "Complaint saved");
          void reload();
        }}
      />
      <InboxPickerDialog open={picking} choices={choices} error={choicesError} onClose={() => setPicking(false)} onPick={startFromEmail} />
      <ConfirmDialog
        open={confirmNcr && Boolean(selected)}
        title="Raise an NCR?"
        description={`This adds a quality Problem to job ${selected?.job_id ? names.job.get(selected.job_id) || "" : ""} in the NCR register, linked to this complaint.`}
        confirmLabel="Raise NCR"
        busy={busy}
        onConfirm={() => selected && raiseNcr(selected)}
        onCancel={() => setConfirmNcr(false)}
      />
      <CloseComplaintDialog
        open={closing && Boolean(selected)}
        busy={busy}
        onClose={() => setClosing(false)}
        onConfirm={(note) => selected && void run(() => closeComplaint(supabase!, selected.id, note), "Complaint closed").then((saved) => { if (saved) setClosing(false); })}
      />
      <SendEmailDialog request={reply} onClose={() => setReply(null)} />
    </div>
  );
}

function ComplaintDetail({ complaint, options, busy, canReopen, onStatus, onDetails, onRaiseNcr, onClose, onReopen, onDraftReply }: {
  complaint: Complaint;
  options: LinkOptions;
  busy: boolean;
  canReopen: boolean;
  onStatus: (status: SettableStatus) => void;
  onDetails: (details: ComplaintDetails) => void;
  onRaiseNcr: () => void;
  onClose: () => void;
  onReopen: () => void;
  onDraftReply: () => void;
}) {
  const saved = detailsOf(complaint);
  const [details, setDetails] = useState<ComplaintDetails>(saved);
  const changed = (Object.keys(saved) as Array<keyof ComplaintDetails>).some((k) => details[k] !== saved[k]);
  const closed = complaint.status === "closed";
  const blocker = raiseNcrBlocker(complaint);

  return (
    <Card>
      <CardContent className="space-y-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{kindLabel(complaint.kind)} logged {fmtDate(complaint.created_at)}</h2>
            {complaint.customer_email ? <p className="text-sm text-slate-500">{complaint.customer_email}</p> : null}
          </div>
          {closed ? <Badge variant="secondary">{statusLabel(complaint.status)}</Badge> : (
            <label className="text-sm">Status
              <select className={SELECT} value={complaint.status} disabled={busy} onChange={(e) => onStatus(e.target.value as SettableStatus)}>
                {SETTABLE_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </label>
          )}
        </div>
        <p className="whitespace-pre-wrap text-sm">{complaint.description}</p>
        {closed ? (
          <div className="rounded-md border bg-slate-50 p-3 text-sm" data-testid="complaint-closed">
            <p className="font-medium">Closed {complaint.closed_at ? fmtDate(complaint.closed_at) : ""}</p>
            {complaint.close_note ? <p className="whitespace-pre-wrap text-slate-600">{complaint.close_note}</p> : null}
            {canReopen ? <Button className="mt-2" variant="outline" data-testid="complaint-reopen" disabled={busy} onClick={onReopen}>Reopen</Button>
              : <p className="mt-1 text-xs text-slate-500">Only an admin can reopen it.</p>}
          </div>
        ) : (
          <>
            <LinkSelects options={options} value={details} onChange={(links) => setDetails({ ...details, ...links })} />
            <QtyReturnFields value={details} onChange={(next) => setDetails({ ...details, ...next })} />
          </>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {closed ? null : <Button variant="outline" disabled={busy || !changed} onClick={() => onDetails(details)}>Save details</Button>}
          <Button variant="outline" data-testid="complaint-raise-ncr" disabled={busy || Boolean(blocker) || changed} onClick={onRaiseNcr}>Raise NCR</Button>
          {closed ? null : <Button variant="outline" data-testid="complaint-close" disabled={busy || changed} onClick={onClose}>Close</Button>}
          <Button data-testid="complaint-draft-reply" disabled={busy} onClick={onDraftReply}>Draft reply</Button>
        </div>
        {complaint.ncr_problem_id ? <p className="text-xs text-slate-500">An NCR has been raised{complaint.ncr_raised_at ? ` on ${fmtDate(complaint.ncr_raised_at)}` : ""}: it is in the NCR register as a quality Problem on the job.</p>
          : blocker ? <p className="text-xs text-slate-500">{blocker}</p> : null}
        <p className="text-xs text-slate-500">Draft reply opens the e-mail for you to check and change. Nothing is sent until you click Send.</p>
        <DocumentAttachments parent={{ kind: "complaint", id: complaint.id }} canRemove
          removeBlockedReason={closed ? "This complaint is closed, so its files are kept. An admin can reopen it." : null} />
      </CardContent>
    </Card>
  );
}
