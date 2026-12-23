"use client";

/**
 * BOUNDARY (module 4, Invoices, shown on Customers): "Download statement" and "Email statement" for one saved customer.
 * Inputs: the customer's id and name, and `disabled` while the page is busy. The figures are read from the server on each press.
 * Outputs: the statement PDF downloaded; or a send box with the recipient, subject, message, attached PDF and anything to check.
 * Must not change: NOTHING IS SENT until the person presses Send in the box; opening the box only reads; the PDF that goes is made from the figures
 * the box was opened with, and the server refuses it if they have changed. Shows nothing in the demo or for a customer that isn't saved.
 */
import { useRef, useState } from "react";
import { Download, Mail } from "lucide-react";
import { toast } from "sonner";

import { RESEND_CONFIRM_TEXT, SendEmailForm, UNCERTAIN_TEXT } from "@/components/email/send-email-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { paymentDetailRows } from "@/lib/bank-details";
import { type CompanyProfile, requireCompanyProfile } from "@/lib/company";
import { customerAddressLines } from "@/lib/customers";
import { DEMO_MODE } from "@/lib/demo";
import { downloadPdf, openMailDraft, pdfBlob, pdfErrorMessage } from "@/lib/download-pdf";
import { type Statement, type StatementOutcome, loadStatement, rememberStatement, sendStatement, statementEmailText, statementWarnings, unsettledStatement } from "@/lib/email/statement-send";
import { fromPence, gbp } from "@/lib/money";

/** The statement as a document element. The PDF code is loaded when a PDF is made, not with the page. */
export async function buildStatementPdf(statement: Statement, company: CompanyProfile) {
  const { StatementPDF } = await import("@/components/pdf/StatementPDF");
  const { figures, version } = statement;
  const billTo = customerAddressLines(figures.customer, { name: figures.customer, address: figures.address, contactName: "", email: "", phone: "", notes: "" });
  return <StatementPDF data={{ figures, version, billTo, company }} />;
}

const saveStatement = (statement: Statement, company: CompanyProfile) =>
  downloadPdf(() => buildStatementPdf(statement, company), statement.filename, { entityTable: "customers", entityId: statement.figures.customerId });

type OpenStatement = { statement: Statement; company: CompanyProfile };

export function CustomerStatementActions({ customerId, customerName, disabled }: { customerId: string | undefined; customerName: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<OpenStatement | null>(null);
  if (!customerId || DEMO_MODE) return null;

  async function withStatement(act: (loaded: OpenStatement) => void | Promise<unknown>) {
    setBusy(true);
    try {
      const [statement, company] = await Promise.all([loadStatement(customerId!), requireCompanyProfile()]);
      await act({ statement, company });
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "Couldn't make the statement. Try again.");
    } finally { setBusy(false); }
  }

  return (
    <>
      <Button variant="outline" disabled={disabled || busy} aria-label={`Download statement for ${customerName}`} onClick={() => void withStatement(({ statement, company }) => saveStatement(statement, company))}><Download className="mr-1 size-4" />Download statement</Button>
      <Button variant="outline" disabled={disabled || busy} aria-label={`Email statement to ${customerName}`} onClick={() => void withStatement(setOpen)}><Mail className="mr-1 size-4" />Email statement</Button>
      {open ? <StatementSendDialog {...open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/** The send box: everything that will go, for the person to read and change. Only its Send button sends. */
export function StatementSendDialog({ statement, company, onClose }: OpenStatement & { onClose: () => void }) {
  const { figures, filename } = statement;
  const customerId = figures.customerId;
  const [first] = useState(() => statementEmailText(figures, { name: company.name, hasBankDetails: paymentDetailRows(company.bankDetails).length > 0 }));
  const [to, setTo] = useState(figures.email);
  const [subject, setSubject] = useState(first.subject);
  const [body, setBody] = useState(first.body);
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<StatementOutcome | null>(() => (unsettledStatement(customerId)?.uncertain ? { kind: "uncertain", message: UNCERTAIN_TEXT } : null));
  const [key] = useState(() => ({ current: unsettledStatement(customerId)?.key ?? crypto.randomUUID() }));
  const inFlight = useRef(false);
  const warnings = statementWarnings(figures);

  async function buildPdf() {
    try { return await pdfBlob(await buildStatementPdf(statement, company)); } catch (err) { throw new Error(pdfErrorMessage(err)); }
  }

  async function send() {
    if (inFlight.current) return;
    // Sending again after "may have been sent" is a second e-mail: it is asked about, and has a key of its own.
    if (outcome?.kind === "uncertain") {
      if (!window.confirm(RESEND_CONFIRM_TEXT)) return;
      key.current = crypto.randomUUID();
    }
    inFlight.current = true;
    setSending(true);
    setOutcome(null);
    const result = await sendStatement(statement, buildPdf, { to, subject, body }, key.current);
    rememberStatement(customerId, key.current, result);
    inFlight.current = false;
    setOutcome(result);
    setSending(false);
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !sending) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader className="pr-8">
          <DialogTitle>Email statement to {figures.customer}</DialogTitle>
          <DialogDescription>Check everything below. Nothing is sent until you press Send.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-slate-200 bg-slate-50 p-2 text-sm text-slate-700" data-testid="statement-summary">
          <span>Total due <strong>{gbp(fromPence(figures.totalDuePence), 2)}</strong></span>
          <span>Overdue {gbp(fromPence(figures.overduePence), 2)}</span>
          {figures.creditPence ? <span>Credit on account {gbp(fromPence(figures.creditPence), 2)}</span> : null}
          <span>Attached: {filename}</span>
          <Button variant="link" className="h-auto p-0 text-sm pointer-coarse:px-0" disabled={sending} onClick={() => void saveStatement(statement, company)}>Download it to check</Button>
        </div>
        {warnings.map((warning) => <p key={warning} role="status" className="rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">{warning}</p>)}
        <SendEmailForm to={to} subject={subject} body={body} attach canAttach={false} sending={sending} outcome={outcome}
          onTo={setTo} onSubject={(value) => setSubject(value.replace(/[\r\n]+/g, " "))} onBody={setBody} onAttach={() => undefined}
          onSend={() => void send()} onClose={onClose} mailto=""
          // The person's own mail app: the way out only once a send has definitely failed, and never with figures that have changed.
          hideMailApp={outcome?.kind !== "error" || Boolean(outcome.changed)}
          onOpenMailApp={() => { void saveStatement(statement, company); openMailDraft(to, subject, body); }} />
      </DialogContent>
    </Dialog>
  );
}
