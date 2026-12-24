// One quote follow-up pass for one company (SQL proposal p201): for each sent quote that has had no answer for the schedule's number of
// days, a DRAFT e-mail for the Needs Approval through public.quote_followup_create_draft, which re-checks everything in the database and
// keeps it to one follow-up per quote. NOTHING IS SENT HERE: an office or admin user approves each draft (lib/email/approve-draft.ts,
// which re-checks the quote again). Counts only come out: never an address or a document text.
import type { SupabaseClient } from "@supabase/supabase-js";

import { type FollowupVerdict, isAutomaticKind, quoteFollowupVerdict } from "@/lib/email/quote-followup/rules";
import { SAME_SEND_MS, sentTogether } from "@/lib/email/quote-followup/sent-together";
import { renderQuoteFollowup } from "@/lib/email/schedules/render";
import { StoreError, isMissingTable, loadCompanyName, loadTemplateOverride, readAll } from "@/lib/email/schedules/store";
import { fmtDate } from "@/lib/dates";
import { gbp } from "@/lib/money";

export const QUOTE_FOLLOWUP_NOT_APPLIED = "quote follow-up database update not applied";
export const QUOTE_FOLLOWUP_DEFAULT_DAYS = 7;

export type FollowupResult = { sent: number; drafted: number; skipped: number; failed: number; error: string | null; retryable: boolean; reasons: Record<string, number> };
export type FollowupDraftArgs = { organizationId: string; quoteId: string; to: string; toName: string | null; subject: string; body: string; userId: string | null };
export type FollowupDeps = {
  createDraft?: (admin: SupabaseClient, args: FollowupDraftArgs) => Promise<{ created: true; history_id: string } | { created: false; reason: string }>;
  deadline?: number;
  clock?: () => number;
};

type QuoteRow = { id: string; quote_ref: string; customer: string; total_value: number | string | null; status: string | null; valid_until: string | null; sent_at: string | null };

const looksLikeEmail = (value: string) => /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(value) && value.length <= 254;
const key = (name: string) => name.trim().toLowerCase();

async function rpcCreateDraft(admin: SupabaseClient, args: FollowupDraftArgs) {
  const { data, error } = await admin.rpc("quote_followup_create_draft", {
    p_org: args.organizationId, p_quote: args.quoteId, p_to: args.to, p_to_name: args.toName, p_subject: args.subject, p_body: args.body, p_user: args.userId,
  });
  if (error) throw new StoreError("create quote follow-up draft", error.code);
  const answer = data as { created?: boolean; history_id?: string; reason?: string } | null;
  return answer?.created && answer.history_id ? { created: true as const, history_id: answer.history_id } : { created: false as const, reason: answer?.reason ?? "unknown" };
}


/** Reads EVERY row for a set of ids: ids in chunks of 100 (URL size), each chunk paged until a short page. A read that cannot be completed throws, so a reply is never missed through a silent cap. */
async function readEvery<T>(ids: string[], page: (chunk: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string | null } | null }>, label: string): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    for (let from = 0; ; from += 1000) {
      if (from >= 50_000) throw new StoreError(label + " (too many rows to read completely)", "LIMIT");
      const { data, error } = await page(chunk, from, from + 999);
      if (error) throw new StoreError(label, error.code);
      rows.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
  }
  return rows;
}

