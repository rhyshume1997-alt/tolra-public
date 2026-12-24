/**
 * BOUNDARY (module 6, e-mail): several customers' (or suppliers') e-mails reviewed together and sent one after the other. Pure rules and the queue's
 * state; no React, no database, no network of its own. Used by components/email/bulk-send-queue-dialog.
 * Inputs: the ticked documents of any kind, each with how to build its PDF; the customer (supplier) records; the wording; and, injected, how one
 * e-mail is sent, how documents are recorded as sent and how an address is saved. Outputs: the e-mails to review, why documents were left out, and
 * the state of each e-mail.
 * Must not change: NOTHING IS SENT until start() is called from the person's one "Send N emails" click, and nothing is sent in the background; one
 * e-mail holds one party's documents only (partyKeyOf in lib/email/more-documents, the rule of POST /api/email/send), all with the same address of
 * their own or none (emailGroupOf), and only their own PDFs; an address the server wouldn't trust
 * is never included by default; the same content keeps its idempotency key and changed content gets a new one; an e-mail that may have gone stays
 * "unclear", with its content locked, until the server says it was sent; a document is recorded as sent only after the server confirmed the e-mail.
 */
import { MAX_INVOICES_PER_EMAIL, MAX_INVOICE_PDFS_BYTES, fileNameMatches } from "@/lib/email/attachment-check";
import { canShareEmail, partyKeyOf } from "@/lib/email/more-documents";
import { isVoid } from "@/lib/invoice-void";
import { nameKey } from "@/lib/list-lookup";
import { fromPence, toPence } from "@/lib/money";
import { invoiceStatus } from "@/lib/receivables";

/** The document kinds of the send route that go to a customer or supplier with a PDF. */
export type BulkSendKind = "quote" | "invoice" | "purchase_order" | "delivery_note" | "credit_note" | "sales_order";
export type BulkSendPartyKind = "customer" | "supplier";

/** One ticked document. `record` is the caller's own row, handed back to `compose`. */
export type BulkSendDocument<T = unknown> = {
  /** The saved row's id; undefined for one that was never saved (left out). */
  id: string | undefined;
  /** Its own number, as its PDF's file name carries it. */
  reference: string;
  partyName: string;
  /** For kinds whose row holds the customer's id (delivery notes, sales orders): the record the server looks the address up by. */
  partyId?: string | null;
  /** An address held on the document itself (delivery notes): the server accepts it too, when every document in the e-mail holds the same one. */
  documentEmail?: string | null;
  /** YYYY-MM-DD: the oldest goes first. */
  date?: string;
  amount?: number;
  /** Why it can't be e-mailed (a draft, void), or null. For invoices: invoiceLeftOut. */
  leftOut?: string | null;
  /** When it was sent before, in words ("3 Nov 2026"): said as a warning. */
  sentBefore?: string | null;
  /** Asked just before its e-mail goes: is the row still as it was when its PDF was made? It may throw the reason in words. Omitted: not checked. */
  unchanged?: () => Promise<boolean>;
  pdf: { filename: string; build: () => Promise<Blob> };
  record: T;
};

/** A customer or supplier record. Pass EVERY record of the company, archived ones too: the server counts them all when a name is on two records. */
export type BulkSendParty = { id?: string; name: string; email: string };

export type QueuedDocument<T = unknown> = BulkSendDocument<T> & { id: string; blob: Blob };
export type LeftOutDocument = { reference: string; partyName: string; reason: string };

/** "review": not started. "drafted": the server saved it as a draft for Approvals, so it was not sent. "unclear": it may have gone. */
export type BulkEmailStatus = "review" | "queued" | "sending" | "sent" | "drafted" | "failed" | "unclear" | "skipped" | "cancelled";

export type BulkEmail<T = unknown> = {
  id: string;
  partyKey: string;
  partyName: string;
  /** "1 of 2" when a party's documents need more than one e-mail. */
  part: number;
  parts: number;
  documents: ReadonlyArray<QueuedDocument<T>>;
  bytes: number;
  total: number | null;
  to: string;
  subject: string;
  body: string;
  /** The person's (or the default) choice. It only goes when there is also no problem: willSend. */
  include: boolean;
  /** One of its documents was in an e-mail that may already have gone (this page load). */
  mayHaveGone: boolean;
  status: BulkEmailStatus;
  message: string | null;
  /** Sent, but these documents couldn't be recorded as sent. */
  unrecorded: string[];
  key: string | null;
  /** The content the key was used for. */
  keyFor: string | null;
};

