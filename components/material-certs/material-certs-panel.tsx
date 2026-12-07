"use client";

/**
 * Material certs on a purchase order (Track F, proposal p192). Shown inside the PO's detail box only while the company has Material certs
 * switched on and the person is admin or office. Pick the line, the job and the cert file (a PO file, or upload one: it is filed on the PO).
 * When a job is given, the file also goes in that job's cert pack, picked or uploaded alike (once; lib/material-certs/cert-pack.ts). The cert and heat/cast numbers are suggested from the file name (plain text rules,
 * lib/material-certs/suggest.ts); the person checks or changes them and presses Confirm. A wrong record is removed with a reason.
 *
 * Inputs: the PO's id, ref, status and stored items, and the job it is for (number and id, if linked). When the page was opened from an inbox email
 * (?po=<this PO, or none>&email=...&attachment=..., Track A / Track C; read by the page before it cleans its address), the record carries those ids.
 * Outputs: none of its own; every change is a guarded database call (lib/material-certs/store.ts). A missing database update shows
 * "not available yet" and changes nothing.
 * Must not change: nothing is stored as confirmed until a person presses Confirm; one request id per press (re-sent on a retry); the job's
 * worksheet heat/cast field is never filled in from here.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { FileBadge } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type DocumentAttachment, DOCUMENT_ATTACHMENT_ACCEPT, addAttachment, attachmentProblem, listAttachments } from "@/lib/document-attachments";
import { friendlyError } from "@/lib/friendly-error";
import { defaultCertPackIo, putInCertPack } from "@/lib/material-certs/cert-pack";
import { type MaterialCert, canAddCert, certLineOptions, confirmProblem } from "@/lib/material-certs/certs";
import { confirmCert, findJob, loadCerts, recordCert, removeCert } from "@/lib/material-certs/store";
import { type CertSuggestion, suggestCertNumbers } from "@/lib/material-certs/suggest";
import type { StoredPoItem } from "@/lib/purchase-order-lines";
import { supabase } from "@/lib/supabase";
import { type Db, newRequestId } from "@/lib/supplier-side/db";
import { type InboxLink, inboxLinkForPo, inboxLinkFromQuery } from "@/lib/supplier-side/email-link";
import { MATERIAL_CERTS_ON_MARKER, canUseSupplierSide } from "@/lib/supplier-side/switches";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { useUser } from "@/lib/use-user";

type Props = {
  purchaseOrderId: string; poRef: string; status: string; items: StoredPoItem[] | null | undefined; jobNo?: string | null;
  /** The PO's linked job's id (with jobNo): used as is when that number is typed, so a duplicate job number never picks another job. */
  jobId?: string | null;
  /** The inbox ids the page read from its address before cleaning it (lib/supplier-side/email-link.ts inboxLinkForPo). */
  inboxLink?: InboxLink | null;
};

export function MaterialCertsPanel(props: Props) {
  const on = useCompanyUiSwitch(MATERIAL_CERTS_ON_MARKER);
  const { activeRole } = useUser();
  if (!on || !canUseSupplierSide(activeRole) || !supabase || props.purchaseOrderId.startsWith("demo-")) return null;
  return <MaterialCertsBody {...props} db={supabase as unknown as Db} />;
}

const NO_SUGGESTION: CertSuggestion = { certNo: null, heatNo: null, source: "none" };

