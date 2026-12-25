"use client";

/**
 * Email history on a job or an invoice (read only): the e-mails that belong to the record's quote: the customer's RFQ, the quote's linked
 * e-mails (customer PO, drawing revisions, replies), and the e-mails Tolra sent for the quote. Found through the job's or the invoice's quote.
 * Nothing is created, linked or sent here; link e-mails from the Inbox or the quote. Hidden when the inbox switch is off or there is no quote.
 */
import { useEffect, useState } from "react";

import { useJobOpening } from "@/components/jobs/job-opening-context";
import { EmailAttachments } from "@/components/rfq/email-attachments";
import { Badge } from "@/components/ui/badge";
import { fmtDate } from "@/lib/dates";
import type { JobOpening } from "@/lib/jobs/job-opening";
import { supabase } from "@/lib/supabase";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";

type Item = { id: string; at: string; subject: string; who: string; label: string; received: boolean; basis: string | null };
const KIND_LABEL: Record<string, string> = { customer_po: "Customer PO", acceptance: "Acceptance", reply: "Reply", drawing_revision: "Drawing", rfq: "RFQ", unsure: "E-mail" };

async function quoteFor(source: { jobId?: string; invoiceId?: string }, opening: JobOpening | null): Promise<{ id: string; rfqId: string | null; ref: string } | null> {
  if (!supabase) return null;
  let quoteId: string | null = null;
  let quoteRef: string | null = null;
  if (source.jobId) {
    const { data } = await (opening ? opening.row() : supabase.from("jobs").select("quote_id, quote_ref").eq("id", source.jobId).maybeSingle());
    quoteId = (data as { quote_id?: string | null } | null)?.quote_id ?? null;
    quoteRef = (data as { quote_ref?: string | null } | null)?.quote_ref ?? null;
  } else if (source.invoiceId) {
    const { data } = await supabase.from("invoices").select("job_id, quote_ref").eq("id", source.invoiceId).maybeSingle();
    quoteRef = (data as { quote_ref?: string | null } | null)?.quote_ref ?? null;
    const jobId = (data as { job_id?: string | null } | null)?.job_id;
    if (!quoteRef && jobId) {
      const { data: job } = await supabase.from("jobs").select("quote_id, quote_ref").eq("id", jobId).maybeSingle();
      quoteId = (job as { quote_id?: string | null } | null)?.quote_id ?? null;
      quoteRef = (job as { quote_ref?: string | null } | null)?.quote_ref ?? null;
    }
  }
  const q = supabase.from("quotes").select("id, rfq_id, quote_ref");
  const { data } = await (quoteId ? q.eq("id", quoteId) : quoteRef ? q.eq("quote_ref", quoteRef) : null) ?? { data: null };
  const row = (data as Array<{ id: string; rfq_id: string | null; quote_ref: string }> | null)?.[0];
  return row ? { id: row.id, rfqId: row.rfq_id, ref: row.quote_ref } : null;
}