/** What the rule needs to know about each quote: not delivered, replied, already followed up, perhaps sent in one e-mail with another quote (together). Exported for Approve and send. */
export async function followupFacts(admin: SupabaseClient, organizationId: string, quotes: Array<{ id: string; sent_at: string | null }>) {
  const ids = quotes.map((q) => q.id);
  const undelivered = new Set<string>();
  const replied = new Set<string>();
  const drafted = new Set<string>();
  if (!ids.length) return { undelivered, replied, drafted, together: new Set<string>() };
  const sentMails = await readEvery<{ related_to_id: string | null; delivery_status: string | null; drafted_at: string | null }>(ids, (chunk, from, to) => admin.from("email_history").select("related_to_id, delivery_status, drafted_at").eq("organization_id", organizationId).eq("related_to_type", "quote").eq("status", "sent_via_system").in("related_to_id", chunk).order("drafted_at", { ascending: false }).order("id").range(from, to), "read quote e-mails");
  const latest = new Set<string>();
  for (const m of sentMails) {
    if (!m.related_to_id || latest.has(m.related_to_id)) continue;
    latest.add(m.related_to_id);
    if (m.delivery_status === "not_delivered") undelivered.add(m.related_to_id);
  }
  // E-mails linked to a quote: by the e-mail's own quote link, or by a manual p186 record link. A suggestion is not a link.
  const linked = new Map<string, string[]>(); // inbound e-mail id -> quote ids
  const byQuoteLink = await readEvery<{ id: string; linked_quote_id: string }>(ids, (chunk, from, to) => admin.from("inbound_emails").select("id, linked_quote_id").eq("organization_id", organizationId).in("linked_quote_id", chunk).order("id").range(from, to), "read linked e-mails");
  for (const m of byQuoteLink) linked.set(m.id, [...(linked.get(m.id) ?? []), m.linked_quote_id]);
  const byRecordLink = await readEvery<{ inbound_email_id: string; record_id: string }>(ids, (chunk, from, to) => admin.from("inbound_email_record_links").select("inbound_email_id, record_id").eq("organization_id", organizationId).eq("record_type", "quote").eq("link_status", "manual").in("record_id", chunk).order("inbound_email_id").range(from, to), "read record links");
  for (const m of byRecordLink) linked.set(m.inbound_email_id, [...(linked.get(m.inbound_email_id) ?? []), m.record_id]);
  const emailIds = [...linked.keys()];
  const emailRows = await readEvery<{ id: string; received_at: string | null; kind: string | null }>(emailIds, (chunk, from, to) => admin.from("inbound_emails").select("id, received_at, kind").eq("organization_id", organizationId).in("id", chunk).order("id").range(from, to), "read linked e-mails");
  const sentAt = new Map(quotes.map((q) => [q.id, q.sent_at ? Date.parse(q.sent_at) : NaN]));
  for (const m of emailRows) {
    for (const quoteId of new Set(linked.get(m.id) ?? [])) {
      if (m.kind === "bounce") { undelivered.add(quoteId); continue; }
      if (isAutomaticKind(m.kind)) continue; // an out-of-office or system message is not an answer
      const at = m.received_at ? Date.parse(m.received_at) : NaN;
      const sent = sentAt.get(quoteId) ?? NaN;
      if (Number.isFinite(at) && Number.isFinite(sent) && at > sent) replied.add(quoteId);
    }
  }
  let sends: Array<{ quote_id: string }>;
  try { sends = await readEvery<{ quote_id: string }>(ids, (chunk, from, to) => admin.from("quote_followup_sends").select("quote_id").eq("organization_id", organizationId).in("quote_id", chunk).order("quote_id").range(from, to), "read follow-ups"); }
  catch (err) { if (err instanceof StoreError && ["42P01", "PGRST205"].includes(String(err.code))) throw new StoreError("quote follow-up table", "PGRST205"); throw err; }
  for (const s of sends) drafted.add(s.quote_id);
  return { undelivered, replied, drafted, together: await quotesSentTogether(admin, organizationId, quotes) };
}

/** The most quotes of one company that are read; more than this can't be checked completely, so nothing is drafted or approved. */
const MAX_QUOTES = 50_000;

/** The quotes that may have shared one e-mail with another quote (sent-together.ts). A read that fails throws, so nothing is drafted or approved on it. */
async function quotesSentTogether(admin: SupabaseClient, organizationId: string, asked: Array<{ id: string; sent_at: string | null }>): Promise<Set<string>> {
  const times = asked.map((q) => Date.parse(q.sent_at ?? "")).filter(Number.isFinite);
  if (!times.length) return new Set();
  const since = new Date(times.reduce((a, b) => Math.min(a, b)) - 3 * SAME_SEND_MS).toISOString(); // far enough back for the own e-mail of every quote sent around then
  const mails = await readAll<{ related_to_id: string | null; subject: string | null; body: string | null; drafted_at: string | null }>((from, to) => admin.from("email_history").select("related_to_id, subject, body, drafted_at").eq("organization_id", organizationId).eq("related_to_type", "quote").eq("status", "sent_via_system").gte("drafted_at", since).order("drafted_at").order("id").range(from, to));
  if (!mails.length) return new Set();
  // Every quote of the company: the others of a shared e-mail may be accepted or replaced by now, so they aren't among the ones asked about.
  const rows = await readAll<{ id: string; quote_ref: string | null; customer: string | null; sent_at: string | null }>((from, to) => admin.from("quotes").select("id, quote_ref, customer, sent_at").eq("organization_id", organizationId).order("id").range(from, to), MAX_QUOTES);
  if (rows.length >= MAX_QUOTES) throw new StoreError("read quotes (too many rows to read completely)", "LIMIT");
  const known = new Map(rows.map((row) => [row.id, row]));
  return sentTogether(
    asked.map((q) => ({ id: q.id, sent_at: q.sent_at, quote_ref: known.get(q.id)?.quote_ref ?? null, customer: known.get(q.id)?.customer ?? null })),
    mails.map((m) => ({ quoteId: m.related_to_id ?? "", customer: known.get(m.related_to_id ?? "")?.customer ?? null, subject: m.subject ?? "", body: m.body ?? "", at: m.drafted_at })),
    rows,
  );
}

