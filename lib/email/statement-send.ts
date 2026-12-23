/**
 * BOUNDARY (module 4, Invoices): the browser's side of a customer statement: reading its figures, its first wording, and the Send click.
 * Inputs: a customer id; the figures the server read; what the person left in the send box. Outputs: the statement to print, the wording, and what
 * happened to the e-mail (the send box's own outcomes, components/email/send-email-button).
 * Must not change: sendStatement is called only by the send box's Send button; the PDF is built from the very figures shown there and always goes;
 * an answer that can't be trusted is "may have been sent", never "failed"; an unsettled send keeps its key, so a retry can't send it twice.
 */
import { type SendOutcome, sendOutcomeFrom, splitAddresses, UNCERTAIN_TEXT } from "@/components/email/send-email-button";
import { fmtDate } from "@/lib/dates";
import type { StatementFigures } from "@/lib/invoices/customer-statement-figures";
import { MAX_PDF_BYTES } from "@/lib/email/attachment-check";
import { fromPence, gbp } from "@/lib/money";

const URL_PATH = "/api/email/statement/pdf";

/** The figures, the PDF's file name and their version, as GET /api/email/statement/pdf answers. */
export type Statement = { figures: StatementFigures; filename: string; version: string };
/** `changed`: the account moved on since the box was opened, so its wording and PDF are out of date whichever way they would go. */
export type StatementOutcome = SendOutcome & { changed?: boolean };

export async function loadStatement(customerId: string, fetcher: typeof fetch = fetch): Promise<Statement> {
  const response = await fetcher(`${URL_PATH}?customer_id=${encodeURIComponent(customerId)}`, { cache: "no-store" });
  const body = (await response.json().catch(() => ({}))) as Partial<Statement> & { error?: string };
  if (!response.ok || !body.figures || !body.filename || !body.version) throw new Error(body.error && body.error !== "Forbidden" ? body.error : "Couldn't make the statement. Try again.");
  if (body.figures.customerId !== customerId) throw new Error("Couldn't make the statement. Try again.");
  return { figures: body.figures, filename: body.filename, version: body.version };
}

const money = (pence: number) => gbp(fromPence(pence), 2);

/** The first wording, which the person can change before Send. */
export function statementEmailText(figures: StatementFigures, company: { name: string; hasBankDetails: boolean }): { subject: string; body: string } {
  const figuresText = [
    `Total due: ${money(figures.totalDuePence)}`,
    ...(figures.overduePence ? [`Overdue: ${money(figures.overduePence)}`] : []),
    ...(figures.creditPence ? [`Credit on your account, not taken off the total: ${money(figures.creditPence)}`] : []),
  ].join("\n");
  return {
    subject: `Statement of account ${fmtDate(figures.asAt)} from ${company.name}`.replace(/\s+/g, " ").slice(0, 200).trim(),
    body: [
      `Hi ${figures.customer.trim()}`,
      `Please find attached your statement of account as at ${fmtDate(figures.asAt)}`,
      figuresText,
      ...(company.hasBankDetails && figures.totalDuePence ? ["Payment details are on the statement, please use the invoice number as your payment reference"] : []),
      "If anything needs checking, reply to this email",
      `Thanks,\n${company.name}`,
    ].join("\n\n"),
  };
}

/** What the person should know before they send it. */
export function statementWarnings(figures: StatementFigures): string[] {
  return [
    ...(figures.email ? [] : ["This customer has no e-mail address on file. Add it to the customer first."]),
    ...(figures.invoices.length ? [] : ["This customer has nothing to pay, so the statement has no invoices on it."]),
    ...(figures.unconfirmed ? [`${figures.unconfirmed} imported invoice${figures.unconfirmed === 1 ? " is" : "s are"} left out because the payments on ${figures.unconfirmed === 1 ? "it aren't" : "them aren't"} confirmed yet.`] : []),
  ];
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Per customer, for as long as the page is open: a send that isn't settled keeps its key, and "may have been sent" is remembered. */
const unsettled = new Map<string, { key: string; uncertain: boolean }>();
export const unsettledStatement = (customerId: string) => unsettled.get(customerId) ?? null;
export function rememberStatement(customerId: string, key: string, outcome: SendOutcome) {
  if (outcome.kind === "sent" || outcome.kind === "drafted") unsettled.delete(customerId);
  else unsettled.set(customerId, { key, uncertain: outcome.kind === "uncertain" || Boolean(unsettled.get(customerId)?.uncertain) });
}

/** The Send click. Never throws: every problem is an outcome for the person. */
export async function sendStatement(
  statement: Statement, buildPdf: () => Promise<Blob>, fields: { to: string; subject: string; body: string }, idempotencyKey: string, fetcher: typeof fetch = fetch,
): Promise<StatementOutcome> {
  const to = splitAddresses(fields.to);
  if (!to.length) return { kind: "error", message: "Enter an e-mail address to send to." };
  let posted = false;
  try {
    const blob = await buildPdf();
    if (blob.size > MAX_PDF_BYTES) throw new Error("The PDF is larger than 5 MB, too large to attach.");
    const attachment = { filename: statement.filename, content_base64: await toBase64(blob) };
    posted = true;
    const response = await fetcher(URL_PATH, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customer_id: statement.figures.customerId, to, subject: fields.subject.trim(), text: fields.body, attachment, version: statement.version, idempotency_key: idempotencyKey }),
    });
    const payload = (await response.json().catch(() => ({}))) as { status?: string; error?: string };
    return { ...sendOutcomeFrom(response.status, payload), ...(payload.status === "changed" ? { changed: true } : {}) };
  } catch (err) {
    if (posted) return { kind: "uncertain", message: UNCERTAIN_TEXT };
    return { kind: "error", message: err instanceof Error && err.message ? err.message : "Couldn't send the e-mail. Try again." };
  }
}
