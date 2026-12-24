"use client";

/**
 * BOUNDARY (Needs Approval): the review, audit and send handlers of the page where the office checks drafted emails, and its draft cards.
 * Inputs: the list (lib/approval-list.ts) and what the person confirms. Outputs: the cards and dialogs that ApprovalRedesign lays out, and
 * one request for each thing confirmed.
 * Must not change: the last visit's drafts are shown but never usable (ListUntilFresh) until a fresh list is in, and every change to a draft
 * drops what is kept for the next visit: before it starts (run, or a press on a chase card) and once it is in (removeLocal, saveEdit, reload).
 * PR 10: with an e-mail provider connected, every draft gets "Approve and send" (sent only from that click and its confirmation, by
 * POST /api/email/approve or the chase route), and Copy / Open in email app / Mark as Sent Manually are shown only without a provider.
 * "Throw away" deletes a draft for good, after a question, and only one still waiting and unchanged (lib/approval-queue.ts throwAwayDrafts). Never on "Needs checking".
 * A statement that belongs with its PDF (lib/email/statement-pdf-draft.ts) gets neither, ever: only its text is here.
 */

import { useState } from "react";
import { toast } from "sonner";
import { CheckCircle, Clipboard, Mail, Send, XCircle } from "lucide-react";

import { ConnectedChaseApproval } from "@/components/chase/connected-approval";
import { ListUntilFresh } from "@/components/quotes/list-until-fresh";
import { ReopenApprovals } from "@/components/reopen-approvals";
import { Badge } from "@/components/ui/badge";
import { ApprovalRedesign } from "@/components/approval/approval-redesign";
import { RoleGate } from "@/components/role-gate";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { clearApprovalCache } from "@/lib/approval-cache";
import { useApprovalList } from "@/lib/approval-list";
import type { ApprovalItem, ApprovalTone, DraftRow } from "@/lib/approval-load";
import { auditEvent } from "@/lib/audit";
import { fmtDate, nowIso } from "@/lib/dates";
import { friendlyError } from "@/lib/friendly-error";
import { MANUAL_AFTER_FAILURE_TEXT, documentDraftNote, manualAfterApproveFailure, skipDrafts, throwAwayDrafts, throwAwayQuestion, throwAwayUnknown } from "@/lib/approval-queue";
import { useEmailProviderConnected } from "@/lib/email/provider-connected";
import { OUTCOME_TEXT, SENT_TEXT, type SentProvider } from "@/components/email/send-email-button";
import { NeedsChecking, SendViaResendButton, type NeedsCheckingItem } from "@/components/approval-recovery";
import { SkipManyBar, TickedDraft } from "@/components/approval/skip-many";
import { StatementPdfDraftActions } from "@/components/approval/statement-pdf-draft-actions";
import { isStatementWithPdf } from "@/lib/email/statement-pdf-draft";
import { useColumnVisibility } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";
import { useSaving } from "@/lib/use-saving";
import { useUser } from "@/lib/use-user";
import { PRODUCT } from "@/lib/product";

const toneStyles: Record<ApprovalTone, { badge: string; button: string }> = {
  red: { badge: "bg-red-600 text-white", button: "bg-red-600 text-white hover:bg-red-700" },
  amber: { badge: "bg-amber-500 text-white", button: "bg-amber-500 text-white hover:bg-amber-600" },
  blue: { badge: "bg-blue-600 text-white", button: "bg-blue-600 text-white hover:bg-blue-700" },
};

const TYPE_LABEL: Record<string, string> = {
  invoice: "INVOICE", quote: "QUOTE", sales_order: "SALES ORDER", purchase_order: "PURCHASE ORDER", delivery_note: "DELIVERY NOTE", rfq: "RFQ", job: "JOB", general: "GENERAL",
};

const SKIP_DAYS = 7;

