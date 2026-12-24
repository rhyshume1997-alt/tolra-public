import { NextResponse } from "next/server";
import { z } from "zod";

import { type CompanyEmailResult, EMAIL_SEND_ROLES, IDEMPOTENCY_KEY, cleanAddress, onRecipientAllowlist, sendCompanyEmail, stripHeader } from "@/lib/email/send-company-email";
import { AUDIT_TABLES } from "@/lib/audit-contract";
import { COMPLAINTS_OFF_NOTICE, complaintsEnabled } from "@/lib/complaints/complaints";
import { recordSendAudit } from "@/lib/email/chase/send-audit";
import { resendAllowedFor } from "@/lib/email/provider-status";
import { MAX_INVOICES_PER_EMAIL, MAX_PDF_BYTES, certContentType, fileNameMatches, invoicePdfsTooBig } from "@/lib/email/attachment-check";
import { CORRECT_THE_CUSTOMER, canShareEmail, exactNamesakes, manyWords, moreEntries, namedElsewhere, ownAddressOnly, readMoreDocuments } from "@/lib/email/more-documents";
import { type CocReadClient, type StorageDownloadClient, cocIssueBlock, downloadCertBlobs, loadDeliveryCocContext } from "@/lib/delivery-cert-pack";
import { isVoid } from "@/lib/invoice-void";
import { quoteRejectedSendBlock } from "@/lib/quote-status";
import { isClosedOrder } from "@/lib/sales-order-convert";
import { forbiddenOrigin, isErrorResponse, jsonError, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";

/**
 * POST /api/email/send: one-click send of a document e-mail (quote, invoice, purchase order, delivery note, credit note, sales order
 * acknowledgement) or a complaint reply through the company mailer
 * (lib/email/send-company-email.ts: Microsoft 365, else Resend, else a draft for Approvals).
 *
 * Office and admin of the company only (requireProfile: an admin also needs the second step when required); a support session is
 * refused. The document is read through the caller's own session (row level security) and must be this company's. Recipients may
 * only be the document's customer (supplier for a purchase order) address on file, the company's own people, or EMAIL_RECIPIENT_DOMAINS.
 * The send is reserved in 106's ledger through the caller's own session (one e-mail per idempotency key, whatever the provider).
 * A sales order or delivery note made out to another customer than the record it is linked to is refused (409): the link decides the address, so it
 * would go to the wrong one. Its name may differ from the record's as the import allows, unless another record has exactly the document's name. A
 * delivery note that holds its own address may still go to that address, and to no other,
 * unless that address is the linked record's too (copied from it when the note was made).
 *
 * THE PDF IS BUILT IN THE BROWSER AND UPLOADED, not built here: the documents' PDFs are made by @react-pdf in the page code from data
 * the page loads through the browser client (lib/download-pdf.tsx, the pages' build*Pdf functions), and there is no server-side
 * renderer for them yet. So the upload is checked: at most 5 MB, it must start with %PDF-, and its file name must carry this
 * document's own number (quote-Q-1042.pdf for quote Q-1042). It is the caller's own document only in that sense: an office user could
 * still attach a different PDF they made themselves. (On Vercel a request body is limited to 4.5 MB, so about 3.3 MB of PDF in
 * practice; Microsoft 365 takes 3 MB.)
 *
 * Delivery notes only (PR 9, the cert pack): `extra_attachments` (at most 2 more PDFs, checked the same way: the Certificate of
 * Conformity, certificate-of-conformity-DN-0001.pdf) and `include_job_certs` (the linked job's certificate files, read HERE from
 * storage through the caller's own session, never uploaded by the browser). Either needs the note's job to have a passing or
 * concession inspection (cocIssueBlock, as for the CoC itself). All attachments together stay within the mailer's 5 MB.
 *
 * Invoices only: `more_invoices` (at most 19) puts several invoices of ONE customer in one e-mail, each with its own PDF. Every one is read
 * and checked like the first (this company's, issued, not void, its own number in its file name), the customer must be the same on all of
 * them, and the PDFs together stay within 3 MB. One bad invoice refuses the lot. The history row is on the first; the e-mail names them all.
 *
 * The same for `more_quotes`, `more_delivery_notes`, `more_purchase_orders` (one supplier) and `more_sales_orders`, each with its own kind only
 * (the rules: lib/email/more-documents.ts). For these the audit log also gets a row for every document that has no history row of its own once the
 * e-mail went (its id and the e-mail's history id), and one for each document when it failed. The cert pack goes with one delivery note only.
 */

const MAX_BODY_BYTES = 7_200_000;

const pdfUpload = z.object({ filename: z.string().trim().min(1).max(120).regex(/\.pdf$/i), content_base64: z.string().min(8).max(7_000_000) });
const moreDocuments = z.array(z.object({ record_id: z.string().uuid(), attachment: pdfUpload })).min(1).max(MAX_INVOICES_PER_EMAIL - 1).optional();
const schema = z.object({
  kind: z.enum(["quote", "invoice", "purchase_order", "delivery_note", "credit_note", "sales_order", "complaint"]),
  record_id: z.string().uuid(),
  to: z.array(z.string().trim().max(254)).min(1).max(5),
  cc: z.array(z.string().trim().max(254)).max(5).optional(),
  subject: z.string().min(1).max(200).refine(value => value === stripHeader(value), "Review a subject without extra spaces or line breaks."),
  text: z.string().min(1).max(20_000),
  attachment: pdfUpload.optional(),
  more_invoices: moreDocuments,
  more_quotes: moreDocuments,
  more_delivery_notes: moreDocuments,
  more_purchase_orders: moreDocuments,
  more_sales_orders: moreDocuments,
  extra_attachments: z.array(pdfUpload).max(2).optional(),
  include_job_certs: z.boolean().optional(),
  // What the send box was opened with (delivery notes, with the pack): refused with 409 if the job or its certificates have changed since.
  expected_pack: z.object({ job_no: z.string().trim().max(100), cert_count: z.number().int().min(0).max(1000) }).optional(),
  // Required: without a key a retry would be a new e-mail. The send dialog always sends one (kept across an unclear answer).
  idempotency_key: z.string().regex(IDEMPOTENCY_KEY),
});

type Kind = z.infer<typeof schema>["kind"];
const RECORD: Record<Kind, { table: string; columns: string; party: "customer" | "supplier"; numbers: string[] }> = {
  quote: { table: "quotes", columns: "id, organization_id, customer, quote_ref, status", party: "customer", numbers: ["quote_ref"] },
  invoice: { table: "invoices", columns: "id, organization_id, customer, invoice_ref, status", party: "customer", numbers: ["invoice_ref"] },
  purchase_order: { table: "purchase_orders", columns: "id, organization_id, supplier, po_ref, po_number, status", party: "supplier", numbers: ["po_ref", "po_number"] },
  delivery_note: { table: "delivery_notes", columns: "id, organization_id, customer, customer_id, customer_email, dn_number, job_ref, sales_order_id", party: "customer", numbers: ["dn_number"] },
  // PR 11: only an issued credit note (it then has its CN number and is locked); its history row is "general" (relatedType).
  credit_note: { table: "credit_notes", columns: "id, organization_id, customer, credit_ref, status", party: "customer", numbers: ["credit_ref"] },
  // PR 12: the order acknowledgement. Its PDF carries the order's shown number: the customer's PO, else the SO number.
  sales_order: { table: "sales_orders", columns: "id, organization_id, customer, customer_id, so_number, customer_po, status", party: "customer", numbers: ["so_number"] },
  // A reply to a customer complaint or return (proposal p198): to the complaint's own e-mail, its customer on file, the team or the
  // allowlist. No PDF (it has no number, so no file name can match); its history row is "general" (relatedType).
  complaint: { table: "complaints", columns: "id, organization_id, customer_id, customer_email", party: "customer", numbers: [] },
};

const lower = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");

const STATUS: Record<Extract<CompanyEmailResult, { ok: false }>["code"], number> = {
  invalid: 400, recipient_refused: 403, rate_limited: 429, no_provider: 503, provider_error: 502,
};

export async function POST(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile([...EMAIL_SEND_ROLES]);
  if (isErrorResponse(auth)) return auth;
  // A support session (the platform owner inside a company) never sends the company's e-mail.
  if (auth.session?.support) return jsonError("Support access can't send e-mail.", 403);
  const { supabase, profile, user } = auth;

  const json = await readJson(request, MAX_BODY_BYTES);
  if (!json.ok) return json.response;
  const parsed = schema.safeParse(json.data);
  if (!parsed.success) return jsonError("Invalid request", 400);
  const input = parsed.data;

  const to = input.to.map(cleanAddress);
  const cc = (input.cc ?? []).map(cleanAddress);
  if (to.includes(null) || cc.includes(null)) return jsonError("One of the e-mail addresses isn't valid.", 400);
  const recipients = [...to, ...cc] as string[];

  const spec = RECORD[input.kind];
  const { data: record, error: recordError } = await supabase.from(spec.table).select(spec.columns).eq("id", input.record_id).maybeSingle();
  const row = record as Record<string, unknown> | null;
  if (recordError || !row || row.organization_id !== profile.organization_id) return jsonError("Document not found", 404);
  if (input.kind === "credit_note" && row.status !== "issued") return jsonError("Issue the credit note before sending it.", 409);
  // Complaints are off by default and switched on per company (hidden_nav 'complaints:on'): the screens are hidden while off, but the route is
  // the real gate, so a reply to a complaint made while it was on can't go out once an admin has switched it off.
  if (input.kind === "complaint") {
    const { data: settings, error: settingsError } = await supabase.from("organization_settings").select("hidden_nav").eq("organization_id", profile.organization_id).maybeSingle();
    if (settingsError || !complaintsEnabled((settings as { hidden_nav?: string[] | null } | null)?.hidden_nav)) return jsonError(COMPLAINTS_OFF_NOTICE, 403);
  }
  // The document's own screens already hold these back; the route says it too, so a stale box or a direct call can't send them.
  const stored = String(row.status ?? "").toLowerCase();
  if (input.kind === "invoice" && stored === "draft") return jsonError("Issue the invoice before sending it.", 409);
  if (input.kind === "invoice" && isVoid(stored)) return jsonError("This invoice was voided, so it can't be sent.", 409);
  if (input.kind === "purchase_order" && stored === "cancelled") return jsonError("This purchase order was cancelled, so it can't be sent.", 409);
  if (input.kind === "sales_order" && isClosedOrder(row)) return jsonError("This sales order was cancelled or closed, so its acknowledgement can't be sent.", 409);
  if (input.kind === "quote" && stored === "rejected") return jsonError(quoteRejectedSendBlock(String(row.quote_ref ?? "This quote"), "rejected") ?? "This quote was rejected, so it can't be sent.", 409);
  if (input.kind === "quote" && stored === "superseded") return jsonError("A newer version of this quote replaces it. Send the newer one.", 409);

  // Several documents of one customer (supplier) in one e-mail: every other one is read through the same session and checked like the first.
  const others: Array<{ row: Record<string, unknown>; attachment: z.infer<typeof pdfUpload> }> = [];
  const more = moreEntries(input.kind, input);
  if (more) {
    if (more === "invalid" || !input.attachment || !canShareEmail(input.kind)) return jsonError("Invalid request", 400);
    const checked = await readMoreDocuments(supabase, {
      kind: input.kind, table: spec.table, columns: spec.columns, organizationId: profile.organization_id, firstId: input.record_id, first: row, ids: more.map((entry) => entry.record_id),
    });
    if (!checked.ok) return jsonError(checked.error, checked.status);
    others.push(...checked.rows.map((other, index) => ({ row: other, attachment: more[index].attachment })));
  }

  // One on its own (several are checked in readMoreDocuments): its address comes from the linked record, so it must be made out to that record.
  if (!others.length && row.customer_id && (input.kind === "sales_order" || input.kind === "delivery_note")) {
    const linked = await supabase.from("customers").select("id, name, email").eq("organization_id", profile.organization_id).eq("id", String(row.customer_id)).limit(1);
    const linkedRecord = ((linked.data ?? []) as Array<{ name?: unknown; email?: unknown }>)[0];
    const linkedName = String(linkedRecord?.name ?? "");
    const namesakes = linked.error || !linkedRecord ? null : await exactNamesakes(supabase, { table: "customers", organizationId: profile.organization_id, linkedName, names: [row.customer] });
    const words = namesakes ? namedElsewhere(row.customer, linkedName, namesakes) : "linked to a customer that couldn't be checked";
    // Without the records nobody can tell whether the address is really the document's own.
    const own = namesakes ? ownAddressOnly(row.customer_email, linkedRecord?.email) : "";
    if (words && !(own && recipients.every((address) => address === own))) {
      const name = String(spec.numbers.map((column) => row[column]).find(Boolean) ?? "This document");
      return jsonError(`${name} is ${words}, so nothing was sent.${own ? ` It can only go to its own address, ${own}.` : ""} ${CORRECT_THE_CUSTOMER}`, 409);
    }
  }

  // Who this document may be sent to: its customer's (supplier's) address on file, the company's own people, or the allowlist.
  const allowed = new Set<string>();
  // An address held on the document itself counts only when every document in the e-mail holds it: each could have gone there on its own.
  if (lower(row.customer_email) && others.every((other) => lower(other.row.customer_email) === lower(row.customer_email))) allowed.add(lower(row.customer_email));
  const partyName = String(row[spec.party] ?? "").trim();
  const spellings = [...new Set([partyName, ...others.map((other) => String(other.row[spec.party] ?? "").trim())])];
  const partyTable = spec.party === "customer" ? "customers" : "suppliers";
  const party = row.customer_id
    ? supabase.from(partyTable).select("email").eq("organization_id", profile.organization_id).eq("id", String(row.customer_id)).limit(1)
    : spellings.length > 1
      // The same customer written two ways (capitals): every spelling is looked up, and two records are as ambiguous as two of one name.
      ? supabase.from(partyTable).select("email").eq("organization_id", profile.organization_id).in("name", spellings).limit(2)
      : supabase.from(partyTable).select("email").eq("organization_id", profile.organization_id).eq("name", partyName || "\u0000none").limit(2);
  const { data: parties } = await party;
  // By name only (quotes and invoices hold no customer id): two records with this name are ambiguous, so neither address is trusted
  // (the same rule as statements and chasing). The person can still use the document's own address, the team or the allowlist.
  const matched = (parties ?? []) as Array<{ email?: unknown }>;
  if (row.customer_id || matched.length <= 1) for (const p of matched) if (lower(p.email)) allowed.add(lower(p.email));
  const outside = () => recipients.filter((address) => !allowed.has(address) && !onRecipientAllowlist(address, process.env.EMAIL_RECIPIENT_DOMAINS));
  if (outside().length) {
    const { data: people } = await supabase.from("user_profiles").select("email, workshop_email").eq("organization_id", profile.organization_id);
    for (const p of (people ?? []) as Array<{ email?: unknown; workshop_email?: unknown }>) {
      if (lower(p.email)) allowed.add(lower(p.email));
      if (lower(p.workshop_email)) allowed.add(lower(p.workshop_email));
    }
  }
  if (outside().length) {
    const who = spec.party === "customer" ? "customer" : "supplier";
    return jsonError(`This can only be sent to the ${who}'s e-mail address on file or to your own team. Update the ${who}'s e-mail first.`, 403);
  }

  const attachments: { filename: string; content: Buffer; contentType: string }[] = [];
  const packWanted = Boolean(input.extra_attachments?.length) || input.include_job_certs === true;
  if (packWanted && (input.kind !== "delivery_note" || others.length)) return jsonError("Invalid request", 400);
  const uploads = [...(input.attachment ? [input.attachment] : []), ...(input.extra_attachments ?? [])].map((attachment) => ({ row, attachment }));
  for (const { row: owner, attachment: upload } of [...uploads, ...others]) {
    const content = Buffer.from(upload.content_base64, "base64");
    if (content.length > MAX_PDF_BYTES) return jsonError("The PDF is larger than 5 MB, too large to attach.", 413);
    if (content.subarray(0, 5).toString("latin1") !== "%PDF-") return jsonError("The attachment isn't a PDF.", 400);
    if (!fileNameMatches(upload.filename, spec.numbers.map((column) => owner[column]))) return jsonError("The attachment isn't this document's PDF.", 400);
    attachments.push({ filename: upload.filename, content, contentType: "application/pdf" });
  }
  const tooBig = others.length && canShareEmail(input.kind) ? invoicePdfsTooBig(attachments.reduce((sum, a) => sum + a.content.length, 0), manyWords(input.kind)) : null;
  if (tooBig) return jsonError(tooBig, 413);
  if (packWanted) {
    // The cert pack: only for a note whose job may have a CoC; the job's certificates are read here, through the caller's session.
    // The job is found by the note's job number (job_ref), as the browser's CoC and the Cert pack button do, so a note whose job was
    // corrected (the edit saves job_ref only, leaving job_id behind) never sends one job's CoC with another job's certificates.
    let certs: Array<{ fileName: string; bytes: Uint8Array }> = [];
    try {
      const context = await loadDeliveryCocContext(supabase as unknown as CocReadClient, { jobNo: row.job_ref as string | null, salesOrderId: row.sales_order_id as string | null });
      const blocked = cocIssueBlock(context);
      if (blocked) return jsonError(blocked, 409);
      // Someone else may have changed the note's job or the job's certificates while the box was open: the CoC in it was made from the old ones.
      if (input.expected_pack && (context.job?.jobNo !== input.expected_pack.job_no || context.certs.length !== input.expected_pack.cert_count)) {
        return jsonError("The job or its certificates changed since you opened this box, so nothing was sent. Close it and open it again.", 409);
      }
      if (input.include_job_certs) certs = await downloadCertBlobs(supabase as unknown as StorageDownloadClient, context.certs);
    } catch {
      return jsonError("The job's certificates couldn't be read, so nothing was sent. Try again, or untick the cert pack.", 502);
    }
    for (const cert of certs) attachments.push({ filename: cert.fileName, content: Buffer.from(cert.bytes), contentType: certContentType(cert.fileName) });
    if (attachments.reduce((sum, a) => sum + a.content.length, 0) > MAX_PDF_BYTES) return jsonError("The PDF and cert pack together are larger than 5 MB, too large to send. Untick the cert pack and send it separately.", 413);
  }

  const result = await sendCompanyEmail(
    {
      organizationId: profile.organization_id, userId: user.id, kind: input.kind, to: to as string[], cc: cc as string[],
      subject: input.subject, text: input.text, recordType: input.kind, recordId: input.record_id, attachments, idempotencyKey: input.idempotency_key,
      ...(others.length ? { maxAttachments: MAX_INVOICES_PER_EMAIL } : {}),
      // Fail closed: without the 106 send ledger a retry could e-mail the customer twice (Graph has no idempotency header), so send nothing.
      requireLedger: true,
      refuseWithoutProvider: true,
    },
    // Resend only for a company the deployment names in EMAIL_RESEND_ORG_IDS, on a verified sender domain (never by anything a company types); else a draft.
    { db: supabase, resendAllowed: (org) => resendAllowedFor(org) },
  );
  // Invoices keep their one row on the first; the other kinds get one for each document, as when each is sent alone.
  const audited = input.kind === "invoice" ? [] : others.map((other) => String(other.row.id));
  if (!result.ok) {
    // A failed or uncertain send leaves an audit row (document id and codes only); a lost audit write changes nothing. The row is about the
    // document only when write_audit takes that table (AUDIT_TABLES, the list audit_event_allowed holds); a credit note or a complaint is
    // not on it, so the database would refuse the row (42501) and the one send worth auditing would leave nothing: those go on email_history.
    const entityTable = (AUDIT_TABLES as readonly string[]).includes(spec.table) ? spec.table : undefined;
    await Promise.all([input.record_id, ...audited].map((id) => recordSendAudit(supabase, { outcome: result.uncertain ? "unknown" : "failed", historyId: id, entityTable, channel: "email-send", code: result.code })));
    return NextResponse.json({ status: "failed", error: result.error, code: result.code, ...(result.uncertain ? { held: true } : {}) }, { status: STATUS[result.code] });
  }
  if (result.mode === "sent") {
    // The e-mail's history row names the first document only, so each of the others gets an audit row that points to it.
    await Promise.all(audited.map((id) => recordSendAudit(supabase, { outcome: "sent", historyId: id, entityTable: spec.table, channel: "email-send", emailHistoryId: result.historyId })));
  }
  return NextResponse.json({ status: result.mode, provider: result.provider, history_id: result.historyId ?? null, sent_from: result.sentFrom ?? null });
}
