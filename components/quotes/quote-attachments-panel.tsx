"use client";

/**
 * A quote's Attachments panel (View quote): list, upload (files, and the customer's PO from migration 067), download and remove, moved out of
 * app/(dashboard)/quotes/page.tsx to keep that page under its size limit (tests/unit/page-size-budget.test.ts).
 * INPUTS: the quote's base reference. OUTPUTS: files in the private quote-attachments bucket and quote_attachments rows, as the signed-in
 * person (their own row and storage rules); each upload and download is audited. Remove
 * (lib/quote-attachments.ts) asks first and refuses a file a job relies on; the database logs it. Not there for a support or read-only session.
 * The first list may be the one begun as View was pressed (lib/quotes/quote-press.ts); after an upload or a removal it is always asked for again.
 * MUST NOT CHANGE: the 20 MB limit, the audit events, and that nothing is sent or priced here.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, Paperclip, Trash2, Upload } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { auditEvent } from "@/lib/audit";
import { DEMO_MODE } from "@/lib/demo";
import { friendlyError } from "@/lib/friendly-error";
import { type QuoteAttachmentReader, type QuoteAttachmentRow, type QuoteAttachmentUploader, listQuoteAttachments, quoteFileQuestion, quoteFileRefusal, readQuoteFileUse, removeQuoteAttachment, uploadQuoteAttachment } from "@/lib/quote-attachments";
import { uploadSummary } from "@/lib/quote-status";
import { dropPressedQuoteFiles, pressedQuoteFiles } from "@/lib/quotes/quote-press";
import { supabase } from "@/lib/supabase";
import { getCurrentOrganizationId } from "@/lib/supabase-business";
import { useSaving } from "@/lib/use-saving";
import { useMaybeUser } from "@/lib/use-user";
import { userMessage } from "@/lib/validation/schemas";

type AttachmentRow = QuoteAttachmentRow;

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

function formatBytes(bytes: number | null) {
  if (!bytes) return "";
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function QuoteAttachments({ quoteRef }: { quoteRef: string }) {
  const [files, setFiles] = useState<AttachmentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  /** The database knows which file is the customer's PO (migration 067); before 067 only plain files can be uploaded. */
  const [poSupported, setPoSupported] = useState(false);
  const poInput = useRef<HTMLInputElement>(null);
  const viewer = useMaybeUser();
  const canRemove = !DEMO_MODE && Boolean(viewer?.hasAnyRole(["admin", "office"])) && !viewer?.session?.support && !viewer?.session?.read_only;
  const { saving: removing, run } = useSaving();

  const load = useCallback(async (opening = false) => {
    if (!opening) dropPressedQuoteFiles();
    setLoading(true);
    setUnavailable(null);
    try {
      if (!supabase) throw new Error("Supabase is not configured.");
      // Before 067 (no kind column) the files are listed as before, with plain uploads only.
      const ask = () => listQuoteAttachments(supabase as unknown as QuoteAttachmentReader, quoteRef);
      const { files: listed, customerPoSupported } = await (opening ? pressedQuoteFiles(quoteRef, ask) : ask());
      setPoSupported(customerPoSupported);
      setFiles(listed);
    } catch (err) {
      setFiles([]);
      setUnavailable(`Attachments are not available right now. ${friendlyError(err, "File storage may not be configured.")}`);
    } finally {
      setLoading(false);
    }
  }, [quoteRef]);

  useEffect(() => { void load(true); }, [load]);

  async function upload(event: React.ChangeEvent<HTMLInputElement>, kind: "file" | "customer_po" = "file") {
    const input = event.target;
    const picked = Array.from(input.files || []);
    input.value = "";
    if (!picked.length) return;
    setUploading(true);
    let uploaded = 0;
    try {
      if (!supabase) throw new Error("Supabase is not configured.");
      const organizationId = await getCurrentOrganizationId();
      const { data: userData } = await supabase.auth.getUser();
      const skipped: string[] = [];
      for (const file of picked) {
        if (file.size > MAX_ATTACHMENT_BYTES) { skipped.push(file.name); continue; }
        await uploadQuoteAttachment(supabase as unknown as QuoteAttachmentUploader, {
          organizationId,
          quoteRef,
          file,
          uploadedBy: userData.user?.id ?? null,
          kind,
        });
        void auditEvent({ action: "UPLOAD_ATTACHMENT", entityTable: "quote_attachments", entityId: quoteRef, metadata: { file: file.name, size: file.size, kind } });
        uploaded += 1;
      }
      const message = uploadSummary(uploaded, skipped);
      if (uploaded) toast.success(message); else toast.error(message);
      if (uploaded && skipped.length) toast.error(`Not uploaded (over 20 MB): ${skipped.join(", ")}`);
    } catch (err) {
      toast.error(userMessage(err, "Could not upload attachment"));
    } finally {
      if (uploaded > 0) await load();
      setUploading(false);
    }
  }

  async function download(file: AttachmentRow) {
    try {
      if (!supabase) throw new Error("Supabase is not configured.");
      const { data, error } = await supabase.storage.from("quote-attachments").createSignedUrl(file.file_path, 60, { download: file.file_name });
      if (error || !data?.signedUrl) throw error ?? new Error("Could not create download link");
      window.open(data.signedUrl, "_blank", "noopener");
      void auditEvent({ action: "DOWNLOAD_ATTACHMENT", entityTable: "quote_attachments", entityId: quoteRef, metadata: { file: file.file_name } });
    } catch (err) {
      toast.error(friendlyError(err, "Could not download attachment"));
    }
  }

  function remove(file: AttachmentRow) {
    void run(async () => {
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const use = await readQuoteFileUse(supabase, file);
        if (use.kind !== "free") { toast.error(quoteFileRefusal(use)); return; }
        if (!window.confirm(quoteFileQuestion(file.file_name, quoteRef, use))) return;
        const outcome = await removeQuoteAttachment(supabase, file, use);
        if (outcome.kind === "removed") toast.success(file.kind === "customer_po" ? "File removed. The PO number on the quote is unchanged." : "File removed");
        else if (outcome.kind === "refused") toast.error(outcome.message);
        else if (outcome.kind === "changed") toast.error("Which jobs use this file has just changed. Nothing was removed. Try again.");
        else if (outcome.kind === "jobs_failed") toast.error("Couldn't take this PO off every job, so it stays on the quote. Try again.");
        else toast.error("This file has already been removed. The list has been read again.");
        if (outcome.kind === "removed" || outcome.kind === "already_gone") await load();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn't remove the file. Try again."));
      }
    });
  }

  return (
    <div className="space-y-2 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-950"><Paperclip className="size-4" /> Attachments</h3>
        <label className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-sm font-medium hover:bg-slate-50 ${uploading || unavailable ? "pointer-events-none opacity-50" : ""}`}>
          <Upload className="size-3.5" /> {uploading ? "Uploading..." : "Upload"}
          <input type="file" multiple className="hidden" onChange={(event) => void upload(event)} disabled={uploading || Boolean(unavailable)} />
        </label>
      </div>
      <p className="text-xs text-slate-500">Material lists, certifications and drawings. Stored privately; max 20 MB per file.</p>
      {poSupported ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span>The customer&apos;s purchase order goes in the job pack: the job made from this quote lists it, and the workshop can open it.</span>
          <input ref={poInput} type="file" aria-label="Customer PO file" className="hidden" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(event) => void upload(event, "customer_po")} disabled={uploading || Boolean(unavailable)} />
          <Button type="button" size="sm" variant="outline" disabled={uploading || Boolean(unavailable)} onClick={() => poInput.current?.click()}><Upload className="size-3.5" /> Upload customer PO</Button>
        </div>
      ) : null}
      {unavailable ? <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{unavailable}</div> : null}
      {loading ? <Skeleton className="h-10" /> : files.length ? (
        <ul className="divide-y rounded-lg border text-sm">
          {files.map((file) => (
            <li key={file.id} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <span className="min-w-0 break-words font-medium text-slate-900 sm:truncate">{file.kind === "customer_po" ? <Badge variant="outline" className="mr-2 text-xs font-normal">Customer PO</Badge> : null}{file.file_name} <span className="font-normal text-slate-500">{formatBytes(file.size_bytes)}</span></span>
              <span className="flex shrink-0 flex-wrap gap-2 sm:justify-end">
                <Button variant="outline" size="sm" onClick={() => void download(file)}><Download className="size-3.5" /> Download</Button>
                {canRemove ? <Button variant="outline" size="sm" disabled={removing} aria-label={`Remove ${file.file_name}`} onClick={() => remove(file)}><Trash2 className="size-3.5" /> Remove</Button> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : !unavailable ? <p className="text-sm text-slate-500">No attachments yet.</p> : null}
    </div>
  );
}
