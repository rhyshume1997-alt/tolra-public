"use client";

/**
 * The attachments of an inbound e-mail (drawings, PDFs, STEP files, a customer PO), on the RFQ made from it and in the e-mail viewer
 * (plan "email to invoice", PR 6). Hidden unless the company switch inbox-flow:on is on. Nothing is read from Microsoft until the person
 * clicks "Attachments". Per file: Open (a PDF or image opens, anything else downloads), Attach to quote (today's quote attachments, as a
 * file or the customer's PO) and Attach to job (today's job drawings). Only PDF and images can be kept in Tolra (the buckets' rule).
 * Addendum j: when the file name or subject says "Rev X" of one of the job's current drawings, Attach to job offers to add it as that
 * drawing's next revision (admin only). Addendum e: "Read PDF text" shows the text of the attached PDFs (for copying into a quote).
 * INPUTS: the stored e-mail id and, optionally, the quote made from the RFQ. OUTPUTS: calls /api/mail/attachments*. Must not change: no
 * file is copied anywhere without the person's click.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Briefcase, Download, FileText, Paperclip } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { MailAttachment } from "@/lib/m365/graph";
import { formatSize, looksStorable } from "@/lib/rfq-intake/attachment-files";
import { type CurrentDrawing, supersedeSuggestion } from "@/lib/rfq-intake/revisions";
import { supabase } from "@/lib/supabase";
import { NOT_CANCELLED_JOBS_FILTER } from "@/lib/job-status";
import { holdsAdmin } from "@/lib/mfa-policy";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

type Target = { kind: "quote"; attachment: MailAttachment } | { kind: "job"; attachment: MailAttachment };
type Choice = { id: string; label: string };

/** Opens a file in a new tab through the server (it serves PDFs and images inline, everything else as a download). */
export function attachmentUrl(emailId: string, attachmentId: string): string {
  return `/api/mail/attachments/file?email=${encodeURIComponent(emailId)}&id=${encodeURIComponent(attachmentId)}`;
}

/** The job's current drawings (not replaced), for the supersede suggestion. */
async function loadCurrentDrawings(jobId: string) {
  if (!supabase) return [];
  const { data } = await supabase.from("job_files").select("id, ref, file_name, revision").eq("job_id", jobId).eq("kind", "drawing").is("superseded_at", null);
  return (data ?? []).map((d) => ({ id: String(d.id), ref: String(d.ref ?? ""), fileName: String(d.file_name ?? ""), revision: d.revision ? String(d.revision) : null }));
}

type PdfTexts = { documents: Array<{ id: string; name: string; text?: string; scanned?: boolean; truncated?: boolean; error?: string }>; revision: string | null; skipped: number };

async function loadChoices(kind: "quote" | "job"): Promise<Choice[]> {
  if (!supabase) return [];
  if (kind === "quote") {
    const { data } = await supabase.from("quotes").select("id, quote_ref, customer, status").in("status", ["draft", "sent"]).order("created_at", { ascending: false }).limit(100);
    return (data ?? []).map((q) => ({ id: String(q.id), label: `${q.quote_ref} · ${q.customer ?? ""} (${q.status})` }));
  }
  const { data } = await supabase.from("jobs").select("id, job_no, customer").is("finished_at", null).or(NOT_CANCELLED_JOBS_FILTER).order("created_at", { ascending: false }).limit(100);
  return (data ?? []).map((j) => ({ id: String(j.id), label: `${j.job_no} · ${j.customer ?? ""}` }));
}