export type BulkSendPlan<T = unknown> = { emails: BulkEmail<T>[]; leftOut: LeftOutDocument[] };

/** How many documents one e-mail of this kind may hold: the kinds the server takes several of (credit notes go one to an e-mail). */
export const maxPerEmail = (kind: BulkSendKind): number => (canShareEmail(kind) ? MAX_INVOICES_PER_EMAIL : 1);
/** The most documents in one review: their PDFs are made in the browser, as for the .zip (lib/pdf-batch MAX_PDF_BATCH). */
export const MAX_QUEUE_DOCUMENTS = 50;
/** Why this many can't be reviewed in one go, or null. `many`: what they are called. Asked before any PDF is made. */
export const queueSizeProblem = (count: number, many = "documents"): string | null => count <= MAX_QUEUE_DOCUMENTS ? null
  : `You can email ${MAX_QUEUE_DOCUMENTS} ${many} in one go and this would be ${count}. Untick ${count - MAX_QUEUE_DOCUMENTS}, then send those in a second go.`;
export const MAX_TO = 5;
export const MAX_SUBJECT = 200;

export const CANCELLED_TEXT = "Cancelled before it was sent.";
export const UNCLEAR_TEXT = "The answer was lost, so this email may have gone. Check Sent Items. \"Check again\" uses the same send, so it can't go twice.";
export const DRAFTED_TEXT = "Not sent. It was saved as a draft for Approvals.";

const mb = (bytes: number) => `${(Math.ceil(bytes / 1024 / 102.4) / 10).toFixed(1)} MB`;

/** Why an invoice is left out, or null. A missing status is a draft, as in the database. */
export function invoiceLeftOut(rawStatus: string | null | undefined): string | null {
  if (invoiceStatus(rawStatus) === "draft") return "It is still a draft. Issue it first.";
  return isVoid(rawStatus) ? "It is void, and a void invoice is never sent." : null;
}

// ----- addresses ---------------------------------------------------------------------------------------------------------------------

/** One plain address: the rule of cleanAddress in lib/email/send-company-email (server only), kept the same by a unit test. */
const EMAIL = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\]+$/;
export const validAddress = (value: string): boolean => value.length <= 254 && EMAIL.test(value);
/** The To box as addresses, lower case: comma, semicolon or space separated, as the send box reads it. */
export const recipientsOf = (value: string): string[] => value.split(/[\s,;]+/).filter(Boolean).map((part) => part.toLowerCase());

export type OnFile = {
  state: "ok" | "missing" | "invalid" | "no_record" | "ambiguous" | "name_differs";
  /** The addresses the server accepts for this party (it also accepts the company's own people and its allowlist, not known here). */
  accepted: string[];
  prefill: string;
  /** The one record behind the name, when there is exactly one. */
  party: BulkSendParty | null;
};

/** What is on file for these documents, by the server's own rules (POST /api/email/send): never a guess between two records. */
export function onFileFor(documents: ReadonlyArray<Pick<BulkSendDocument, "partyName" | "partyId" | "documentEmail">>, parties: readonly BulkSendParty[]): OnFile {
  const first = documents[0];
  const own = first ? ownAddress(first) : "";
  const shared = documents.every((document) => ownAddress(document) === own);
  const accepted = shared && validAddress(own) ? [own] : [];
  const byId = first?.partyId ? parties.filter((party) => party.id === first.partyId) : null;
  const matches = byId ?? parties.filter((party) => nameKey(party.name) === nameKey(first?.partyName));
  const party = matches.length === 1 ? matches[0] : null;
  const address = party?.email.trim().toLowerCase() ?? "";
  // The server finds a record by the name exactly as the document spells it: a record written with other capitals isn't found there.
  const found = Boolean(party) && (byId !== null || documents.some((document) => document.partyName.trim() === party!.name));
  if (found && validAddress(address)) accepted.push(address);
  const state = accepted.length ? "ok"
    : matches.length > 1 ? "ambiguous"
      : !party ? "no_record"
        : !address ? "missing"
          : !validAddress(address) ? "invalid"
            : "name_differs";
  return { state, accepted, prefill: accepted[0] ?? (party ? party.email.trim() : ""), party };
}