function MaterialCertsBody({ purchaseOrderId, poRef, status, items, jobNo, jobId: linkedJobId, inboxLink, db }: Props & { db: Db }) {
  const [state, setState] = useState<"loading" | "ready" | "error" | "unavailable">("loading");
  const [certs, setCerts] = useState<MaterialCert[]>([]);
  const [files, setFiles] = useState<DocumentAttachment[]>([]);
  const lines = useMemo(() => certLineOptions(items), [items]);
  const [line, setLine] = useState("");
  const [job, setJob] = useState(jobNo ?? "");
  const [fileId, setFileId] = useState("");
  const [suggestion, setSuggestion] = useState<CertSuggestion>(NO_SUGGESTION);
  const [certNo, setCertNo] = useState("");
  const [heatNo, setHeatNo] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<Record<string, { cert: string; heat: string }>>({});
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeReason, setRemoveReason] = useState("");
  const requestId = useRef<string | null>(null);
  /** The file uploaded in this visit (its bytes are at hand, so the cert pack copy needs no download). */
  const uploaded = useRef<{ attachmentId: string; file: File } | null>(null);
  /** The cert pack copy already made for this file and job, so a retry never adds it twice. */
  const packed = useRef<{ attachmentId: string; jobId: string; jobFileId: string } | null>(null);
  const upload = useRef<HTMLInputElement>(null);

  const link = useMemo(
    () => inboxLinkForPo(inboxLink ?? inboxLinkFromQuery(typeof window === "undefined" ? "" : window.location.search), purchaseOrderId),
    [inboxLink, purchaseOrderId],
  );

  const load = useCallback(async () => {
    setState("loading");
    const loaded = await loadCerts(db, purchaseOrderId);
    if (loaded.status !== "ready") return setState(loaded.status);
    setCerts(loaded.value);
    try {
      setFiles(await listAttachments({ kind: "purchase_order", id: purchaseOrderId }));
    } catch {
      setFiles([]);
    }
    setState("ready");
  }, [db, purchaseOrderId]);
  useEffect(() => { void load(); }, [load]);

  /** Choosing a file fills the two boxes with what its name suggests. The person can change them before Confirm. */
  function chooseFile(id: string, name?: string) {
    requestId.current = null; // a different file is a different record: a retry never confirms file B's numbers on file A's record
    setFileId(id);
    const fileName = name ?? files.find((f) => f.id === id)?.file_name ?? "";
    const next = id ? suggestCertNumbers(fileName) : NO_SUGGESTION;
    setSuggestion(next);
    setCertNo(next.certNo ?? "");
    setHeatNo(next.heatNo ?? "");
  }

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
      uploaded.current = { attachmentId: added.id, file };
      chooseFile(added.id, added.file_name);
      toast.success(`${added.file_name} filed on ${poRef}`);
    } catch (error) {
      toast.error(friendlyError(error, "Couldn't file the cert."));
    } finally {
      setBusy(false);
    }
  }

  async function addAndConfirm() {
    if (line === "") return void toast.error("Pick the line the cert is for.");
    if (!fileId) return void toast.error("Pick or upload the cert file.");
    const problem = confirmProblem(certNo, heatNo);
    if (problem) return void toast.error(problem);
    setBusy(true);
    try {
      let jobId: string | null = null;
      if (job.trim()) {
        const found = await findJob(db, job, linkedJobId && jobNo ? { id: linkedJobId, jobNo } : null);
        if (found.status !== "ready") return void toast.error(found.status === "error" ? found.message : "Jobs can't be read right now.");
        if (!found.value) return void toast.error(`No job ${job.trim()} was found.`);
        jobId = found.value.id;
      }
      // With a job, the cert file also goes in the job's cert pack (once), whether it was uploaded here or picked from the PO's files.
      // The PO keeps its copy. The pack file is reused only for this same PO file already recorded on the job; a different cert is always
      // added (under a distinct name if its name is taken).
      let jobFileId: string | null = null;
      let packNote = "";
      if (jobId) {
        if (packed.current?.attachmentId === fileId && packed.current.jobId === jobId) {
          jobFileId = packed.current.jobFileId;
        } else {
          const chosen = files.find((f) => f.id === fileId);
          if (!chosen) return void toast.error("Pick or upload the cert file.");
          const fresh = uploaded.current?.attachmentId === fileId ? uploaded.current.file : null;
          const pack = await putInCertPack(defaultCertPackIo, jobId, { attachmentId: fileId, attachment: chosen, file: fresh }, certNo.trim() || heatNo.trim());
          packed.current = { attachmentId: fileId, jobId, jobFileId: pack.jobFileId };
          jobFileId = pack.jobFileId;
          packNote = pack.added ? ` Also added to job ${job.trim()}'s cert pack.` : ` Already in job ${job.trim()}'s cert pack.`;
        }
      }
      requestId.current ??= newRequestId();
      const recorded = await recordCert(db, {
        purchaseOrderId, lineIndex: Number(line), jobId, poAttachmentId: fileId, jobFileId, suggestion,
        inboundEmailId: link?.inboundEmailId ?? null, graphAttachmentId: link?.graphAttachmentId ?? null, requestId: requestId.current,
      });
      if (!recorded.ok) return void toast.error(recorded.message);
      requestId.current = null;
      uploaded.current = null;
      packed.current = null;
      const confirmed = await confirmCert(db, recorded.value.material_cert_id, certNo, heatNo);
      if (!confirmed.ok) toast.error(`The cert was saved but not confirmed: ${confirmed.message} Confirm it in the list above.${packNote}`);
      else toast.success(`Cert confirmed on ${poRef}, line ${Number(line) + 1}.${packNote}`);
      setLine("");
      chooseFile("");
      await load();
    } catch (error) {
      toast.error(friendlyError(error, "Couldn't put the cert in the job's cert pack. Nothing was recorded."));
    } finally {
      setBusy(false);
    }
  }

  async function confirmExisting(cert: MaterialCert) {
    const entry = confirming[cert.id] ?? { cert: cert.suggestedCertNo ?? "", heat: cert.suggestedHeatNo ?? "" };
    const problem = confirmProblem(entry.cert, entry.heat);
    if (problem) return void toast.error(problem);
    setBusy(true);
    const result = await confirmCert(db, cert.id, entry.cert, entry.heat);
    setBusy(false);
    if (!result.ok) return void toast.error(result.message);
    toast.success("Cert confirmed");
    await load();
  }

  async function confirmRemove(id: string) {
    setBusy(true);
    const result = await removeCert(db, id, removeReason);
    setBusy(false);
    if (!result.ok) return void toast.error(result.message);
    setRemoving(null);
    setRemoveReason("");
    toast.success("Cert record removed. The file stays where it was filed.");
    await load();
  }

  const addable = canAddCert(status) && lines.length > 0;

  return (
    <section data-testid="material-certs-panel" className="space-y-3 rounded-lg border p-3">
      <h3 className="flex items-center gap-2 font-semibold"><FileBadge className="size-4" /> Material certs</h3>
      {state === "loading" ? <p className="text-slate-500">Loading material certs…</p> : null}
      {state === "unavailable" ? <p role="status" className="text-slate-600">Material certs isn&apos;t available yet: the database update hasn&apos;t been applied. Files can still be added below.</p> : null}
      {state === "error" ? <p role="alert" className="text-red-700">Material certs can&apos;t be read right now. <Button variant="link" className="h-auto p-0" onClick={() => void load()}>Retry</Button></p> : null}
      {state === "ready" ? (
        <>
          {certs.length ? (
            <ul className="space-y-2">
              {certs.map((cert) => {
                const entry = confirming[cert.id] ?? { cert: cert.suggestedCertNo ?? "", heat: cert.suggestedHeatNo ?? "" };
                return (
                  <li key={cert.id} data-testid="material-cert" className={cert.state === "removed" ? "text-slate-400" : ""}>
                    <span className="font-medium">Line {cert.lineIndex + 1}</span> {cert.lineDescription}
                    {cert.state === "confirmed" ? `: cert ${cert.certNo ?? "-"}, heat ${cert.heatNo ?? "-"}` : null}
                    {cert.state === "removed" ? ` (removed: ${cert.removeReason ?? ""})` : null}
                    {cert.state === "suggested" ? (
                      <span className="mt-1 flex flex-wrap items-center gap-2">
                        <span className="text-amber-800">Not confirmed yet.</span>
                        <Input aria-label="Cert number" placeholder="Cert no." maxLength={60} className="h-8 w-36" value={entry.cert}
                          onChange={(e) => setConfirming((c) => ({ ...c, [cert.id]: { ...entry, cert: e.target.value } }))} />
                        <Input aria-label="Heat or cast number" placeholder="Heat/cast no." maxLength={60} className="h-8 w-36" value={entry.heat}
                          onChange={(e) => setConfirming((c) => ({ ...c, [cert.id]: { ...entry, heat: e.target.value } }))} />
                        <Button size="sm" disabled={busy} onClick={() => void confirmExisting(cert)}>Confirm</Button>
                      </span>
                    ) : null}
                    {cert.state !== "removed" && removing !== cert.id ? <Button variant="link" className="ml-2 h-auto p-0" disabled={busy} onClick={() => { setRemoving(cert.id); setRemoveReason(""); }}>Remove</Button> : null}
                    {removing === cert.id ? (
                      <span className="mt-1 flex flex-wrap items-center gap-2">
                        <Input aria-label="Why remove it" placeholder="Why? (3 to 500 characters)" maxLength={500} className="h-8 w-64" value={removeReason} onChange={(e) => setRemoveReason(e.target.value)} />
                        <Button size="sm" variant="outline" disabled={busy || removeReason.trim().length < 3} onClick={() => void confirmRemove(cert.id)}>Remove record</Button>
                        <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-slate-600">No certs filed on this order yet.</p>}
          {addable ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {link?.inboundEmailId ? <p role="status" className="text-slate-600 sm:col-span-2">Filing a cert from an email: the record will be linked to it.</p> : null}
              <label className="space-y-1"><span className="block text-slate-600">Line</span>
                <select aria-label="Line the cert is for" className="h-9 w-full rounded-md border px-2" value={line} onChange={(e) => { requestId.current = null; setLine(e.target.value); }}>
                  <option value="">Pick a line</option>
                  {lines.map((l) => <option key={l.index} value={l.index}>{l.index + 1}. {l.description}</option>)}
                </select>
              </label>
              <label className="space-y-1"><span className="block text-slate-600">Job no. (optional)</span><Input maxLength={50} value={job} onChange={(e) => { requestId.current = null; setJob(e.target.value); }} /></label>
              <label className="space-y-1 sm:col-span-2"><span className="block text-slate-600">Cert file</span>
                <span className="flex flex-wrap items-center gap-2">
                  <select aria-label="Cert file" className="h-9 rounded-md border px-2" value={fileId} onChange={(e) => chooseFile(e.target.value)}>
                    <option value="">None</option>
                    {files.map((file) => <option key={file.id} value={file.id}>{file.file_name}</option>)}
                  </select>
                  <input ref={upload} type="file" accept={DOCUMENT_ATTACHMENT_ACCEPT} className="hidden" onChange={(e) => void onUpload(e.target.files)} />
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => upload.current?.click()}>Upload cert</Button>
                </span>
              </label>
              {fileId ? (
                <>
                  <label className="space-y-1"><span className="block text-slate-600">Cert no.</span><Input maxLength={60} value={certNo} onChange={(e) => setCertNo(e.target.value)} /></label>
                  <label className="space-y-1"><span className="block text-slate-600">Heat/cast no.</span><Input maxLength={60} value={heatNo} onChange={(e) => setHeatNo(e.target.value)} /></label>
                  <p className="text-slate-600 sm:col-span-2">{suggestion.source === "none" ? "Nothing could be read from the file name: type the numbers from the cert." : "Suggested from the file name. Check them against the cert before you confirm."}</p>
                  <div className="sm:col-span-2"><Button disabled={busy} onClick={() => void addAndConfirm()} className="bg-brand text-brand-ink">{busy ? "Saving…" : "Confirm cert"}</Button></div>
                </>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
