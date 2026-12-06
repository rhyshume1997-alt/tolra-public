"use client";

/**
 * BOUNDARY (Module 2 — Jobs): the "Batch / Cast Traceability" button on the Job Board toolbar and its READ-ONLY dialog.
 * Inputs: none (role and hidden sections come from useUser). Output: a search box for a heat/cast no. or material cert no., the tree
 * Material → Jobs → Supplier POs / Inspections / Despatched customers, and a CSV of the affected despatches for recall drills.
 * Renders nothing for workshop, viewer, demo mode or an unconfigured Supabase; reads nothing until a search of 2+ characters is run.
 * Shows no prices or costs. A failed read shows an error with Retry; a capped list says the result may be incomplete.
 * Must not change: read-only; the reads and their rules live in lib/jobs/batch-traceability.ts.
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fmtDate } from "@/lib/dates";
import { databaseHas124 } from "@/lib/db-features";
import { DEMO_MODE } from "@/lib/demo";
import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { DESPATCH_CSV_COLUMNS, MIN_TRACE_CHARS, type TraceResult, canUseBatchTraceability, despatchCsvRows, loadBatchTraceability, traceTerm } from "@/lib/jobs/batch-traceability";
import { CSV_TYPE, downloadFile, toCsv } from "@/lib/spreadsheet";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

export const TRACE_ERROR_TEXT = "Traceability can't be read right now.";
export const TRACE_INCOMPLETE_TEXT = `This result may be incomplete: a list reached the ${MAX_LIST_ROWS.toLocaleString("en-GB")}-record read limit.`;

export function BatchTraceabilityButton() {
  const { activeRole, hiddenSections } = useUser();
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [result, setResult] = useState<TraceResult | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  if (!canUseBatchTraceability(activeRole) || DEMO_MODE || !isSupabaseConfigured) return null;

  const search = async () => {
    if (!supabase || !traceTerm(term)) return;
    setState("loading");
    setResult(null);
    try {
      const has124 = await databaseHas124();
      setResult(await loadBatchTraceability(supabase, { term, role: activeRole, hiddenSections, has124 }));
      setState("idle");
    } catch {
      setState("error");
    }
  };
  const exportCsv = () => {
    if (!result) return;
    const safe = result.term.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 40);
    downloadFile(`traceability-${safe}.csv`, toCsv(DESPATCH_CSV_COLUMNS, despatchCsvRows(result)), CSV_TYPE);
  };

  return (
    <>
      <Button type="button" variant="outline" data-testid="batch-trace-open" onClick={() => setOpen(true)}>Batch / Cast Traceability</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader><DialogTitle>Batch / cast traceability</DialogTitle></DialogHeader>
          <DialogDescription>Read-only recall lookup: enter a heat / cast no. or material cert no. to see every job, supplier PO, inspection and despatch it went into. No prices are shown.</DialogDescription>
          <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void search(); }}>
            <Input aria-label="Heat / cast or material cert no." placeholder="Heat / cast or cert no." value={term} maxLength={100} onChange={(event) => setTerm(event.target.value)} />
            <Button type="submit" disabled={state === "loading" || !traceTerm(term)}>{state === "loading" ? "Searching…" : "Trace"}</Button>
          </form>
          {term.trim() && !traceTerm(term) ? <p className="text-xs text-muted-foreground">Enter at least {MIN_TRACE_CHARS} characters.</p> : null}
          {state === "error" ? (
            <p className="text-sm text-red-700" data-testid="batch-trace-error">{TRACE_ERROR_TEXT} <button type="button" className="font-medium underline" onClick={() => void search()}>Retry</button></p>
          ) : null}
          {result ? <BatchTraceTree result={result} onExport={exportCsv} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The tree itself (no reads): exported so the rendering can be unit tested. */
export function BatchTraceTree({ result, onExport }: { result: TraceResult; onExport?: () => void }) {
  if (!result.nodes.length) return <p className="text-sm" data-testid="batch-trace-empty">No job has a heat / cast no. or material cert no. containing &ldquo;{result.term}&rdquo;.</p>;
  return (
    <div className="max-h-[60vh] space-y-3 overflow-y-auto text-sm" data-testid="batch-trace-result">
      {result.truncated ? <p className="font-semibold text-red-700" data-testid="batch-trace-incomplete">{TRACE_INCOMPLETE_TEXT}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          <strong>{result.nodes.length}</strong> job{result.nodes.length === 1 ? "" : "s"}
          {result.deliveriesHidden ? null : <>, <strong>{result.despatches.length}</strong> despatch{result.despatches.length === 1 ? "" : "es"} to <strong>{result.customers.length}</strong> customer{result.customers.length === 1 ? "" : "s"}{result.customers.length ? `: ${result.customers.join(", ")}` : ""}</>}
        </p>
        {result.deliveriesHidden || !onExport ? null : <Button type="button" size="sm" variant="outline" disabled={!result.despatches.length} onClick={onExport}>Download despatches CSV</Button>}
      </div>
      {result.posHidden ? <p className="text-xs text-muted-foreground">Supplier purchase orders are hidden for you, so they are not shown.</p> : null}
      {result.posUnavailable ? <p className="text-xs text-muted-foreground">Supplier purchase orders can&apos;t be traced to jobs on this database yet.</p> : null}
      {result.deliveriesHidden ? <p className="text-xs text-muted-foreground">Delivery notes are hidden for you, so despatches are not shown.</p> : null}
      <ul className="space-y-2">
        {result.nodes.map(({ job, pos, inspections, deliveries }) => (
          <li key={job.id} className="rounded border border-slate-200 p-2" data-testid="batch-trace-job">
            <div className="font-semibold">{job.jobNo} · {job.customer}{job.description ? <span className="font-normal text-slate-600"> · {job.description}</span> : null}</div>
            <div className="text-xs text-slate-600">Heat / cast: {job.heatCastNo || "-"} · Material cert: {job.materialCertNo || "-"}</div>
            <ul className="mt-1 ml-4 list-disc space-y-0.5 text-xs">
              {result.posHidden || result.posUnavailable ? null : <li>Material source: {pos.length ? pos.map((po) => `${po.ref}${po.supplier ? ` (${po.supplier})` : ""} ${po.status.replace("_", " ")}`).join("; ") : "no linked supplier PO"}</li>}
              <li>Inspection: {inspections.length ? inspections.map((ins) => `${ins.result}${ins.result === "concession" && ins.concessionReason ? ` (${ins.concessionReason})` : ""}, ${ins.releaseDecision}, ${fmtDate(ins.inspectedAt)} by ${ins.inspector}`).join("; ") : "not inspected"}</li>
              {result.deliveriesHidden ? null : <li>Despatched: {deliveries.length ? deliveries.map((dn) => `${dn.dnNumber} to ${dn.customer || "-"}${dn.date ? ` on ${fmtDate(dn.date)}` : ""} (${dn.status})`).join("; ") : "not despatched"}</li>}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