export function RecordCorrespondence({ jobId, invoiceId }: { jobId?: string; invoiceId?: string }) {
  const on = useCompanyUiSwitch("inbox-flow:on");
  const opening = useJobOpening(jobId);
  const [state, setState] = useState<{ ref: string; items: Item[] } | "none" | null>(null);
  useEffect(() => {
    if (!supabase || !on) return;
    let live = true;
    void (async () => {
      const quote = await quoteFor({ jobId, invoiceId }, opening);
      if (!quote) { if (live) setState("none"); return; }
      const cols = "id, kind, subject, from_name, from_address, received_at";
      const [byQuote, byRfq, sent] = await Promise.all([
        supabase!.from("inbound_emails").select(cols).eq("linked_quote_id", quote.id).limit(50),
        quote.rfqId ? supabase!.from("inbound_emails").select(cols).eq("rfq_id", quote.rfqId).limit(50) : Promise.resolve({ data: [], error: null }),
        supabase!.from("email_history").select("id, subject, recipient_email, drafted_at, status").eq("related_to_type", "quote").eq("related_to_id", quote.id).eq("status", "sent_via_system").limit(50),
      ]);
      // E-mails not (yet) linked by a person, shown as such: Tolra suggested them for this quote, they name its reference, or they carry the
      // RFQ's subject ("RE: ..."). They are labelled "not confirmed" and are never treated as linked.
      const refText = quote.ref.replace(/[^A-Za-z0-9-]/g, "");
      const rfqSubjects = [...new Set(((byRfq.data ?? []) as Array<Record<string, string | null>>).map((r) => (r.subject ?? "").replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, "").trim()).filter((t) => t.length > 8 && !/[%,()*\\]/.test(t)))].slice(0, 3);
      const [suggested, named, sameSubject] = await Promise.all([
        supabase!.from("inbound_emails").select(cols).eq("link_status", "suggested").contains("link_suggestions", JSON.stringify([{ id: quote.id }])).limit(50),
        refText ? supabase!.from("inbound_emails").select(cols).ilike("subject", `%${refText}%`).limit(50) : Promise.resolve({ data: [], error: null }),
        rfqSubjects.length ? supabase!.from("inbound_emails").select(cols).or(rfqSubjects.map((t) => `subject.ilike.%${t}%`).join(",")).limit(50) : Promise.resolve({ data: [], error: null }),
      ]);
      const seen = new Set<string>();
      const items: Item[] = [];
      const rfqIds = new Set(((byRfq.data ?? []) as Array<{ id: string }>).map((r) => r.id));
      const linkedIds = new Set(((byQuote.data ?? []) as Array<{ id: string }>).map((r) => r.id));
      const add = (rows: unknown, basis: (id: string) => string | null) => {
        for (const r of (rows ?? []) as Array<Record<string, string | null>>) {
          if (!r.id || seen.has(r.id)) continue;
          seen.add(r.id);
          items.push({ id: r.id, at: r.received_at ?? "", subject: r.subject ?? "", who: r.from_name || r.from_address || "", label: rfqIds.has(r.id) && !linkedIds.has(r.id) ? "RFQ" : KIND_LABEL[r.kind ?? ""] ?? "E-mail", received: true, basis: basis(r.id) });
        }
      };
      add(byRfq.data, () => null);
      add(byQuote.data, () => null);
      add(suggested.error ? [] : suggested.data, () => "Suggested by Tolra, not confirmed: link it from the quote");
      add(named.error ? [] : named.data, () => `Names ${quote.ref}, not linked`);
      add(sameSubject.error ? [] : sameSubject.data, () => "Same subject as the RFQ, not linked");
      for (const r of (sent.error ? [] : sent.data ?? []) as Array<Record<string, string | null>>) {
        items.push({ id: `sent-${r.id}`, at: r.drafted_at ?? "", subject: r.subject ?? "", who: r.recipient_email ?? "", label: "Sent quote e-mail", received: false, basis: null });
      }
      items.sort((a, b) => b.at.localeCompare(a.at));
      if (live) setState({ ref: quote.ref, items });
    })();
    return () => { live = false; };
  }, [jobId, invoiceId, on, opening]);
  if (!on || state === null) return null;
  return (
    <div data-testid="record-correspondence" className="space-y-2 rounded-lg border p-4 text-sm">
      <p className="font-semibold text-slate-950">Email History <span className="font-normal text-slate-600">(read only{state !== "none" ? `, from quote ${state.ref}` : ""})</span></p>
      {state === "none" ? <p className="text-slate-600">This record has no quote, so no e-mails are tied to it.</p> : !state.items.length ? <p className="text-slate-600">No e-mails are linked to quote {state.ref} yet. Link them from the Inbox or the quote.</p> : (
        <ul className="space-y-2">
          {state.items.map((e) => (
            <li key={e.id} className="space-y-1">
              <p><Badge variant="outline">{e.label}</Badge> <span className="text-slate-600">{e.at ? fmtDate(e.at) : ""} · {e.received ? "from" : "to"} {e.who}</span></p>
              <p>{e.subject || "(no subject)"}{e.basis ? <span className="block text-xs text-amber-800">{e.basis}</span> : null}</p>
              {e.received ? <EmailAttachments emailId={e.id} /> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