/** Drafts today's quote follow-ups for one company. `today`: the company's calendar date (YYYY-MM-DD). `userId`: null for the scheduled pass. */
export async function runQuoteFollowups(
  admin: SupabaseClient,
  input: { organizationId: string; today: string; zone?: string; afterDays?: number | null; recipients?: string[] | null; userId?: string | null },
  deps: FollowupDeps = {},
): Promise<FollowupResult> {
  const result: FollowupResult = { sent: 0, drafted: 0, skipped: 0, failed: 0, error: null, retryable: true, reasons: {} };
  const skip = (reason: string) => { result.skipped += 1; result.reasons[reason] = (result.reasons[reason] ?? 0) + 1; };
  const org = input.organizationId;
  const afterDays = Number.isInteger(input.afterDays) && (input.afterDays as number) >= 1 ? (input.afterDays as number) : QUOTE_FOLLOWUP_DEFAULT_DAYS;
  const createDraft = deps.createDraft ?? rpcCreateDraft;

  const quotes = await readAll<QuoteRow>((from, to) => admin.from("quotes").select("id, quote_ref, customer, total_value, status, valid_until, sent_at").eq("organization_id", org).eq("status", "sent").not("sent_at", "is", null).order("sent_at").order("id").range(from, to));
  if (!quotes.length) return result;
  let facts: Awaited<ReturnType<typeof followupFacts>>;
  try {
    facts = await followupFacts(admin, org, quotes);
  } catch (err) {
    if (err instanceof StoreError && err.code === "PGRST205") return { ...result, error: QUOTE_FOLLOWUP_NOT_APPLIED, retryable: false };
    throw err;
  }
  const [customersList, companyName, override] = await Promise.all([
    readAll<{ name: string; email: string | null; contact_name: string | null }>((from, to) => admin.from("customers").select("name, email, contact_name").eq("organization_id", org).order("id").range(from, to)),
    loadCompanyName(admin, org),
    loadTemplateOverride(admin, org, "quote_followup"),
  ]);
  const customers = new Map<string, { name: string; email: string | null; contact_name: string | null } | null>();
  for (const c of customersList) customers.set(key(c.name), customers.has(key(c.name)) ? null : c);
  const fixed = (input.recipients ?? []).map((r) => r.trim()).filter(looksLikeEmail);

  const clock = deps.clock ?? Date.now;
  let stoppedEarly = false;
  for (const quote of quotes) {
    if (deps.deadline && clock() > deps.deadline) { stoppedEarly = true; break; }
    const verdict: FollowupVerdict = quoteFollowupVerdict(quote, { today: input.today, zone: input.zone, afterDays, undelivered: facts.undelivered.has(quote.id), repliedAfterSent: facts.replied.has(quote.id), alreadyDrafted: facts.drafted.has(quote.id), sentTogether: facts.together.has(quote.id) });
    if (verdict !== "ok") { skip(verdict); continue; }
    const customer = customers.get(key(quote.customer));
    if (customer === null) { skip("ambiguous_customer"); continue; }
    const to = fixed.length ? fixed.join(", ") : customer?.email?.trim() ?? "";
    if (!to || (!fixed.length && !looksLikeEmail(to))) { skip("no_email"); continue; }
    const rendered = renderQuoteFollowup({ reference: quote.quote_ref, total: gbp(Number(quote.total_value) || 0, 2), validUntil: quote.valid_until ? fmtDate(quote.valid_until) : "the date shown on the quote", companyName, customerName: customer?.name ?? quote.customer, contactName: customer?.contact_name }, override);
    try {
      const answer = await createDraft(admin, { organizationId: org, quoteId: quote.id, to, toName: customer?.contact_name ?? null, subject: rendered.subject, body: rendered.text, userId: input.userId ?? null });
      if (answer.created) result.drafted += 1; else skip(answer.reason);
    } catch {
      result.failed += 1;
    }
  }
  if (stoppedEarly) result.error = "stopped at the time limit; the rest is drafted on the next run";
  return result;
}
