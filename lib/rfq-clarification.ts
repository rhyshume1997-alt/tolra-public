/**
 * RFQ Control's "I sent it" for a clarification e-mail (migration 110): one call to public.log_rfq_clarification, which logs the
 * e-mail as sent manually and moves an outstanding RFQ (New or Ready, no quote yet) to Awaiting clarification in one transaction.
 * Before 110 these were two requests, and a failed second one left the e-mail logged with the RFQ unmoved. The database re-checks
 * the company, role and sections and takes the address from the RFQ itself; its refusals carry rfq_* hints (lib/friendly-error.ts).
 * Also Clarify's in-app Send for an RFQ made from an e-mail (sendRfqClarificationInApp, below): a reply on that e-mail's thread.
 */
type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type RfqClarificationResult = { status: string; moved: boolean };

/** Throws the database error (for friendlyError) when nothing was logged; otherwise the RFQ's status now and whether it moved. */
export async function logRfqClarification(db: RpcClient, rfqId: string, subject: string, body: string): Promise<RfqClarificationResult> {
  const { data, error } = await db.rpc("log_rfq_clarification", { p_rfq_id: rfqId, p_subject: subject, p_body: body });
  if (error) throw error;
  const out = (data ?? {}) as { rfq?: { status?: unknown } | null; moved?: unknown };
  return { status: typeof out.rfq?.status === "string" ? out.rfq.status : "", moved: out.moved === true };
}

export const rfqClarificationToast = (moved: boolean) =>
  moved ? "Logged as sent manually. The RFQ is now awaiting clarification." : "Logged as sent manually";

type ReplyFetch = (url: string, init: RequestInit) => Promise<Response>;
type RfqStatusWriter = {
  from: (table: "rfqs") => {
    update: (values: { status: string }) => { eq: (column: string, value: string) => { in: (column: string, values: string[]) => { select: (columns: string) => PromiseLike<{ data: unknown[] | null; error: unknown }> } } };
  };
};

/** The send may or may not have gone (the server's "unknown"): nothing is retried until someone has checked Sent Items. */
export class ClarifyOutcomeUnknown extends Error {
  constructor(message?: string) {
    super(message || "Outcome unknown — check Sent Items before retrying");
    this.name = "ClarifyOutcomeUnknown";
  }
}

export type InAppClarification = { moved: boolean; statusFailed: boolean };

/**
 * Clarify > Send from Tolra (plan "email to invoice" PR 5): the person clicked Send, so the message goes as a reply on the RFQ's own
 * e-mail thread through /api/mail/reply (reserved and logged in email history by the server, 031), then an outstanding RFQ (New or Ready,
 * no quote yet: `outstanding`) moves to Awaiting clarification. Throws the server's message when nothing was sent (the dialog keeps the
 * text and the mail-app fallback). A status move that fails after the send is only reported (`statusFailed`): the e-mail has gone.
 */
export async function sendRfqClarificationInApp(
  deps: { fetch: ReplyFetch; db: RfqStatusWriter | null },
  input: { inboundEmailId: string; rfqId: string; body: string; outstanding: boolean; to?: string[]; subject?: string },
): Promise<InAppClarification> {
  const subject = input.subject?.trim();
  const res = await deps.fetch("/api/mail/reply", {
    method: "POST",
    headers: { "content-type": "application/json" },
    // `to`: exactly the addresses the dialog showed (the server sends to only these, after its own checks); `subject`: the Subject box.
    body: JSON.stringify({ inboundEmailId: input.inboundEmailId, comment: input.body, ...(input.to ? { to: input.to } : {}), ...(subject ? { subject } : {}) }),
  });
  const result = (await res.json().catch(() => ({}))) as { status?: string; error?: string };
  // "unknown": it may have been sent. Throws the typed error so the dialog stops offering the mail app (a second copy) until Sent Items is checked.
  if (result.status === "unknown") throw new ClarifyOutcomeUnknown(result.error);
  if (!res.ok || result.status !== "accepted") throw new Error(result.error || "Couldn't send the email.");
  if (!input.outstanding || !deps.db) return { moved: false, statusFailed: false };
  try {
    const { data, error } = await deps.db.from("rfqs").update({ status: "clarification" }).eq("id", input.rfqId).in("status", ["new", "ready"]).select("id");
    if (error) throw error;
    return { moved: (data ?? []).length > 0, statusFailed: false };
  } catch (err) {
    console.error(err);
    return { moved: false, statusFailed: true };
  }
}

/** Who a reply on the e-mail would go to, and its default subject (GET /api/mail/reply). Throws the server's words. */
export async function loadReplyRecipients(fetchFn: ReplyFetch, inboundEmailId: string): Promise<{ to: string[]; subject: string }> {
  const res = await fetchFn(`/api/mail/reply?inboundEmailId=${encodeURIComponent(inboundEmailId)}`, { method: "GET" });
  const out = (await res.json().catch(() => ({}))) as { to?: unknown; subject?: unknown; error?: string };
  if (!res.ok || !Array.isArray(out.to)) throw new Error(out.error || "Couldn't read who this reply goes to.");
  return { to: out.to.filter((a): a is string => typeof a === "string"), subject: typeof out.subject === "string" ? out.subject : "" };
}

/** The To box: addresses split by commas, semicolons or spaces, lower-cased, no repeats; null when empty or any one isn't an address. */
export function parseRecipients(text: string): string[] | null {
  const list = text.split(/[\s,;]+/).map((a) => a.trim().toLowerCase()).filter(Boolean);
  if (!list.length || list.length > 10 || list.some((a) => !/^[^\s@<>()"]+@[^\s@<>()"]+\.[^\s@<>()"]+$/.test(a))) return null;
  return [...new Set(list)];
}

export const inAppClarificationToast = ({ moved, statusFailed }: InAppClarification) =>
  statusFailed
    ? "Sent. The RFQ's status couldn't be changed: set it to Awaiting clarification by hand."
    : moved ? "Sent. The RFQ is now awaiting clarification." : "Sent";
