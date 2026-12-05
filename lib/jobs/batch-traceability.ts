/**
 * BOUNDARY (Module 2 — Jobs): ISO 9001 batch / cast / material certificate traceability — a READ-ONLY recall lookup.
 * Inputs: a read client, the search text (a heat/cast no. or material cert no., at least 2 characters), the person's role and hidden
 * sections, and whether the database has migration 124 (purchase_orders.job_id).
 * Output: the tree Material → Jobs → (supplier POs, inspections, delivery notes) and the flat list of affected despatches (for CSV).
 * SELECTs only, under the person's own session (RLS applies; never the service role); never writes.
 * Cost-free by design: no price, value, total or cost column is ever selected, so the result can be shown to any quality user.
 * Admin and office only (canUseBatchTraceability): any other role gets `null` with zero queries. Purchase orders are not read when the
 * person's "purchase-orders" section is hidden, delivery notes not when "delivery-notes" is hidden (each is then reported as hidden,
 * never as "none"). Search text is LIKE-escaped and sent through two separate `.ilike()` filters (never an interpolated `.or()`).
 * A failed read THROWS (the dialog shows an error with Retry); a list that reaches fetchAll's cap sets `truncated`.
 * Must not change: read-only; no money columns.
 */
import { fetchAll } from "@/lib/fetch-all";
import type { SheetColumn } from "@/lib/spreadsheet";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ReadClient = { from: (table: string) => any };
type Row = Record<string, unknown>;
type Page = (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: unknown }>;

export const MIN_TRACE_CHARS = 2;
const CHUNK = 100;
const chunks = <T,>(items: T[]) => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, i * CHUNK + CHUNK));

/** Admin and office only. */
export const canUseBatchTraceability = (role?: string | null) => role === "admin" || role === "office";

/**
 * The search text as a LIKE pattern body: `\`, `%` and `_` are escaped so they match themselves. PostgREST reads `*` as `%`, which
 * can't be escaped, so it becomes `_` (one character, so the query is a little wider); the exact match is re-checked on the rows.
 */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/\*/g, "_");
}

/** The trimmed search text, or null when it is too short to search (no query is made). */
export function traceTerm(input: string | null | undefined): string | null {
  const term = String(input ?? "").trim().slice(0, 100);
  return term.length >= MIN_TRACE_CHARS ? term : null;
}

export type TraceJob = { id: string; jobNo: string; customer: string; description: string; heatCastNo: string; materialCertNo: string; finishedAt: string | null };
export type TracePo = { id: string; jobId: string; ref: string; supplier: string; status: string; orderDate: string | null; receivedAt: string | null };
export type TraceInspection = { id: string; jobId: string; result: string; releaseDecision: string; inspectedAt: string; inspector: string; concessionReason: string | null };
export type TraceDelivery = { id: string; jobIds: string[]; dnNumber: string; customer: string; date: string | null; status: string };
export type TraceNode = { job: TraceJob; pos: TracePo[]; inspections: TraceInspection[]; deliveries: TraceDelivery[] };

export type TraceResult = {
  term: string;
  nodes: TraceNode[];
  /** Each affected despatch once, with the jobs it carried. */
  despatches: TraceDelivery[];
  customers: string[];
  /** Hidden for this person: never read, never reported as "none". */
  posHidden: boolean;
  deliveriesHidden: boolean;
  /** The database has no purchase_orders.job_id yet (migration 124): purchase orders can't be traced to jobs. */
  posUnavailable: boolean;
  truncated: boolean;
};

const text = (value: unknown) => String(value ?? "").trim();
const contains = (value: unknown, term: string) => text(value).toLowerCase().includes(term.toLowerCase());

