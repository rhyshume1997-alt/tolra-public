/**
 * BOUNDARY (module 4, Invoices): what can be done with the ticked invoices together: sent to their customer in one e-mail, or marked as sent because
 * they went another way. Pure rules.
 * Inputs: the ticked invoices as the list holds them. Outputs: the invoices that can go together, or why they can't; the e-mail's first wording, with
 * every amount and the total, which the person can change before Send; the invoices that can be marked as sent.
 * Must not change: one e-mail is for one customer only; a draft or void invoice is never sent or marked; money is added in whole pence, and what is
 * left to pay is never stated when it isn't known; nothing here sends or records anything.
 */
import { fmtDate } from "@/lib/dates";
import { MAX_INVOICES_PER_EMAIL } from "@/lib/email/attachment-check";
import { isVoid } from "@/lib/invoice-void";
import { nameKey } from "@/lib/list-lookup";
import { fromPence, gbp, toPence } from "@/lib/money";
import { invoiceStatus } from "@/lib/receivables";

/** "INV-1", "INV-1 and INV-2", "INV-1, INV-2 and INV-3". */
export function listWords(words: readonly string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

const several = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

type Pickable = { reference: string; customer: string; rawStatus: string; date?: string; sentAt?: string };
export type InvoicePick<T> = { ok: true; invoices: T[]; leftOut: string | null } | { ok: false; reason: string };

const NONE_TICKED = "Tick at least one invoice first";

/** The ticked invoices that have been issued and aren't void, and how many drafts and void ones were ticked with them. */
function issuedOf<T extends Pickable>(ticked: readonly T[]) {
  const drafts = ticked.filter((invoice) => invoiceStatus(invoice.rawStatus) === "draft").length;
  const voids = ticked.filter((invoice) => isVoid(invoice.rawStatus)).length;
  return { drafts, voids, issued: ticked.filter((invoice) => invoiceStatus(invoice.rawStatus) !== "draft" && !isVoid(invoice.rawStatus)) };
}

const leftOutWords = (parts: string[]) => (parts.some(Boolean) ? `Left out: ${listWords(parts.filter(Boolean))}.` : null);
const draftWords = (count: number) => (count ? `${several(count, "draft")} (issue ${count === 1 ? "it" : "them"} first)` : "");
const voidWords = (count: number) => (count ? `${count} void` : "");

/** The ticked invoices that can go in one e-mail, oldest first. Drafts and void ones are left out (and said so); two customers are refused. */
export function pickForEmail<T extends Pickable>(ticked: readonly T[]): InvoicePick<T> {
  if (!ticked.length) return { ok: false, reason: NONE_TICKED };
  const { drafts, voids, issued } = issuedOf(ticked);
  if (!issued.length) return { ok: false, reason: "None of the ticked invoices can be emailed. A draft has to be issued first, and a void invoice is never sent." };
  const customers = new Set(issued.map((invoice) => nameKey(invoice.customer)));
  if (customers.size > 1) return { ok: false, reason: `Those invoices are for ${customers.size} different customers, and one email goes to one customer. Pick a customer in the Customer box, then tick their invoices.` };
  const over = issued.length - MAX_INVOICES_PER_EMAIL;
  if (over > 0) return { ok: false, reason: `One email can hold ${MAX_INVOICES_PER_EMAIL} invoices and you ticked ${issued.length}. Untick ${over}, then send ${over === 1 ? "it" : "them"} in a second email.` };
  return {
    ok: true,
    invoices: [...issued].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.reference.localeCompare(b.reference, "en-GB", { numeric: true })),
    leftOut: leftOutWords([draftWords(drafts), voidWords(voids)]),
  };
}

/** The ticked invoices that can be marked as sent, for any number of customers. One already marked keeps its date. */
export function pickToMark<T extends Pickable>(ticked: readonly T[]): InvoicePick<T> {
  if (!ticked.length) return { ok: false, reason: NONE_TICKED };
  const { drafts, voids, issued } = issuedOf(ticked);
  const invoices = issued.filter((invoice) => !invoice.sentAt);
  const already = issued.length - invoices.length;
  if (!invoices.length) return { ok: false, reason: already ? "Those invoices are already marked as sent." : "None of the ticked invoices can be marked as sent. A draft has to be issued first, and a void invoice is never sent." };
  return { ok: true, invoices, leftOut: leftOutWords([already ? `${already} already marked as sent` : "", draftWords(drafts), voidWords(voids)]) };
}

type Priced = Pickable & { amount: number; balance: number; dueDate?: string; status: "overdue" | "outstanding" | "paid" | "closed" | "unverified" };

/** Every invoice added up, and what is left to pay on them: null when an imported invoice's payments aren't confirmed, so it isn't known. */
export function invoicesTotal(invoices: readonly Priced[]): { total: number; left: number | null } {
  const pence = (amounts: number[]) => fromPence(amounts.reduce((sum, amount) => sum + toPence(amount), 0));
  return {
    total: pence(invoices.map((invoice) => invoice.amount)),
    left: invoices.some((invoice) => invoice.status === "unverified") ? null : pence(invoices.map((invoice) => invoice.balance)),
  };
}

const money = (value: number) => gbp(value, 2);

/** An amount, with what is left to pay on it when that is known and is less. */
function amountWords(amount: number, left: number | null, nothingLeft: string): string {
  if (left === null || toPence(left) === toPence(amount)) return money(amount);
  return toPence(left) === 0 ? `${money(amount)}, ${nothingLeft}` : `${money(amount)}, ${money(left)} left to pay`;
}

/** One invoice's line: its number, its date, its amount and when it is due while there is something to pay. */
function invoiceLine(invoice: Priced): string {
  const name = invoice.date ? `${invoice.reference}, dated ${fmtDate(invoice.date)}` : invoice.reference;
  // Closed without being paid (credited, written off): only the amount is said.
  if (invoice.status === "closed") return `${name}: ${money(invoice.amount)}`;
  const line = `${name}: ${amountWords(invoice.amount, invoice.status === "unverified" ? null : invoice.balance, "paid")}`;
  return invoice.status !== "paid" && invoice.dueDate ? `${line}, due on ${fmtDate(invoice.dueDate)}` : line;
}

/** The first wording of the e-mail, in the style of the "Invoice" template: each invoice with its date and price, then the total. */
export function invoicesEmailText(invoices: readonly Priced[], companyName: string): { subject: string; body: string } {
  const named = `Invoices ${listWords(invoices.map((invoice) => invoice.reference))} from ${companyName}`;
  const { total, left } = invoicesTotal(invoices);
  return {
    subject: named.length <= 120 ? named : `${invoices.length} invoices from ${companyName}`.slice(0, 200),
    body: [
      `Hi ${invoices[0]?.customer.trim() ?? ""}`,
      `Please find attached ${invoices.length} invoices`,
      invoices.map(invoiceLine).join("\n"),
      `Total: ${amountWords(total, left, "all paid")}`,
      "Payment details are on each invoice, please use the invoice number as your payment reference",
      "If anything needs checking, reply to this email",
      `Thanks,\n${companyName}`,
    ].join("\n\n"),
  };
}