function toApproval(row: DraftRow): ApprovalItem {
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
  // True only when the company has a provider: then every draft is approved and sent from here and the manual ways are hidden.
  const connected = useEmailProviderConnected() === true;
  // Until that answer is in, a draft's buttons aren't drawn: the two sets share the same places, and one would become another under the mouse.
  const buttonsKnown = useEmailProviderConnected() !== null;
  const { saving, run: save } = useSaving();
  const { session } = useUser();
  const canThrowAway = !session?.support && !session?.read_only;
  /** Every change made here goes through this: what is kept for the next visit goes before the change starts. */
  const run = (change: () => Promise<void>) => save(() => { clearApprovalCache(); return change(); });
  const { isVisible } = useColumnVisibility("approvals");
  const { approvals, setApprovals, shown, updating, loading, error, checking, recent, recentLoading, resendAvailable, isAdminUser, reload, removeLocal } = useApprovalList(toApproval);
  /** Drafts ticked to be skipped together; one that has left the queue counts for nothing. */
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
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
      finally { await reload(); }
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
      finally { await reload(); }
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
      finally { await reload(); }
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
        void reload();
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

  /** "Skip selected": the same as Skip on each ticked draft, asked once and saved together. */
  function skipMany() {
    const chosen = approvals.filter((item) => ticked.has(item.id));
    if (!chosen.length) return;
    if (!window.confirm(`Skip ${chosen.length === 1 ? "this email? It" : `these ${chosen.length} emails? They`} won't show again for ${SKIP_DAYS} days. Nothing is sent.`)) return;
    void run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const { skipped, error: skipError } = await skipDrafts(supabase, chosen.map((item) => item.id), SKIP_DAYS);
        setTicked(new Set());
        if (skipped.length) {
          removeLocal(...skipped);
          toast.success(`${skipped.length} skipped for ${SKIP_DAYS} days`);
        }
        if (skipped.length === chosen.length) return;
        if (skipError) console.error(skipError);
        await reload();
        toast.error(`${chosen.length - skipped.length} couldn't be skipped. The list has been read again, so check it before you try again.`);
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't skip these emails. Try again."));
      }
    });
  }

  /** "Throw away", on one draft or on the ticked ones: asked once, deleted for good, then logged (email_history keeps no history of its own). */
  function throwAway(chosen: ApprovalItem[]) {
    if (!chosen.length || !window.confirm(throwAwayQuestion(chosen))) return;
    void run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const { gone, unknown, error: deleteError } = await throwAwayDrafts(supabase, chosen);
        const ids = new Set(gone.map((row) => row.id));
        const left = chosen.length - gone.length;
        setTicked((current) => new Set([...current].filter((id) => !chosen.some((item) => item.id === id))));
        for (const close of [setPreviewItem, setEditingItem, setApproving]) close((open) => (open && ids.has(open.id) ? null : open));
        if (gone.length) {
          removeLocal(...ids);
          if (!left) toast.success(gone.length === 1 ? "Thrown away. Nothing was sent." : `${gone.length} thrown away. Nothing was sent.`);
        }
        // Logged after the delete, so the log never claims one that didn't happen. The subject goes under a name the Activity page shows.
        let unlogged = 0;
        for (let at = 0; at < gone.length; at += 5) {
          const answers = await Promise.all(gone.slice(at, at + 5).map((row) => auditEvent({ action: "DELETE", entityTable: "email_history", entityId: row.id, oldData: { description: row.subject ?? "", status: "drafted" }, metadata: { thrown_away: true, related_to_type: row.related_to_type, related_to_id: row.related_to_id } })));
          unlogged += answers.filter((logged) => logged === false).length;
        }
        if (unlogged) toast.warning(unlogged === 1 ? "Thrown away, but the activity log entry couldn't be saved." : `Thrown away, but ${unlogged} activity log entries couldn't be saved.`);
        if (!left) return;
        // Said first: with no connection, reading the list again takes a while to give up.
        if (unknown) toast.error(throwAwayUnknown(unknown, left - unknown));
        await reload();
        if (unknown) return;
        if (deleteError) toast.error(friendlyError(deleteError, `${left} couldn't be thrown away. The list has been read again, so check it before you try again.`));
        else toast.error(`${left} couldn't be thrown away: ${left === 1 ? "it has" : "they have"} been sent, changed or already removed. The list has been read again.`);
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't throw this away. Try again."));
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
        void reload();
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
        clearApprovalCache();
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

  const renderDrafts = () => shown.map((item) => {
            // The last visit's chase drafts are drawn as plain cards: a chase card reads its draft again, and would report one that has gone since.
            // Its buttons save by themselves and only say so when done (onDone), so a press on one already drops what is kept for the next visit.
            if (item.chase && !updating) return <div key={item.id} onClickCapture={(event) => { if ((event.target as Element).closest("button")) clearApprovalCache(); }}><ConnectedChaseApproval id={item.id} onDone={() => void reload()} manualActions={!buttonsKnown ? null : <>
              {connected ? null : <>
              <Button variant="outline" onClick={() => void copyToClipboard(item)}>Copy draft</Button>
              <Button variant="outline" onClick={() => openEmailClient(item)}>Open in email app</Button>
              <Button variant="outline" disabled={saving} onClick={() => markSentManually(item)}>Mark as Sent Manually</Button>
              </>}
              <SendViaResendButton available={resendAvailable} failed={item.failedBefore} disabled={saving} recipient={item.to} subject={item.subject} onConfirm={() => sendViaResend(item)} />
              {canThrowAway ? <Button variant="ghost" disabled={saving} className="text-slate-500 hover:text-slate-900" onClick={() => throwAway([item])}>Throw away</Button> : null}
            </>} /></div>;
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

                  {!buttonsKnown ? <p className="flex min-h-9 items-center text-sm text-slate-500">Loading...</p> : isStatementWithPdf(item.related) ? <StatementPdfDraftActions saving={saving} onEdit={() => openEdit(item)} onPreview={() => setPreviewItem(item)} onSkip={() => skipApproval(item)} onThrowAway={canThrowAway ? () => throwAway([item]) : undefined} /> : <div className="flex flex-col gap-2 md:flex-row md:items-center">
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
                    {canThrowAway ? <Button variant="ghost" disabled={saving} className="text-slate-500 hover:text-slate-900" onClick={() => throwAway([item])}>Throw away</Button> : null}
                  </div>}
                </CardContent>
              </Card>
            );
          });
  /** The cards as they are, each with a tick box, under "Skip selected". A draft on its own has its own Skip, so the ticks come with the second. */
  const many = shown.length > 1;
  const renderQueue = () => (
    <ListUntilFresh updating={updating} className="min-w-0 space-y-4">
      {many ? <SkipManyBar total={shown.length} ticked={shown.filter((item) => ticked.has(item.id)).length} saving={saving} onAll={() => setTicked(new Set(shown.map((item) => item.id)))} onClear={() => setTicked(new Set())} onSkip={skipMany} onThrowAway={canThrowAway ? () => throwAway(approvals.filter((item) => ticked.has(item.id))) : undefined} /> : null}
      {renderDrafts().map((card, index) => {
        const { id, customer, subject } = shown[index];
        return (
          <TickedDraft key={id} tickable={many} label={`Select the email to ${customer}: ${subject}`} checked={ticked.has(id)} onChange={(checked) => setTicked((current) => { const next = new Set(current); if (checked) next.add(id); else next.delete(id); return next; })}>
            {card}
          </TickedDraft>
        );
      })}
    </ListUntilFresh>
  );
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
            )) : <p className="p-4 text-sm text-slate-500">{recentLoading ? "Loading..." : "Nothing has been sent yet."}</p>}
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
        {previewItem && !previewItem.chase && !isStatementWithPdf(previewItem.related) && (previewItem.canApprove || connected) ? <Button disabled={saving} onClick={() => void approveCustomerDraft(previewItem)}>Approve and send</Button> : null}</DialogContent>
      </Dialog>
    </>
  );

  return (
    <RoleGate allowed={["admin", "office"]}>
      <ApprovalRedesign
        draftCount={shown.length}
        loading={loading}
        updating={updating}
        error={error}
        noProvider={noProvider}
        retry={() => void reload()}
        renderDrafts={renderQueue}
        belowQueue={belowQueue}
      />
    </RoleGate>
  );

}