const pageName = (kind: BulkSendPartyKind) => (kind === "customer" ? "Customers page" : "Suppliers page");

function onFileWords(state: OnFile["state"], name: string, kind: BulkSendPartyKind): string | null {
  switch (state) {
    case "ok": return null;
    case "missing": return `No email address on file for ${name}.`;
    case "invalid": return `The email address on file for ${name} isn't one valid address. Correct it on the ${pageName(kind)}.`;
    case "no_record": return `${name} has no ${kind} record, so there is no email address on file. Add it on the ${pageName(kind)}.`;
    case "ambiguous": return `More than one ${kind} is called ${name}, so their email address can't be trusted. Give each its own name on the ${pageName(kind)}.`;
    case "name_differs": return `The ${kind} record for ${name} is spelled with different capitals or spaces, so its address would be refused. Make the names the same on the ${pageName(kind)}.`;
  }
}

/** What stops this e-mail from going, whatever is ticked. */
export function emailProblems(email: BulkEmail): string[] {
  const problems: string[] = [];
  if (email.bytes > MAX_INVOICE_PDFS_BYTES) problems.push(`The PDF for ${email.documents[0].reference} is ${mb(email.bytes)} and one email can hold 3 MB, so it can't be sent from here.`);
  const to = recipientsOf(email.to);
  const bad = to.filter((address) => !validAddress(address));
  if (!to.length) problems.push("Enter an email address to send to.");
  if (bad.length) problems.push(`${bad.join(", ")} isn't a valid email address.`);
  if (to.length > MAX_TO) problems.push(`One email can go to ${MAX_TO} addresses at most.`);
  const subject = cleanSubject(email.subject);
  if (!subject) problems.push("Enter a subject.");
  if (subject.length > MAX_SUBJECT) problems.push(`The subject can be up to ${MAX_SUBJECT} characters.`);
  return problems;
}

/** The addresses in the To box the server may refuse: not on file for this party. */
export const notOnFile = (email: BulkEmail, onFile: OnFile) => recipientsOf(email.to).filter((address) => validAddress(address) && !onFile.accepted.includes(address));

/** What the person should know before including it. */
export function emailWarnings(email: BulkEmail, onFile: OnFile, kind: BulkSendPartyKind): string[] {
  const words = onFileWords(onFile.state, email.partyName, kind);
  const outside = onFile.state === "name_differs" ? [] : notOnFile(email, onFile);
  const before = email.documents.filter((document) => document.sentBefore);
  return [
    ...(words ? [words] : []),
    ...(outside.length ? [`${outside.join(", ")} isn't on file for ${email.partyName}. Tolra only sends to the ${kind}'s address on file, your own team or an address your company has allowed, so this email will be refused unless it is one of those.`] : []),
    ...(email.mayHaveGone ? ["An earlier email with one of these documents may already have gone. Check Sent Items before you include this one."] : []),
    ...(before.length ? [`Already sent: ${before.map((document) => `${document.reference} (${document.sentBefore})`).join(", ")}.`] : []),
  ];
}

export const willSend = (email: BulkEmail) => email.include && emailProblems(email).length === 0;

/** The one address that could be saved to the party's record from this e-mail, or null when saving it wouldn't make the server accept it. */
export function addressToSave(email: BulkEmail, onFile: OnFile): string | null {
  if (!onFile.party?.id || !["ok", "missing", "invalid"].includes(onFile.state)) return null;
  const spelledTheSame = email.documents.some((document) => document.partyId || document.partyName.trim() === onFile.party!.name);
  const to = recipientsOf(email.to);
  return spelledTheSame && to.length === 1 && notOnFile(email, onFile).length === 1 ? to[0] : null;
}

// ----- the plan ----------------------------------------------------------------------------------------------------------------------

/** How many PDFs are made at the same time. */
const AT_ONCE = 4;

