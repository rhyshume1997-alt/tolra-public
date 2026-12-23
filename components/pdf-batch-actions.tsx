"use client";

/**
 * BOUNDARY (modules 3, 4 and 7): two toolbar buttons for the ticked documents of any list: "Download PDFs (.zip)" and "Print selected PDFs"
 * (left out with print={false}, for a list whose toolbar already prints a pack).
 * Inputs: the ticked items, how each is named and recorded, and the page's own PDF builder (the one its single download uses).
 * Outputs: a .zip saved to the device, or one joined PDF opened in a new tab, where the person presses Print.
 * Must not change: nothing is emailed or changed in the database; when any PDF can't be made, the person is told exactly which before
 * getting the rest; Cancel leaves nothing behind; the print tab opens from a real press, so a browser doesn't block it as a pop-up.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { type CompanyProfile, requireCompanyProfile } from "@/lib/company";
import { toDateInput } from "@/lib/dates";
import { pdfErrorMessage } from "@/lib/download-pdf";
import { auditPdfsHandedOver, type BuiltPdf, buildPdfBatch, type DocumentNoun, type FailedPdf, pdfBatchProblem, type PdfDetails } from "@/lib/pdf-batch";
import { mergePdfs } from "@/lib/pdf-merge";
import { ZipLimitError, zipStore } from "@/lib/zip-store";

type Way = "zip" | "print";
/** `joined` is the one PDF to print; null when the PDFs couldn't be joined (or for a .zip). */
type Finished = { step: "finished"; way: Way; built: BuiltPdf[]; failed: FailedPdf[]; joined: Blob | null };
type Stage = { step: "making"; way: Way; done: number; total: number } | Finished;

/** The new tab may still need the file to save or reload it, so its address is kept this long. */
const PRINT_TAB_MS = 10 * 60_000;
const SAVE_MS = 60_000;

function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), SAVE_MS);
}

