"use client";

/**
 * BOUNDARY (module 3, Quotes; also mounted on a job's worksheet): the "Bought in" and "Profit" line.
 * Inputs: which quote or job, and for a quote its lines as the details dialog holds them (undefined while they are being read) or that they
 * couldn't be read. Outputs: one line of figures, or nothing for a person who may not see them.
 * On a job's worksheet the job, its invoices, orders and quote lines are read once for this line and the panels beside it (job-opening).
 * Must not change: permissions and purchase orders are asked of the database each time a quote or job is opened, once; a quote's lines arriving
 * or changing works the figure out again from the same answers. Until everything is in, no figure shows; a failed read is never a 0.
 */
import { useEffect, useMemo, useState } from "react";

import { JobProfitabilityActuals } from "@/components/job-profitability-actuals";
import { useJobOpening } from "@/components/jobs/job-opening-context";
import { ReadyLink } from "@/components/ui/ready-link";

import { databaseHas124 } from "@/lib/db-features";
import { DEMO_MODE } from "@/lib/demo";
import { type LinkedPo, type ProfitFigure, type ProfitInputs, type SellLine, boughtInText, profitFigure, profitText } from "@/lib/purchase-order-link";
import { supabase } from "@/lib/supabase";
import { isCancelledJob } from "@/lib/job-status";
import { useUser } from "@/lib/use-user";

const OFFICE = new Set(["admin", "office"]);

type LinkedOrder = LinkedPo & { po_ref?: string | null; po_number?: string | null };
/** What was read, and for which quote or job: never used for another one. */
type Answer = { of: string; inputs: ProfitInputs; linked: LinkedOrder[] };

/**
 * The small "Bought in" + "Profit" line on a quote's details and on a job's worksheet (migration 124): what was bought from suppliers for it
 * (the linked supplier purchase orders) and sell minus buy, ex VAT, as "Profit (estimate)" (sell as quoted) or "Profit (actual)" (sell as
 * invoiced less credit notes), or "Profit unavailable" with no number when the viewer can't see invoices, quotes or purchase orders or any
 * input is missing or unreadable (lib/purchase-order-link.ts has the rule). Office and admin only: for
 * workshop and viewer nothing is rendered and nothing is read. Hidden until 124 is applied. "Raise supplier PO" opens a new purchase order
 * already linked to this quote or job (one click, optional).
 */