/** Which documents can go at all (once each, with an id and a name), before any PDF is made. */
export function sortOutDocuments<T>(documents: ReadonlyArray<BulkSendDocument<T>>, kind: BulkSendPartyKind) {
  const ready: Array<BulkSendDocument<T> & { id: string }> = [];
  const leftOut: LeftOutDocument[] = [];
  const seen = new Set<string>();
  for (const document of documents) {
    const { id } = document;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const reason = document.leftOut
      ?? (!id ? "It hasn't been saved yet."
        : !nameKey(document.partyName) ? `It has no ${kind} name.`
          : !fileNameMatches(document.pdf.filename, [document.reference]) ? "Its PDF's file name doesn't carry its own number."
            : null);
    if (reason || !id) leftOut.push({ reference: document.reference, partyName: document.partyName, reason: reason ?? "It hasn't been saved yet." });
    else ready.push({ ...document, id });
  }
  return { ready, leftOut };
}

/** Every PDF, a few at a time. One that can't be made leaves its own document out, with the reason. `live` false: stop, nobody is waiting. */
export async function buildQueuePdfs<T>(documents: ReadonlyArray<BulkSendDocument<T> & { id: string }>, onProgress: (done: number) => void, live: () => boolean, errorText: (err: unknown) => string) {
  const built: QueuedDocument<T>[] = [];
  const leftOut: LeftOutDocument[] = [];
  for (let at = 0; at < documents.length && live(); at += AT_ONCE) {
    onProgress(at);
    const results = await Promise.all(documents.slice(at, at + AT_ONCE).map(async (document) => {
      try { return { document, blob: await document.pdf.build() }; } catch (err) { return { document, reason: errorText(err) }; }
    }));
    for (const result of results) {
      if ("blob" in result && result.blob) built.push({ ...result.document, blob: result.blob });
      else leftOut.push({ reference: result.document.reference, partyName: result.document.partyName, reason: `Its PDF couldn't be made. ${"reason" in result ? result.reason : ""}`.trim() });
    }
  }
  return { built, leftOut };
}

/** One party's documents in as few e-mails as fit, in order. A PDF too big on its own is an e-mail of its own, last, which can't go. */
function split<T>(documents: ReadonlyArray<QueuedDocument<T>>, limit: number) {
  const fitting: QueuedDocument<T>[][] = [];
  let bytes = 0;
  for (const document of documents.filter((entry) => entry.blob.size <= MAX_INVOICE_PDFS_BYTES)) {
    const current = fitting[fitting.length - 1];
    if (current && current.length < limit && bytes + document.blob.size <= MAX_INVOICE_PDFS_BYTES) {
      current.push(document);
      bytes += document.blob.size;
    } else {
      fitting.push([document]);
      bytes = document.blob.size;
    }
  }
  return { fitting, tooBig: documents.filter((entry) => entry.blob.size > MAX_INVOICE_PDFS_BYTES).map((entry) => [entry]) };
}

/** One line, as the send route wants it. */
export const cleanSubject = (value: string) => value.replace(/[\r\n\u2028\u2029\0]+/g, " ").trim();

function numbered(subject: string, part: number, parts: number): string {
  const clean = cleanSubject(subject);
  if (parts < 2) return clean;
  const ending = ` (${part} of ${parts})`;
  return `${clean.slice(0, MAX_SUBJECT - ending.length).trimEnd()}${ending}`;
}

type Addressee = Pick<BulkSendDocument, "partyName" | "partyId" | "documentEmail">;

/** An address held on the document itself, as addresses are compared. "" when it has none. */
const ownAddress = (document: Addressee) => document.documentEmail?.trim().toLowerCase() ?? "";

/** Which documents may share an e-mail: one party's, and all with the same address of their own (or none), so none goes to another one's address. */
export const emailGroupOf = (document: Addressee): string => {
  const party = partyKeyOf(document.partyName, document.partyId);
  const own = ownAddress(document);
  return own ? `${party} ${own}` : party;
};

