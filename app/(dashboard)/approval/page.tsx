"use client";

/** Approval Queue presentation toggle. Existing review, audit and send handlers remain in this route.
 * PR 10: with an e-mail provider connected, every draft gets "Approve and send" (sent only from that click and its confirmation, by
 * POST /api/email/approve or the chase route), and Copy / Open in email app / Mark as Sent Manually are shown only without a provider. */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle, Clipboard, Info, Mail, Send, XCircle } from "lucide-react";

import { ConnectedChaseApproval } from "@/components/chase/connected-approval";
import { ColumnToggle } from "@/components/column-toggle";
import { ReopenApprovals } from "@/components/reopen-approvals";
import { Badge } from "@/components/ui/badge";
import { ApprovalRedesign } from "@/components/approval/approval-redesign";
import { APPROVAL_GUIDANCE } from "@/lib/approval-guidance";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { RoleGate } from "@/components/role-gate";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { auditEvent } from "@/lib/audit";
import { fmtDate, fmtDateTime, nowIso } from "@/lib/dates";
import { friendlyError } from "@/lib/friendly-error";
import { MANUAL_AFTER_FAILURE_TEXT, awaitingApproval, documentDraftNote, manualAfterApproveFailure, needsChecking } from "@/lib/approval-queue";
import { useEmailProviderConnected } from "@/lib/email/provider-connected";
import { OUTCOME_TEXT, SENT_TEXT, type SentProvider } from "@/components/email/send-email-button";
import { NeedsChecking, SendViaResendButton, type NeedsCheckingItem } from "@/components/approval-recovery";
import { useColumnVisibility } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";
import { useSaving } from "@/lib/use-saving";
import { PRODUCT } from "@/lib/product";

type ApprovalTone = "red" | "amber" | "blue";

type ApprovalItem = {
  id: string;
  badge: string;
  tone: ApprovalTone;
  customer: string;
  detail: string;
  drafted: string;
  to: string;
  subject: string;
  body: string;
  /** 138: a chase step's draft (a chase_sends row points at it): it can be approved and sent from here. */
  chase: boolean;
  canApprove: boolean;
  type: string;
  /** An earlier send of this record was refused for certain (a 'failed' history row): the admin may choose Resend for it. */
  failedBefore: boolean;
  related: string;
};

type SentItem = { id: string; customer: string; when: string; status: string };

const toneStyles: Record<ApprovalTone, { badge: string; button: string }> = {
  red: { badge: "bg-red-600 text-white", button: "bg-red-600 text-white hover:bg-red-700" },
  amber: { badge: "bg-amber-500 text-white", button: "bg-amber-500 text-white hover:bg-amber-600" },
  blue: { badge: "bg-blue-600 text-white", button: "bg-blue-600 text-white hover:bg-blue-700" },
};

const TYPE_LABEL: Record<string, string> = {
  invoice: "INVOICE", quote: "QUOTE", sales_order: "SALES ORDER", purchase_order: "PURCHASE ORDER", delivery_note: "DELIVERY NOTE", rfq: "RFQ", job: "JOB", general: "GENERAL",
};

const SKIP_DAYS = 7;

