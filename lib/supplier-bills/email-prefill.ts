/**
 * Suggestions for a new supplier bill from the e-mail it came from: which of the company's purchase orders the e-mail names, and the supplier's
 * invoice number if the subject or attachment name states one. Suggest only: the person checks them against the invoice. Amounts are never read
 * (no extraction): they stay blank. Pure.
 */
export type PoRefChoice = { id: string; ref: string };
export type BillSuggestion = { poId: string | null; supplierRef: string | null };

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function suggestBillFromEmail(email: { subject: string; bodyText: string; attachmentNames: readonly string[] }, pos: readonly PoRefChoice[]): BillSuggestion {
  const text = norm(`${email.subject} ${email.bodyText}`);
  const hits = pos.filter((p) => p.ref.trim().length >= 4 && text.includes(norm(p.ref)));
  const poId = hits.length === 1 ? hits[0].id : null; // two different POs named: no guess
  const fromSubject = /\b(?:invoice|inv)\b\s*(?:no\.?|number|#|ref\.?|:)?\s*([A-Z0-9][A-Z0-9\-\/]{2,29})/i.exec(email.subject);
  let supplierRef = fromSubject && /\d/.test(fromSubject[1]) ? fromSubject[1] : null;
  if (!supplierRef) {
    const stems = email.attachmentNames.map((n) => n.replace(/\.[^.]+$/, "")).filter((n) => /^[A-Za-z0-9][A-Za-z0-9\-\/]{3,29}$/.test(n) && /\d/.test(n));
    if (stems.length === 1) supplierRef = stems[0];
  }
  return { poId, supplierRef };
}