export async function loadBatchTraceability(
  client: ReadClient,
  args: { term: string; role: string | null | undefined; hiddenSections?: readonly string[] | null; has124: boolean },
): Promise<TraceResult | null> {
  if (!canUseBatchTraceability(args.role)) return null;
  const term = traceTerm(args.term);
  if (!term) return null;
  const hidden = new Set(args.hiddenSections ?? []);
  let truncated = false;
  const all = async (page: Page) => {
    const result = await fetchAll<Row>(page);
    if (result.truncated) truncated = true;
    return result.rows;
  };

  // 1. Jobs whose heat/cast no. or material cert no. contains the text: two separate ilike reads, merged by id.
  const pattern = `%${escapeLike(term)}%`;
  const jobColumns = "id, job_no, customer, description, heat_cast_no, material_cert_no, finished_at";
  const [byCast, byCert] = await Promise.all([
    all((from, to) => client.from("jobs").select(jobColumns).ilike("heat_cast_no", pattern).order("id").range(from, to)),
    all((from, to) => client.from("jobs").select(jobColumns).ilike("material_cert_no", pattern).order("id").range(from, to)),
  ]);
  const jobRows = [...new Map([...byCast, ...byCert].map((row) => [String(row.id), row])).values()]
    .filter((row) => contains(row.heat_cast_no, term) || contains(row.material_cert_no, term));
  const jobs: TraceJob[] = jobRows.map((row) => ({
    id: String(row.id), jobNo: text(row.job_no), customer: text(row.customer), description: text(row.description),
    heatCastNo: text(row.heat_cast_no), materialCertNo: text(row.material_cert_no), finishedAt: row.finished_at ? String(row.finished_at) : null,
  })).sort((a, b) => a.jobNo.localeCompare(b.jobNo, "en-GB", { numeric: true }));

  const posHidden = hidden.has("purchase-orders");
  const deliveriesHidden = hidden.has("delivery-notes");
  const posUnavailable = !posHidden && !args.has124;
  const ids = jobs.map((job) => job.id);
  const pos: TracePo[] = [];
  const inspections: TraceInspection[] = [];
  const deliveryRows = new Map<string, Row>();

  for (const chunk of chunks(ids)) {
    const reads: Promise<void>[] = [];
    if (!posHidden && args.has124) {
      reads.push(all((from, to) => client.from("purchase_orders").select("id, job_id, po_ref, po_number, supplier, status, order_date, received_at").in("job_id", chunk).order("id").range(from, to))
        .then((rows) => { for (const row of rows) pos.push({ id: String(row.id), jobId: String(row.job_id), ref: text(row.po_ref || row.po_number) || "PO", supplier: text(row.supplier), status: text(row.status), orderDate: row.order_date ? String(row.order_date) : null, receivedAt: row.received_at ? String(row.received_at) : null }); }));
    }
    reads.push(all((from, to) => client.from("job_inspections").select("id, job_id, result, release_decision, inspected_at, inspector_name, concession_reason").in("job_id", chunk).order("id").range(from, to))
      .then((rows) => { for (const row of rows) inspections.push({ id: String(row.id), jobId: String(row.job_id), result: text(row.result), releaseDecision: text(row.release_decision), inspectedAt: String(row.inspected_at ?? ""), inspector: text(row.inspector_name), concessionReason: row.concession_reason ? text(row.concession_reason) : null }); }));
    if (!deliveriesHidden) {
      const columns = "id, job_id, job_ref, dn_number, customer, delivery_date, ship_date, status";
      const jobNos = jobs.filter((job) => chunk.includes(job.id) && job.jobNo).map((job) => job.jobNo);
      reads.push(all((from, to) => client.from("delivery_notes").select(columns).in("job_id", chunk).order("id").range(from, to))
        .then((rows) => { for (const row of rows) deliveryRows.set(String(row.id), row); }));
      // A legacy note made by hand carries only the job reference as text: matched by it only while it has no job_id of its own
      // (the same rule as lib/delivery-notes-for.ts).
      if (jobNos.length) {
        reads.push(all((from, to) => client.from("delivery_notes").select(columns).in("job_ref", jobNos).is("job_id", null).order("id").range(from, to))
          .then((rows) => { for (const row of rows) deliveryRows.set(String(row.id), row); }));
      }
    }
    await Promise.all(reads);
  }

  const jobIdByNo = new Map(jobs.map((job) => [job.jobNo, job.id]));
  const despatches: TraceDelivery[] = [...deliveryRows.values()].map((row) => {
    const jobId = row.job_id ? String(row.job_id) : jobIdByNo.get(text(row.job_ref)) ?? "";
    return { id: String(row.id), jobIds: jobId ? [jobId] : [], dnNumber: text(row.dn_number) || `DN-${String(row.id).slice(0, 8)}`, customer: text(row.customer), date: row.delivery_date || row.ship_date ? String(row.delivery_date || row.ship_date) : null, status: text(row.status) };
  }).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.dnNumber.localeCompare(b.dnNumber));

  const nodes = jobs.map((job): TraceNode => ({
    job,
    pos: pos.filter((po) => po.jobId === job.id),
    inspections: inspections.filter((ins) => ins.jobId === job.id).sort((a, b) => b.inspectedAt.localeCompare(a.inspectedAt)),
    deliveries: despatches.filter((dn) => dn.jobIds.includes(job.id)),
  }));
  const customers = [...new Set(despatches.map((dn) => dn.customer).filter(Boolean))].sort((a, b) => a.localeCompare(b, "en-GB"));
  return { term, nodes, despatches, customers, posHidden, deliveriesHidden, posUnavailable, truncated };
}

/** One CSV row per (despatch, job) pair: what an ISO 9001 recall drill needs. No prices. */
export type DespatchCsvRow = { dn: TraceDelivery; job: TraceJob | undefined; latestInspection: TraceInspection | undefined };

export function despatchCsvRows(result: TraceResult): DespatchCsvRow[] {
  const byId = new Map(result.nodes.map((node) => [node.job.id, node]));
  return result.despatches.flatMap((dn) => (dn.jobIds.length ? dn.jobIds : [""]).map((jobId) => {
    const node = byId.get(jobId);
    return { dn, job: node?.job, latestInspection: node?.inspections[0] };
  }));
}

export const DESPATCH_CSV_COLUMNS: SheetColumn<DespatchCsvRow>[] = [
  { header: "Delivery note", type: "text", value: (r) => r.dn.dnNumber },
  { header: "Despatch date", type: "date", value: (r) => r.dn.date },
  { header: "Customer", type: "text", value: (r) => r.dn.customer },
  { header: "Delivery note status", type: "text", value: (r) => r.dn.status },
  { header: "Job", type: "text", value: (r) => r.job?.jobNo },
  { header: "Heat / cast no.", type: "text", value: (r) => r.job?.heatCastNo },
  { header: "Material cert no.", type: "text", value: (r) => r.job?.materialCertNo },
  { header: "Latest inspection", type: "text", value: (r) => r.latestInspection?.result },
  { header: "Release decision", type: "text", value: (r) => r.latestInspection?.releaseDecision },
];