function updateSharedApprovalCount(count: number) {
  window.dispatchEvent(new CustomEvent("approval-count-change", { detail: count }));
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function toApproval(row: any): ApprovalItem {
  const type = String(row.related_to_type || "general");
  return {
    id: String(row.id),
    badge: TYPE_LABEL[type] ?? "DRAFT",
    tone: type === "invoice" ? "amber" : "blue",
    customer: row.to_name || row.to_email || "Recipient",
    detail: row.subject || "",
    drafted: row.drafted_at ? fmtDate(row.drafted_at) : "",
    to: row.to_email || "",
    subject: row.subject || "",
    body: row.body || "",
    chase: false,
    failedBefore: false,
    related: String(row.related_to_id ?? ""),
    type,
    canApprove: String(row.related_to_id ?? "").startsWith("customer_statement:") || (type === "invoice" && row.drafted_by === null),
  };
}

export default function ApprovalPage() {
  const redesign = useCompanyUiSwitch("ui-approval-v2:on");
  // True only when the company has a provider: then every draft is approved and sent from here and the manual ways are hidden.
  const connected = useEmailProviderConnected() === true;
  const { saving, run } = useSaving();
  const { isVisible } = useColumnVisibility("approvals");
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [recent, setRecent] = useState<SentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<ApprovalItem | null>(null);
  const [editTo, setEditTo] = useState("");
  const [editSubject, setEditSubject] = useState("");
  const [editBody, setEditBody] = useState("");
  const [previewItem, setPreviewItem] = useState<ApprovalItem | null>(null);
  // Drafts whose "Approve and send" was refused for certain: their manual ways are shown again, so a draft is never stuck.
  const [manualIds, setManualIds] = useState<ReadonlySet<string>>(new Set());
  const [approving, setApproving] = useState<ApprovalItem | null>(null);
  const [approveSubject, setApproveSubject] = useState("");
  const [approveBody, setApproveBody] = useState("");
  const [noProvider, setNoProvider] = useState<string | null>(null);
  const [checking, setChecking] = useState<NeedsCheckingItem[]>([]);
  const [resendAvailable, setResendAvailable] = useState(false);
  const [isAdminUser, setIsAdminUser] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (!supabase) throw new Error("Supabase is not configured.");
      const [drafts, sent] = await Promise.all([
        awaitingApproval(supabase.from("email_history").select("id, to_email, to_name, subject, body, related_to_type, related_to_id, drafted_by, drafted_at, skipped_until"))
          .order("drafted_at", { ascending: false }),
        supabase
          .from("email_history")
          .select("id, to_email, to_name, status, sent_at, drafted_at")
          .in("status", ["sent_manually", "sent_via_system"])
          .order("sent_at", { ascending: false, nullsFirst: false })
          .limit(5),
      ]);
      if (drafts.error) throw drafts.error;
      if (sent.error) throw sent.error;
      const items = (drafts.data ?? []).map(toApproval);
      // 138: which drafts are chase drafts (before 138 the table is missing and none are).
      if (items.length) {
        const chase = await supabase.from("chase_sends").select("draft_history_id").in("draft_history_id", items.map((item) => item.id));
        const ids = new Set(chase.error ? [] : (chase.data ?? []).map((row: any) => String(row.draft_history_id)));
        for (const item of items) item.chase = ids.has(item.id);
      }
      // Earlier refused sends (status 'failed') for these records, and the held ones (unknown / stuck sending). Reads only.
      if (items.length) {
        const failed = await supabase.from("email_history").select("related_to_id").eq("status", "failed").in("related_to_id", items.map((item) => item.related).filter(Boolean));
        const failedIds = new Set(failed.error ? [] : (failed.data ?? []).map((row: any) => String(row.related_to_id)));
        for (const item of items) item.failedBefore = failedIds.has(item.related);
      }
      const held = await needsChecking(supabase.from("email_history").select("id, to_email, subject, status, related_to_type, drafted_at")).order("drafted_at", { ascending: false });
      setChecking(held.error ? [] : (held.data ?? []).map((row: any) => ({ id: String(row.id), to: row.to_email || "Recipient", subject: row.subject || "", status: String(row.status), related: String(row.related_to_type ?? ""), drafted: row.drafted_at ? fmtDate(row.drafted_at) : "" })));
      const options = await fetch("/api/email/provider-options").then((r) => (r.ok ? r.json() : { resend: false, admin: false })).catch(() => ({ resend: false, admin: false }));
      setResendAvailable(options.resend === true);
      setIsAdminUser(options.admin === true);
      setApprovals(items);
      updateSharedApprovalCount(items.length);
      // p184's delivery marks, read separately so a database without p184 still shows the list.
      const marks = new Map<string, { s: string | null; r: string | null }>();
      try {
        const ids = (sent.data ?? []).map((row: any) => String(row.id));
        const d = ids.length ? await supabase.from("email_history").select("id, delivery_status, delivery_reason").in("id", ids) : null;
        if (d && !d.error) for (const row of (d.data ?? []) as any[]) marks.set(String(row.id), { s: row.delivery_status ?? null, r: row.delivery_reason ?? null });
      } catch { /* no marks */ }
      setRecent((sent.data ?? []).map((row: any) => ({
        id: String(row.id),
        customer: row.to_name || row.to_email || "Recipient",
        when: fmtDateTime(row.sent_at || row.drafted_at),
        status: row.status === "sent_via_system" ? (marks.get(String(row.id))?.s === "not_delivered" ? `Not delivered${marks.get(String(row.id))?.r ? `: ${marks.get(String(row.id))?.r}` : ""}` : `Submitted by ${PRODUCT.name}`) : "Sent manually",
      })));
    } catch (err) {
      setError(friendlyError(err, "Couldn't load the approval queue."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  function removeLocal(id: string) {
    setApprovals((current) => {
      const next = current.filter((item) => item.id !== id);
      updateSharedApprovalCount(next.length);
      return next;
    });
  }

  async function copyToClipboard(item: ApprovalItem) {
    try {
      await navigator.clipboard.writeText(item.body);
      toast.success(`Draft copied for ${item.customer}`);
    } catch (err) {
      console.error(err);
      toast.error("Couldn't copy. Open Full preview, select the text and copy it by hand.");
    }
  }

  async function approveCustomerDraft(item: ApprovalItem) {
    if (!window.confirm(`Send this exact reviewed message to ${item.to}?` + documentDraftNote(item.type))) return;
    // A new attempt starts from the server's word again: an earlier refusal's manual ways don't carry over.
    setManualIds((ids) => { const next = new Set(ids); next.delete(item.id); return next; });
    await run(async () => {
      try {
        const res = await fetch("/api/email/approve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draft_id: item.id, subject: item.subject, body: item.body, to: item.to }) });
        const answer = await res.json();
        if (!res.ok) {
          const manual = manualAfterApproveFailure(answer);
          if (manual) setManualIds((ids) => new Set(ids).add(item.id));
          throw new Error((answer.error ?? "Could not send this draft.") + (manual ? MANUAL_AFTER_FAILURE_TEXT : ""));
        }
        // Accepted by the provider, not confirmed delivered: say where a bounce goes (#778's wording).
        toast.success(answer.provider === "microsoft" || answer.provider === "resend" ? SENT_TEXT[answer.provider as SentProvider] : OUTCOME_TEXT.sent);
        setPreviewItem(null);
        removeLocal(item.id);
      } catch (err) { toast.error(err instanceof Error ? err.message : "Could not send this draft."); }
      finally { await load(); }
    });
  }

  function resolveHeld(item: NeedsCheckingItem, outcome: "sent" | "not_sent") {
    if (!window.confirm(outcome === "sent" ? `Record that the email to ${item.to} WAS sent? Only do this after you have checked.` : `Record that the email to ${item.to} was NOT sent and return it to the queue? Only do this after you have checked.`)) return;
    void run(async () => {
      try {
        const job = item.related === "job";
        const res = await fetch(job ? "/api/send-job/resolve" : "/api/email/resolve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(job ? { historyId: item.id, as: outcome === "sent" ? "sent" : "failed" } : { history_id: item.id, outcome }) });
        const answer = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(answer.error ?? "Could not record this.");
        toast.success("Recorded. Nothing was sent.");
      } catch (err) { toast.error(err instanceof Error ? err.message : "Could not record this."); }
      finally { await load(); }
    });
  }

  /** The admin's explicit Resend choice for one message that failed for certain. The route re-checks everything. */
  function sendViaResend(item: ApprovalItem) {
    void run(async () => {
      try {
        const res = await fetch(item.chase ? "/api/chase/approve" : "/api/email/approve", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(item.chase ? { history_id: item.id, expected_to: item.to, expected_subject: item.subject, expected_body: item.body, provider: "resend" } : { draft_id: item.id, subject: item.subject, body: item.body, to: item.to, provider: "resend" }),
        });
        const answer = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(answer.error ?? "Could not send this email.");
        toast.success(SENT_TEXT.resend);
      } catch (err) { toast.error(err instanceof Error ? err.message : "Could not send this email."); }
      finally { await load(); }
    });
  }

  function markSentManually(item: ApprovalItem) {
    if (!window.confirm(`Mark the email to ${item.customer} as sent? Only do this once you've actually sent it.`)) return;
    void run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const { error: updateError } = await supabase.from("email_history").update({ status: "sent_manually", sent_at: nowIso() }).eq("id", item.id).eq("status", "drafted");
        if (updateError) throw updateError;
        removeLocal(item.id);
        toast.success(`Marked as sent manually to ${item.customer}`);
        void load();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't update the email. Try again."));
      }
    });
  }

  function openEmailClient(item: ApprovalItem) {
    window.location.href = `mailto:${encodeURIComponent(item.to)}?subject=${encodeURIComponent(item.subject)}&body=${encodeURIComponent(item.body)}`;
  }

  function skipApproval(item: ApprovalItem) {
    if (!window.confirm(`Skip this reminder? It won't show again for ${SKIP_DAYS} days.`)) return;
    void run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const until = new Date(Date.now() + SKIP_DAYS * 86_400_000).toISOString();
        const { error: updateError } = await supabase.from("email_history").update({ skipped_until: until }).eq("id", item.id);
        if (updateError) throw updateError;
        removeLocal(item.id);
        toast.success(`Reminder skipped for ${item.customer}`);
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't skip this reminder. Try again."));
      }
    });
  }

  function openApprove(item: ApprovalItem) {
    setApproveSubject(item.subject);
    setApproveBody(item.body);
    setApproving(item);
  }

  /** 138: sends the chase draft (as edited here) through the company mailer, records who approved it, and takes it off the queue. */
  function approveAndSend() {
    if (!approving) return;
    const item = approving;
    if (approveSubject !== item.subject || approveBody !== item.body) {
      toast.error("Save your changes with Edit, then review the draft again before sending.");
      return;
    }
    void run(async () => {
      try {
        const response = await fetch("/api/chase/approve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ history_id: item.id, expected_to: item.to, expected_subject: item.subject, expected_body: item.body }),
        });
        const answer = (await response.json().catch(() => ({}))) as { status?: string; error?: string };
        if (answer.status === "no_provider") {
          setNoProvider(answer.error || "E-mail sending isn't set up for this company.");
          setApproving(null);
          setApprovals((current) => current.map((entry) => (entry.id === item.id ? { ...entry, subject: approveSubject, body: approveBody, detail: approveSubject } : entry)));
          toast.error("E-mail sending isn't set up, so this wasn't sent. Copy it or open it in your email client instead.");
          return;
        }
        if (!response.ok || answer.status !== "sent") throw new Error(answer.error || "Couldn't send this e-mail. Try again.");
        setApproving(null);
        removeLocal(item.id);
        toast.success(`Sent to ${item.customer}. Delivery isn't confirmed.`);
        void load();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't send this e-mail. Try again."));
      }
    });
  }

  function openEdit(item: ApprovalItem) {
    setEditTo(item.to);
    setEditSubject(item.subject);
    setEditBody(item.body);
    setEditingItem(item);
  }

  function saveEdit() {
    if (!editingItem) return;
    const item = editingItem;
    const to = editTo.trim();
    if (!to) { toast.error("Enter an e-mail address to send to."); return; }
    void run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        // The address is saved only when it was changed; Approve still refuses one that isn't the customer's on file, the team's or allowed.
        const { data: changed, error: updateError } = await supabase.from("email_history").update({ subject: editSubject, body: editBody, ...(to !== item.to ? { to_email: to } : {}) }).eq("id", item.id).eq("status", "drafted").select("id");
        if (updateError || changed?.length !== 1) throw new Error("This draft changed. Reload and review it again.");
        setApprovals((current) => current.map((entry) => (entry.id === item.id ? { ...entry, to, subject: editSubject, body: editBody, detail: editSubject } : entry)));
        void auditEvent({ action: "UPDATE", entityTable: "email_history", entityId: item.id, metadata: { fields: to !== item.to ? ["to_email", "subject", "body"] : ["subject", "body"] } });
        setEditingItem(null);
        toast.success("Draft updated");
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't save the draft. Try again."));
      }
    });
  }

  const renderDrafts = () => approvals.map((item) => {
            if (item.chase) return <ConnectedChaseApproval key={item.id} id={item.id} onDone={() => void load()} manualActions={<>
              {connected ? null : <>
              <Button variant="outline" onClick={() => void copyToClipboard(item)}>Copy draft</Button>
              <Button variant="outline" onClick={() => openEmailClient(item)}>Open in email app</Button>
              <Button variant="outline" disabled={saving} onClick={() => markSentManually(item)}>Mark as Sent Manually</Button>
              </>}
              <SendViaResendButton available={resendAvailable} failed={item.failedBefore} disabled={saving} recipient={item.to} subject={item.subject} onConfirm={() => sendViaResend(item)} />
            </>} />;
            const styles = toneStyles[item.tone];
            return (
              <Card key={item.id}>
                <CardHeader className="gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="space-y-3">
                    {isVisible("type") ? <Badge className={styles.badge}>{item.badge}</Badge> : null}
                    <div>
                      <CardTitle className="text-xl">{item.customer}</CardTitle>
                      <p className="mt-1 text-sm text-slate-500">{item.detail}</p>
                    </div>
                  </div>
                  {isVisible("drafted") ? <div className="text-sm text-slate-500">Drafted: {item.drafted}</div> : null}
                </CardHeader>

                <CardContent className="space-y-4">
                  <div className="grid gap-3 rounded-lg bg-slate-50 p-4 text-sm md:grid-cols-[auto_1fr]">
                    <span className="field-label">To:</span>
                    <span className="text-slate-900">{item.to}</span>
                    {isVisible("subject") ? (
                      <>
                        <span className="field-label">Subject:</span>
                        <span className="text-slate-900">&quot;{item.subject}&quot;</span>
                      </>
                    ) : null}
                  </div>

                  {isVisible("preview") ? <div className="relative max-h-24 overflow-hidden rounded-lg border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-600">
                    {item.body.split("\n").slice(0, 5).map((line, index) => (
                      <p key={`${item.id}-preview-${index}`}>{line || " "}</p>
                    ))}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-white to-white/0" />
                  </div> : null}

                  <div className="flex flex-col gap-2 md:flex-row md:items-center">
                    {item.chase ? (
                      <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving} onClick={() => openApprove(item)}>
                        <Send className="size-4" />
                        Approve and send
                      </Button>
                    ) : connected ? (
                      <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving} data-testid="approval-approve-send" onClick={() => void approveCustomerDraft(item)}>
                        <Send className="size-4" />
                        Approve and send
                      </Button>
                    ) : null}
                    {connected && !manualIds.has(item.id) ? null : <>
                    <Button className={styles.button} onClick={() => void copyToClipboard(item)}>
                      <Clipboard className="size-4" />
                      Copy to Clipboard
                    </Button>
                    <Button variant="outline" disabled={saving} onClick={() => markSentManually(item)}>Mark as Sent Manually</Button>
                    <Button variant="outline" onClick={() => openEmailClient(item)}>
                      <Mail className="size-4" />
                      Open in email app
                    </Button>
                    </>}
                    <Button variant="outline" onClick={() => openEdit(item)}>Edit</Button>
                    <Button variant="outline" onClick={() => setPreviewItem(item)}>Full preview</Button>
                    {connected || item.canApprove ? <SendViaResendButton available={resendAvailable} failed={item.failedBefore} disabled={saving} recipient={item.to} subject={item.subject} onConfirm={() => sendViaResend(item)} /> : null}
                    <Button variant="ghost" disabled={saving} className="text-slate-500 hover:text-slate-900 md:ml-auto" onClick={() => skipApproval(item)}>Skip</Button>
                  </div>
                </CardContent>
              </Card>
            );
          });
  const belowQueue = (
    <>
      <NeedsChecking items={checking} isAdmin={isAdminUser} busy={saving} onResolve={resolveHeld} />

      {/* 113: reopened jobs waiting for an admin's sign-off (nothing shows before the database has 113). */}
      <ReopenApprovals />

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-950">Recently Sent</h2>
        <Card className="shadow-sm">
          <CardContent className="divide-y divide-slate-100 p-0">
            {recent.length ? recent.map((item) => (
              <div key={item.id} className="flex gap-3 p-4">
                {item.status.startsWith("Not delivered") ? <XCircle aria-label="Not delivered" className="mt-0.5 size-5 shrink-0 text-red-600" /> : <CheckCircle className="mt-0.5 size-5 shrink-0 text-green-600" />}
                <div className="flex-1">
                  <p className="font-semibold text-slate-950">{item.customer}</p>
                  <p className="mt-1 text-sm text-slate-500">{item.when} · {item.status}</p>
                </div>
              </div>
            )) : <p className="p-4 text-sm text-slate-500">{loading ? "Loading..." : "Nothing has been sent yet."}</p>}
          </CardContent>
        </Card>
      </section>

      <Dialog open={Boolean(editingItem)} onOpenChange={(open) => !open && setEditingItem(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Email</DialogTitle>
            <DialogDescription>Adjust the address, subject or message before sending.</DialogDescription>
          </DialogHeader>
          {editingItem ? (
            <div className="space-y-4">
              <label className="block text-sm font-medium text-slate-700">
                To
                <input type="text" inputMode="email" autoComplete="off" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand" value={editTo} onChange={(event) => setEditTo(event.target.value)} />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Subject
                <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand" value={editSubject} onChange={(event) => setEditSubject(event.target.value)} />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Message
                <textarea className="mt-1 min-h-56 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand" value={editBody} onChange={(event) => setEditBody(event.target.value)} />
              </label>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setEditingItem(null)}>Cancel</Button>
                <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving} onClick={saveEdit}>{saving ? "Saving..." : "Save Draft"}</Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(approving)} onOpenChange={(open) => !open && setApproving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve and send</DialogTitle>
            <DialogDescription>Check the e-mail to {approving?.to}. It is sent from {PRODUCT.name} through your company&apos;s e-mail as soon as you approve it.</DialogDescription>
          </DialogHeader>
          {approving ? (
            <div className="space-y-4">
              <label className="block text-sm font-medium text-slate-700">
                Subject
                <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand" value={approveSubject} onChange={(event) => setApproveSubject(event.target.value)} />
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Body
                <textarea className="mt-1 min-h-56 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand" value={approveBody} onChange={(event) => setApproveBody(event.target.value)} />
              </label>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setApproving(null)}>Cancel</Button>
                <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving || !approveSubject.trim() || !approveBody.trim()} onClick={approveAndSend}>{saving ? "Sending..." : "Approve and send"}</Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(previewItem)} onOpenChange={(open) => !open && setPreviewItem(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Full Email Preview</DialogTitle>
            <DialogDescription>{previewItem?.customer}</DialogDescription>
          </DialogHeader>
          {previewItem ? (
            <div className="space-y-4">
              <div className="rounded-lg bg-slate-50 p-4 text-sm">
                <p><span className="field-label">To:</span> {previewItem.to}</p>
                <p className="mt-2"><span className="field-label">Subject:</span> {previewItem.subject}</p>
              </div>
              <div className="whitespace-pre-wrap rounded-lg border border-slate-200 p-4 text-sm leading-6 text-slate-700">{previewItem.body}</div>
            </div>
          ) : null}
        {previewItem && !previewItem.chase && (previewItem.canApprove || connected) ? <Button disabled={saving} onClick={() => void approveCustomerDraft(previewItem)}>Approve and send</Button> : null}</DialogContent>
      </Dialog>
    </>
  );

  if (redesign) {
    return (
      <RoleGate allowed={["admin", "office"]}>
        <ApprovalRedesign
          draftCount={approvals.length}
          loading={loading}
          error={error}
          noProvider={noProvider}
          retry={() => void load()}
          renderDrafts={renderDrafts}
          belowQueue={belowQueue}
        />
      </RoleGate>
    );
  }

  return (
    <RoleGate allowed={["admin", "office"]}>
    <div className="space-y-8">
      <section className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="page-title">Ready to Send / Needs Approval</h1>
          <p className="mt-2 text-sm text-slate-500">Emails Tolra has drafted wait here for you to check before they go to customers.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2"><ColumnToggle tableKey="approvals" /></div>
        {/* No Settings button: it linked to the admin-only general /settings page, which has no e-mail or approval settings (sweep item 8). */}
      </section>

      <Card className="border-blue-200 bg-blue-50 shadow-sm">
        <CardContent className="flex gap-3 p-5">
          <Info className="mt-0.5 size-5 shrink-0 text-blue-600" />
          <p className="text-sm font-medium text-blue-950">
            {APPROVAL_GUIDANCE}
            {loading || error ? "" : ` ${approvals.length} draft${approvals.length === 1 ? "" : "s"} waiting.`}
          </p>
        </CardContent>
      </Card>

      {noProvider ? (
        <Card className="border-amber-300 bg-amber-50 shadow-sm" data-testid="approval-no-provider">
          <CardContent className="p-5 text-sm font-medium text-amber-950" role="status">{noProvider}</CardContent>
        </Card>
      ) : null}

      {error ? (
        <Card><CardContent className="flex flex-wrap items-center justify-between gap-3 p-5"><p className="text-sm text-red-700">{error}</p><Button variant="outline" onClick={() => void load()}>Retry</Button></CardContent></Card>
      ) : null}

      <section className="space-y-4">
        {loading ? (
          <Skeleton className="h-40" />
        ) : !error && approvals.length === 0 ? (
          <Card className="border-green-200 shadow-sm">
            <CardContent className="flex flex-col items-center justify-center px-6 py-14 text-center">
              <div className="flex size-14 items-center justify-center rounded-none bg-green-50">
                <CheckCircle className="size-8 text-green-600" />
              </div>
              <h3 className="mt-4 text-lg font-semibold text-slate-950">Nothing waiting</h3>
              <p className="mt-2 text-sm text-slate-500">No drafted emails are waiting for approval.</p>
            </CardContent>
          </Card>
        ) : (
          renderDrafts()
        )}
      </section>

      {belowQueue}
    </div>
    </RoleGate>
  );
}