/** The e-mails to review, A to Z by name, each with its first wording. An e-mail whose address isn't safely on file starts left out. */
export function planBulkEmails<T>(input: {
  kind: BulkSendKind;
  documents: ReadonlyArray<QueuedDocument<T>>;
  parties: readonly BulkSendParty[];
  compose: (records: T[]) => { subject: string; body: string };
  mayHaveGone?: (ids: string[]) => boolean;
}): BulkEmail<T>[] {
  const groups = new Map<string, QueuedDocument<T>[]>();
  for (const document of input.documents) {
    const key = emailGroupOf(document);
    groups.set(key, [...(groups.get(key) ?? []), document]);
  }
  const byText = (a: string, b: string) => a.localeCompare(b, "en-GB", { numeric: true });
  return [...groups].sort(([a, [x]], [b, [y]]) => byText(nameKey(x.partyName), nameKey(y.partyName)) || byText(a, b)).flatMap(([groupKey, group]) => {
    const ordered = [...group].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.reference.localeCompare(b.reference, "en-GB", { numeric: true }));
    const { fitting, tooBig } = split(ordered, maxPerEmail(input.kind));
    return [...fitting, ...tooBig].map((documents, index): BulkEmail<T> => {
      const [part, parts] = index < fitting.length ? [index + 1, fitting.length] : [1, 1];
      const { subject, body } = input.compose(documents.map((document) => document.record));
      const onFile = onFileFor(documents, input.parties);
      const mayHaveGone = input.mayHaveGone?.(documents.map((document) => document.id)) ?? false;
      return {
        id: `${groupKey}#${index + 1}`, partyKey: partyKeyOf(documents[0].partyName, documents[0].partyId), partyName: documents[0].partyName.trim(), part, parts, documents,
        bytes: documents.reduce((sum, document) => sum + document.blob.size, 0),
        total: documents.every((document) => document.amount !== undefined) ? fromPence(documents.reduce((sum, document) => sum + toPence(document.amount!), 0)) : null,
        to: onFile.prefill, subject: numbered(subject, part, parts), body,
        include: onFile.state === "ok" && !mayHaveGone, mayHaveGone,
        status: "review", message: null, unrecorded: [], key: null, keyFor: null,
      };
    });
  });
}

// ----- sending -----------------------------------------------------------------------------------------------------------------------

/** The answer for one e-mail. `stop`: it would be the same for every other e-mail, so the rest aren't tried. */
export type BulkSendAnswer = { status: "sent" | "drafted" | "failed" | "unclear"; message: string; stop?: string };

/** Why the rest shouldn't be tried after this answer of the send route, or null when it was about that one e-mail only. */
export function stopReason(status: number, payload: { error?: string; code?: string }): string | null {
  const { code, error } = payload;
  if (status === 401) return "Your session has ended, so the rest were not sent. Sign in again, then start again with the ones that are left.";
  if (code === "no_provider") return "Your company has no way to send email from Tolra, so the rest were not sent. An admin can connect Microsoft 365 in Settings, under Integrations.";
  if (code === "mfa_required" || code === "password_change_required") return `${error ?? "Sign in again."} The rest were not sent.`;
  if (status === 403 && (error === "Forbidden" || error?.startsWith("Support access"))) return "You can't send email for this company, so the rest were not sent.";
  if (status === 429) return "Too many emails were sent just now, so the rest were not sent. Wait a while, then send the ones that are left.";
  if (status === 503 && error === "Service unavailable") return "Tolra can't be reached just now, so the rest were not sent. Try again in a few minutes.";
  return null;
}

/** A last check that an e-mail holds only its own party's documents, all with the same address of their own, each with its own PDF. The server checks the same again. */
export function mixedUp(email: BulkEmail): boolean {
  return !email.documents.length || email.documents.some((document) => partyKeyOf(document.partyName, document.partyId) !== email.partyKey || emailGroupOf(document) !== emailGroupOf(email.documents[0]) || !fileNameMatches(document.pdf.filename, [document.reference]));
}