export function EmailAttachments({ emailId, quote }: { emailId: string; quote?: { id?: string; ref: string } }) {
  const on = useCompanyUiSwitch("inbox-flow:on");
  const [list, setList] = useState<MailAttachment[] | null>(null);
  const [partial, setPartial] = useState(false);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [picked, setPicked] = useState("");
  const [asPo, setAsPo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asRevision, setAsRevision] = useState(false);
  const [subject, setSubject] = useState<string | null>(null);
  const subjectRef = useRef<string | null>(null);
  const [current, setCurrent] = useState<CurrentDrawing[]>([]);
  const [texts, setTexts] = useState<PdfTexts | null>(null);
  const [reading, setReading] = useState(false);
  // Only an admin can approve a revision (034): for anyone else the box is not offered and never pre-ticked, so nothing is uploaded to be refused.
  const { profile } = useUser();
  const canRevise = holdsAdmin(profile);

  // Addendum j: the job picked has a current drawing this file is a newer revision of. The tick is set only when the job's drawings load
  // (picked, target): the e-mail subject arriving later changes the suggestion, never a tick the person has already set.
  useEffect(() => {
    setCurrent([]);
    setAsRevision(false);
    if (target?.kind !== "job" || !picked || !canRevise) return;
    let live = true;
    void loadCurrentDrawings(picked).then((drawings) => { if (live) { setCurrent(drawings); setAsRevision(supersedeSuggestion(drawings, { name: target.attachment.name, subject: subjectRef.current })?.preTick === true); } });
    return () => { live = false; };
  }, [picked, target, canRevise]);
  useEffect(() => { subjectRef.current = subject; }, [subject]);
  const suggestion = useMemo(() => (canRevise && target?.kind === "job" && picked && current.length ? supersedeSuggestion(current, { name: target.attachment.name, subject }) : null), [current, target, picked, subject, canRevise]);

  async function readText() {
    setReading(true);
    try {
      const res = await fetch(`/api/mail/attachments/text?email=${encodeURIComponent(emailId)}`);
      const body = (await res.json().catch(() => ({}))) as PdfTexts & { error?: string };
      if (!res.ok) throw new Error(body.error || "Couldn't read the PDFs.");
      setTexts(body);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't read the PDFs.");
    } finally {
      setReading(false);
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/mail/attachments?email=${encodeURIComponent(emailId)}`);
      const body = (await res.json().catch(() => ({}))) as { attachments?: MailAttachment[]; source?: string; error?: string };
      if (!res.ok) throw new Error(body.error || "Couldn't read the attachments.");
      setList((body.attachments ?? []).filter((a) => !a.isInline));
      setPartial(body.source === "stored");
      if (supabase) void supabase.from("inbound_emails").select("subject").eq("id", emailId).maybeSingle().then(({ data }) => setSubject((data as { subject?: string | null } | null)?.subject ?? null));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't read the attachments.");
    } finally {
      setLoading(false);
    }
  }, [emailId]);

  async function openTarget(next: Target) {
    setTarget(next);
    setAsPo(false);
    setPicked(next.kind === "quote" && quote?.id ? quote.id : "");
    setChoices(await loadChoices(next.kind));
  }

  async function attach() {
    if (!target || !picked) return;
    setBusy(true);
    try {
      const body = target.kind === "quote"
        ? { target: "quote", email: emailId, id: target.attachment.id, quoteId: picked, kind: asPo ? "customer_po" : "file" }
        : { target: "job", email: emailId, id: target.attachment.id, jobId: picked, ...(suggestion && asRevision ? { supersede: { drawingId: suggestion.drawingId, revision: suggestion.to } } : {}) };
      const res = await fetch("/api/mail/attachments/attach", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json().catch(() => ({}))) as { error?: string; quoteRef?: string; jobNo?: string; superseded?: boolean };
      if (!res.ok) throw new Error(out.error || "Couldn't attach the file.");
      toast.success(target.kind === "quote" ? `${target.attachment.name} attached to ${out.quoteRef}.` : out.superseded ? `${target.attachment.name} is now Rev ${suggestion?.to} on job ${out.jobNo}.` : `${target.attachment.name} added to job ${out.jobNo}'s drawings.`);
      setTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't attach the file.");
    } finally {
      setBusy(false);
    }
  }

  if (!on) return null;
  if (!list) {
    return (
      <div className="space-y-1" data-testid="email-attachments">
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void load()}><Paperclip className="size-3.5" /> {loading ? "Reading attachments…" : "Attachments"}</Button>
        {problem ? <p role="alert" className="text-xs text-amber-800">{problem}</p> : null}
      </div>
    );
  }
  return (
    <div className="space-y-2" data-testid="email-attachments">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><Paperclip className="size-3.5" /> Attachments from the email</p>
      {list.length ? (
        <ul className="divide-y rounded-lg border text-sm">
          {list.map((a) => {
            const keep = a.downloadable && looksStorable(a.name, a.size);
            return (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="flex min-w-0 items-center gap-2"><FileText className="size-4 shrink-0 text-slate-400" /><span className="truncate">{a.name}</span><span className="text-xs text-slate-500">{formatSize(a.size)}</span></span>
                <span className="flex flex-wrap gap-1.5">
                  {a.downloadable ? <Button asChild size="sm" variant="outline"><a href={attachmentUrl(emailId, a.id)} target="_blank" rel="noopener noreferrer"><Download className="size-3.5" /> Open</a></Button> : <span className="text-xs text-slate-500">Can&apos;t be opened here</span>}
                  {keep ? <Button size="sm" variant="outline" onClick={() => void openTarget({ kind: "quote", attachment: a })}>Attach to quote</Button> : null}
                  {keep ? <Button size="sm" variant="outline" onClick={() => void openTarget({ kind: "job", attachment: a })}><Briefcase className="size-3.5" /> Attach to job</Button> : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : <p className="text-xs text-slate-500">This email has no attachments.</p>}
      {partial ? <p className="text-xs text-amber-700" data-testid="email-attachments-partial">Microsoft can&apos;t be reached, so only the files already kept in Tolra are shown. There may be more.</p> : null}
      {list.some((a) => a.downloadable && /\.pdf$/i.test(a.name)) ? <Button size="sm" variant="ghost" disabled={reading} onClick={() => void readText()}>{reading ? "Reading PDFs…" : "Read PDF text"}</Button> : null}
      {texts ? (
        <div className="space-y-2" data-testid="email-pdf-text">
          {texts.revision ? <p className="text-xs text-slate-600">Revision mentioned: <strong>Rev {texts.revision}</strong></p> : null}
          {texts.documents.map((d) => (
            <details key={d.id} className="rounded-lg border p-2 text-xs">
              <summary className="cursor-pointer font-medium">{d.name}</summary>
              {d.error ? <p className="text-amber-800">{d.error}</p> : d.scanned ? <p className="text-slate-500">No text in this PDF (a scanned drawing). Open it to read it.</p>
                : <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans">{d.text}</pre>}
              {d.truncated ? <p className="text-slate-500">Only the first part is shown.</p> : null}
            </details>
          ))}
          {texts.skipped ? <p className="text-xs text-slate-500">{texts.skipped} more PDF{texts.skipped === 1 ? "" : "s"} not read (only the first five, up to 10 MB each).</p> : null}
        </div>
      ) : null}
      {list.some((a) => a.downloadable && !looksStorable(a.name, a.size)) ? <p className="text-xs text-slate-500">Only PDF and image files up to 20 MB can be kept on a quote or job. Open the others to download them.</p> : null}
      <Dialog open={Boolean(target)} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{target?.kind === "job" ? "Attach to job" : "Attach to quote"}</DialogTitle>
            <DialogDescription>{target?.attachment.name}: a copy is kept with the {target?.kind === "job" ? "job's drawings" : "quote's attachments"}.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <select aria-label={target?.kind === "job" ? "Job" : "Quote"} className="h-9 rounded-lg border px-3 text-sm" value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">{target?.kind === "job" ? "Choose an open job" : "Choose a draft or sent quote"}</option>
              {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
            {target?.kind === "job" && suggestion ? (
              <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900" data-testid="supersede-suggestion">
                <input type="checkbox" className="mt-1" checked={asRevision} onChange={(e) => setAsRevision(e.target.checked)} />
                <span>Add as <strong>Rev {suggestion.to}</strong> of {suggestion.ref}{suggestion.from ? ` (now Rev ${suggestion.from})` : ""}. The worksheet shows the new revision; the old one stays listed as replaced. An admin approves revisions.</span>
              </label>
            ) : null}
            {target?.kind === "quote" ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={asPo} onChange={(e) => setAsPo(e.target.checked)} /> This is the customer&apos;s purchase order (it goes in the job pack)</label> : null}
            <Button disabled={busy || !picked} onClick={() => void attach()}>{busy ? "Attaching…" : "Attach"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