export function PdfBatchActions<T>({ items, describe, build, noun, zipName, print = true, disabled = false }: {
  /** The ticked items, in the order they should print. */
  items: T[];
  describe: (item: T) => PdfDetails;
  /** The page's own builder. The company details are read once for the lot and passed to each. */
  build: (item: T, profile: CompanyProfile) => Promise<ReactElement>;
  noun: DocumentNoun;
  /** Start of the .zip's name; the day is added: "Invoices" saves "Invoices 2026-12-23.zip". */
  zipName: string;
  /** false: no "Print selected PDFs" button. */
  print?: boolean;
  disabled?: boolean;
}) {
  const [stage, setStage] = useState<Stage | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  const named = (count: number) => `${count} ${count === 1 ? noun.one : noun.many}`;

  function close() {
    running.current?.abort();
    running.current = null;
    setStage(null);
  }

  function saveZip(built: BuiltPdf[], failed: FailedPdf[]) {
    try {
      saveFile(zipStore(built.map((file) => ({ name: file.filename, data: file.bytes }))), `${zipName} ${toDateInput(new Date())}.zip`);
    } catch (error) {
      toast.error(error instanceof ZipLimitError ? error.message : "Couldn't make the .zip. Try again.");
      return;
    }
    auditPdfsHandedOver(built);
    toast.success(`${named(built.length)} downloaded in one .zip${failed.length ? `. Not in it: ${failed.map((file) => file.label).join(", ")}` : ""}`);
    setStage(null);
  }

  function openToPrint({ joined, built }: Finished) {
    if (!joined) return;
    const url = URL.createObjectURL(joined);
    if (!window.open(url, "_blank")) {
      URL.revokeObjectURL(url);
      toast.error("Your browser blocked the new tab. Allow pop-ups for this site, then press the button again.");
      return;
    }
    window.setTimeout(() => URL.revokeObjectURL(url), PRINT_TAB_MS);
    auditPdfsHandedOver(built);
    setStage(null);
  }

  async function start(way: Way) {
    if (running.current) return;
    const problem = pdfBatchProblem(items.length, noun);
    if (problem) { toast.error(problem); return; }
    const control = new AbortController();
    running.current = control;
    setStage({ step: "making", way, done: 0, total: items.length });
    try {
      const profile = await requireCompanyProfile();
      const result = await buildPdfBatch({
        items, describe, noun, build: (item) => build(item, profile), signal: control.signal,
        onProgress: (done, total) => { if (!control.signal.aborted) setStage({ step: "making", way, done, total }); },
      });
      if (result.status === "cancelled") return;
      const { built, failed } = result;
      let joined: Blob | null = null;
      if (way === "print" && built.length) {
        try {
          const bytes = built.length === 1 ? built[0].bytes : await mergePdfs(built.map((file) => file.bytes));
          joined = new Blob([bytes as BlobPart], { type: "application/pdf" });
        } catch (error) {
          console.error("[pdf-batch] joining failed", error);
        }
      }
      if (control.signal.aborted) return;
      // Everything asked for is in the .zip: save it straight away. Otherwise the person sees what is missing first.
      if (way === "zip" && !failed.length) {
        saveZip(built, failed);
        setStage(null);
      } else setStage({ step: "finished", way, built, failed, joined });
    } catch (error) {
      if (control.signal.aborted) return;
      toast.error(pdfErrorMessage(error));
      setStage(null);
    } finally {
      if (running.current === control) running.current = null;
    }
  }

  return (
    <>
      <Button variant="outline" disabled={disabled || stage !== null} onClick={() => void start("zip")}>Download PDFs (.zip)</Button>
      {print ? <Button variant="outline" disabled={disabled || stage !== null} title={`Prints the ${noun.many} themselves, as their PDFs`} onClick={() => void start("print")}>Print selected PDFs</Button> : null}
      <Dialog open={stage !== null} onOpenChange={(open) => { if (!open) close(); }}>
        {/* A stray click beside the box must not throw the work away: Cancel, the X or Escape do. */}
        <DialogContent onInteractOutside={(event) => event.preventDefault()}>
          {stage?.step === "making" ? <Making done={stage.done} total={stage.total} named={named} onCancel={close} /> : null}
          {stage?.step === "finished" ? (
            <Result stage={stage} named={named} onClose={close} onZip={() => saveZip(stage.built, stage.failed)} onPrint={() => openToPrint(stage)} />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Making({ done, total, named, onCancel }: { done: number; total: number; named: (count: number) => string; onCancel: () => void }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Making PDFs for {named(total)}</DialogTitle>
        <DialogDescription>Keep this page open until it finishes.</DialogDescription>
      </DialogHeader>
      <div role="progressbar" aria-label="PDFs made" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="h-2 w-full overflow-hidden rounded-none bg-slate-200">
        <div className="h-full bg-brand" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      <p className="text-sm">{done} of {total} done</p>
      <div className="flex justify-end"><Button variant="outline" onClick={onCancel}>Cancel</Button></div>
    </>
  );
}

function Result({ stage, named, onClose, onZip, onPrint }: { stage: Finished; named: (count: number) => string; onClose: () => void; onZip: () => void; onPrint: () => void }) {
  const { way, built, failed, joined } = stage;
  const total = built.length + failed.length;
  const others = failed.length ? "the other " : "";
  const cannotJoin = way === "print" && built.length > 0 && !joined;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{failed.length ? `${failed.length} of ${named(total)} couldn't be made into a PDF` : cannotJoin ? "These PDFs couldn't be put together for printing" : `${named(total)} ready to print`}</DialogTitle>
        <DialogDescription>
          {!built.length ? "There is nothing to download or print."
            : cannotJoin ? "You can download them in one .zip and print each from there."
            : way === "print" ? "They open in a new tab as one PDF. Press Print there."
            : "These are missing from the .zip. You can still download the rest."}
        </DialogDescription>
      </DialogHeader>
      {failed.length ? (
        <ul className="max-h-60 space-y-1 overflow-y-auto text-sm" aria-label="PDFs that couldn't be made">
          {failed.map((file, i) => <li key={i}><span className="font-mono">{file.label}</span>: {file.reason}</li>)}
        </ul>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onClose}>{built.length ? "Cancel" : "Close"}</Button>
        {built.length ? (
          way === "print" && joined
            ? <Button className="bg-brand text-brand-ink hover:bg-brand-hover" onClick={onPrint}>Open {others}{built.length} to print</Button>
            : <Button className="bg-brand text-brand-ink hover:bg-brand-hover" onClick={onZip}>Download {others}{built.length} (.zip)</Button>
        ) : null}
      </div>
    </>
  );
}