export type BulkSendDeps<T> = {
  parties: readonly BulkSendParty[];
  send: (email: BulkEmail<T>, idempotencyKey: string) => Promise<BulkSendAnswer>;
  /** Records these documents as sent and answers with the ids the database confirmed. */
  recordSent: (ids: string[], sentAt: string) => Promise<{ confirmed: string[] }>;
  /** Told which were confirmed as recorded, to show it on the page. */
  onRecorded?: (ids: string[], sentAt: string) => void;
  /** Saves the address on the party's record as the signed-in person and answers with the saved record. Omitted: the person is sent to the page. */
  saveEmail?: (party: BulkSendParty, email: string) => Promise<BulkSendParty>;
  errorText?: (err: unknown) => string;
  now: () => string;
  newKey: () => string;
};

export type BulkSendState<T = unknown> = {
  phase: "review" | "sending" | "done";
  emails: ReadonlyArray<BulkEmail<T>>;
  leftOut: readonly LeftOutDocument[];
  parties: readonly BulkSendParty[];
  cancelling: boolean;
  /** Why the queue stopped early. */
  stopped: string | null;
  /** The e-mail whose address is being saved. */
  savingId: string | null;
};

/** The reviewed queue. One runs at a time per instance; every send starts from a click (start, retryFailed, checkAgain). */
export class BulkSendQueue<T = unknown> {
  private state: BulkSendState<T>;
  private listeners = new Set<() => void>();