export function BoughtInProfit({ kind, id, quoteLines, linesFailed = false }: {
  kind: "quote" | "job";
  id: string | undefined;
  /** The quote's lines as the details dialog already holds them (kind "quote"); undefined until they are read. */
  quoteLines?: SellLine[];
  /** The quote's lines couldn't be read: "Profit unavailable", not a wait without end. */
  linesFailed?: boolean;
}) {
  const { activeRole } = useUser();
  const office = OFFICE.has(activeRole) && !DEMO_MODE;
  const [has124, setHas124] = useState<boolean | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const of = `${kind}:${id ?? ""}`;
  const jobReads = useJobOpening(kind === "job" ? id : null);

  useEffect(() => {
    if (!office) return;
    let active = true;
    void databaseHas124().then((present) => { if (active) setHas124(present); });
    return () => { active = false; };
  }, [office]);

  useEffect(() => {
    if (!office || !has124 || !id || !supabase || id.startsWith("demo")) return;
    const db = supabase;
    let active = true;
    setAnswer(null);
    void (async () => {
      // Each read gives its rows, or null when it failed: a failure is never an empty list, so it can never read as 0.
      const rows = async <T,>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[] | null> => {
        try {
          const { data, error } = await query;
          return error || !Array.isArray(data) ? null : (data as T[]);
        } catch {
          return null;
        }
      };
      /** A list read once for the job's panels: null when it failed or when there were too many to read them all. */
      const shared = async (read: Promise<{ rows: Record<string, unknown>[]; truncated: boolean }>) => {
        const got = await read.catch(() => null);
        return { data: got && !got.truncated ? got.rows : null, error: null };
      };
      const allowed = async (section: string): Promise<boolean | null> => {
        try {
          const { data, error } = await db.rpc("section_allowed", { p_section: section });
          return error ? null : data === true;
        } catch {
          return null;
        }
      };
      const [invoicesOk, quotesOk, posOk] = await Promise.all([allowed("invoices"), allowed("quotes"), allowed("purchase-orders")]);
      const inputs: ProfitInputs = { kind, canRead: { invoices: invoicesOk, quotes: quotesOk, purchaseOrders: posOk }, pos: null, quoteLines: null };
      let linked: LinkedOrder[] = [];
      if (invoicesOk === true && quotesOk === true && posOk === true) {
        let quoteId: string | null = kind === "quote" ? id : null;
        let jobIds: string[] | null = kind === "job" ? [id] : null;
        let found = true;
        if (kind === "quote") {
          const jobs = await rows<{ id: string }>(db.from("jobs").select("id").eq("quote_id", id));
          jobIds = jobs ? jobs.map((row) => String(row.id)) : null;
          found = jobs !== null;
        } else {
          const job = await rows<{ quote_id: string | null; status: string | null; finished_at: string | null }>(jobReads
            ? jobReads.row().then(({ data, error }) => ({ data: data ? [data] : null, error }))
            : db.from("jobs").select("quote_id, status, finished_at").eq("id", id));
          found = job !== null && job.length === 1;
          inputs.cancelled = found && isCancelledJob(job![0]);
          quoteId = found && job![0].quote_id ? String(job![0].quote_id) : null;
        }
        // What was bought, what was invoiced and what was quoted don't need each other's answer: asked for together.
        const readOrders = async () => {
          if (!found || !jobIds) return;
          // The orders linked to the quote or to its job(s): each counted once.
          const or = [quoteId ? `quote_id.eq.${quoteId}` : "", jobIds.length ? `job_id.in.(${jobIds.join(",")})` : ""].filter(Boolean).join(",");
          const pos = or ? await rows<LinkedOrder>(jobReads ? shared(jobReads.orders(quoteId)) : db.from("purchase_orders").select("id, po_ref, po_number, status, total_value, linked_net").or(or)) : [];
          inputs.pos = pos;
          linked = pos ?? [];
        };
        const readInvoiced = async () => {
          if (!found || kind !== "job") return;
          const invoices = await rows<{ id: string; status: string | null; subtotal: number | string | null }>(jobReads ? shared(jobReads.invoices()) : db.from("invoices").select("id, status, subtotal").eq("job_id", id));
          inputs.invoices = invoices ? invoices.map((row) => ({ ...row, id: String(row.id) })) : null;
          const invoiceIds = (invoices ?? []).map((row) => String(row.id));
          inputs.credits = !invoices ? null : invoiceIds.length ? await rows(jobReads ? shared(jobReads.credits(invoiceIds)) : db.from("credit_notes").select("invoice_id, status, subtotal").in("invoice_id", invoiceIds)) : [];
        };
        // A quote's own lines come from the dialog; a job's quote is read here.
        const readQuoted = async () => {
          if (found && kind === "job" && quoteId) inputs.quoteLines = await rows<SellLine>(jobReads ? shared(jobReads.quoteLines(quoteId)) : db.from("quote_line_items").select("quantity, unit_price, declined").eq("quote_id", quoteId));
        };
        await Promise.all([readOrders(), readInvoiced(), readQuoted()]);
      }
      if (!active) return;
      setAnswer({ of: `${kind}:${id}`, inputs, linked });
    })();
    return () => { active = false; };
  }, [office, has124, id, kind, jobReads]);

  const profit = useMemo((): ProfitFigure | null => {
    if (!answer || answer.of !== of) return null;
    if (kind === "job") return profitFigure(answer.inputs);
    const { invoices, quotes, purchaseOrders } = answer.inputs.canRead;
    // Without one of these the answer is "unavailable" whatever the lines are. With them, it waits for the lines.
    if (!quoteLines && !linesFailed && invoices === true && quotes === true && purchaseOrders === true) return null;
    return profitFigure({ ...answer.inputs, quoteLines: quoteLines ?? null });
  }, [answer, kind, linesFailed, of, quoteLines]);
  const refs = answer?.of === of ? answer.linked.filter((po) => String(po.status ?? "").toLowerCase() !== "cancelled").map((po) => String(po.po_ref || po.po_number || "")).filter(Boolean) : [];

  if (!office || has124 === false || !id || id.startsWith("demo")) return null;
  const loss = profit?.state !== "unavailable" && (profit?.profitPence ?? 0) < 0;
  return (
    <>
    {/* Not known yet whether the database has 124: the line's own height, so what is under it doesn't move when it shows. */}
    {has124 === null ? <div aria-hidden className="h-[6.875rem] rounded-lg border border-slate-200 bg-slate-50 sm:h-[2.375rem]" /> : <div data-testid="bought-in-profit" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-sm">
      {profit ? (
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span data-testid="bought-in" title={refs.length ? refs.join(", ") : undefined}>{boughtInText(profit)}</span>
          <span data-testid="profit" data-state={profit.state} className={profit.state === "unavailable" ? "font-semibold text-slate-600" : loss ? "font-semibold text-red-700 dark:text-red-300" : "font-semibold text-slate-950"}>{profitText(profit)}</span>
          <span data-testid="profit-basis" className="text-xs text-slate-500">
            {profit.state === "unavailable" ? profit.reason : profit.state === "actual" ? "ex VAT, sell as invoiced less credit notes" : "ex VAT, sell as quoted"}
          </span>
        </span>
      ) : <span className="min-h-[3.75rem] text-slate-500 sm:min-h-0">Working out what was bought in…</span>}
      <ReadyLink data-testid="raise-supplier-po" href={`/purchase-orders?new=${kind}:${encodeURIComponent(id)}`} className="text-sm font-medium underline">Raise supplier PO</ReadyLink>
    </div>}
    {kind === "job" && <JobProfitabilityActuals key={id} jobId={id} />}
    </>
  );
}