  constructor(plan: BulkSendPlan<T>, private readonly deps: BulkSendDeps<T>) {
    this.state = { phase: "review", emails: plan.emails, leftOut: plan.leftOut, parties: deps.parties, cancelling: false, stopped: null, savingId: null };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = () => this.state;

  private set(change: Partial<BulkSendState<T>>) {
    this.state = { ...this.state, ...change };
    for (const listener of [...this.listeners]) listener();
  }
  private patch(id: string, change: Partial<BulkEmail<T>>) {
    this.set({ emails: this.state.emails.map((email) => (email.id === id ? { ...email, ...change } : email)) });
  }
  private find = (id: string) => this.state.emails.find((email) => email.id === id);

  /** Before the start, or after a failure (to correct it for "Retry failed"). One that may have gone is locked. */
  private changeable(id: string) {
    return this.state.savingId !== id && canChange(this.state.phase, this.find(id)?.status);
  }
  edit = (id: string, change: Partial<Pick<BulkEmail, "to" | "subject">>) => { if (this.changeable(id)) this.patch(id, change); };
  setInclude = (id: string, include: boolean) => { if (this.changeable(id)) this.patch(id, { include }); };

  /** "Save to <party> and include": only from the person's click. The other e-mails of the party get the address only where theirs is blank. */
  saveEmail = async (id: string): Promise<void> => {
    const email = this.find(id);
    const { saveEmail } = this.deps;
    if (!email || !saveEmail || this.state.savingId || !this.changeable(id)) return;
    const onFile = onFileFor(email.documents, this.state.parties);
    const address = addressToSave(email, onFile);
    if (!address || !onFile.party) return;
    const old = onFile.party;
    this.set({ savingId: id });
    try {
      const saved = await saveEmail(old, address);
      this.set({
        parties: this.state.parties.map((party) => (party === old ? saved : party)),
        emails: this.state.emails.map((other) => (other.id === id ? { ...other, include: true, message: null }
          : other.partyKey === email.partyKey && !other.to.trim() ? { ...other, to: address } : other)),
        savingId: null,
      });
    } catch (err) {
      this.patch(id, { message: `The address wasn't saved. ${this.deps.errorText?.(err) ?? "Try again."}` });
      this.set({ savingId: null });
    }
  };

  /** The person's "Send N emails" click. A second click does nothing. */
  start = async (): Promise<void> => {
    if (this.state.phase !== "review" || this.state.savingId) return;
    const going = this.state.emails.filter(willSend).map((email) => email.id);
    if (!going.length) return;
    await this.run(going, true);
  };

  /** "Retry failed": the failed ones only, never one that was sent, may have gone, was skipped or was cancelled. */
  retryFailed = async (): Promise<void> => {
    if (this.state.phase !== "done" || this.state.savingId) return;
    const going = this.state.emails.filter((email) => email.status === "failed" && willSend(email)).map((email) => email.id);
    if (going.length) await this.run(going, false);
  };

  /** "Check again" on one that may have gone: the same content with the same key, so the server answers for the first try or sends it once. */
  checkAgain = async (id: string): Promise<void> => {
    if (this.state.phase !== "done" || this.state.savingId || this.find(id)?.status !== "unclear") return;
    await this.run([id], false);
  };

  /** "Cancel remaining": the one being sent finishes; the rest don't go. */
  cancel = () => { if (this.state.phase === "sending" && !this.state.cancelling) this.set({ cancelling: true }); };

  private async run(ids: string[], first: boolean) {
    const before = new Map(this.state.emails.map((email) => [email.id, { status: email.status, message: email.message }]));
    // In one step, before anything is awaited: a double click finds the phase already changed.
    this.set({
      phase: "sending", cancelling: false, stopped: null,
      emails: this.state.emails.map((email) => (ids.includes(email.id) ? { ...email, status: "queued" as const, message: null } : first ? { ...email, status: "skipped" as const } : email)),
    });
    for (const id of ids) {
      const { stopped, cancelling } = this.state;
      if (stopped || cancelling) {
        // A cancelled retry leaves the e-mail as it was: one that may have gone still may have, and a failed one can be retried later.
        this.patch(id, first ? { status: "cancelled", message: CANCELLED_TEXT } : before.get(id)!);
        continue;
      }
      await this.sendOne(id, before.get(id)?.status === "unclear");
    }
    this.set({ phase: "done", cancelling: false });
  }

  private async sendOne(id: string, maybeGone: boolean) {
    const before = this.find(id)!;
    const content = JSON.stringify([recipientsOf(before.to), cleanSubject(before.subject), before.body, before.documents.map((document) => document.id)]);
    const key = before.key && before.keyFor === content ? before.key : this.deps.newKey();
    const email: BulkEmail<T> = { ...before, subject: cleanSubject(before.subject), status: "sending", key, keyFor: content };
    this.patch(id, email);
    let answer: BulkSendAnswer;
    if (mixedUp(email)) answer = { status: "failed", message: "These documents don't belong together, so nothing was sent." };
    else {
      try { answer = await this.deps.send(email, key); } catch { answer = { status: "unclear", message: UNCLEAR_TEXT }; }
    }
    if (answer.stop) this.set({ stopped: answer.stop });
    // After "may have gone", an error only says this try didn't go: the first one still may have.
    if (answer.status === "failed" && maybeGone) answer = { status: "unclear", message: `${UNCLEAR_TEXT} The last check answered: ${answer.message}` };
    if (answer.status !== "sent") { this.patch(id, { status: answer.status, message: answer.message }); return; }
    this.patch(id, { status: "sent", message: answer.message, unrecorded: await this.record(email) });
  }

  /** Records a sent e-mail's documents; answers with the numbers of those the database didn't confirm. */
  private async record(email: BulkEmail<T>): Promise<string[]> {
    const sentAt = this.deps.now();
    let confirmed: string[] = [];
    try { ({ confirmed } = await this.deps.recordSent(email.documents.map((document) => document.id), sentAt)); } catch { /* none confirmed: named below */ }
    const done = email.documents.filter((document) => confirmed.includes(document.id));
    if (done.length) {
      try { this.deps.onRecorded?.(done.map((document) => document.id), sentAt); } catch { /* the page's own display; the record is saved */ }
    }
    return email.documents.filter((document) => !done.includes(document)).map((document) => document.reference);
  }
}

/** Whether an e-mail's recipient, subject and tick can be changed now. */
export const canChange = (phase: BulkSendState["phase"], status: BulkEmailStatus | undefined): boolean => phase === "review" ? status === "review" : phase === "done" && status === "failed";

/** "3 sent, 1 failed, 1 may have gone." for the end (and the progress) of a queue. */
export function queueSummary(emails: readonly BulkEmail[]): string {
  const words: Array<[BulkEmailStatus, string]> = [["sent", "sent"], ["drafted", "saved as a draft for Approvals"], ["failed", "failed"], ["unclear", "unclear"], ["skipped", "skipped"], ["cancelled", "cancelled"], ["queued", "waiting"]];
  const parts = words.map(([status, word]) => [emails.filter((email) => email.status === status).length, word] as const).filter(([count]) => count > 0);
  return parts.map(([count, word]) => `${count} ${word}`).join(", ");
}
