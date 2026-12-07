/**
 * Material certs (Track F, proposal p192): suggest the cert number and the heat/cast number from a cert's file name or its email subject.
 * Plain text rules, no AI. A suggestion is only ever shown in the boxes; a person confirms (or changes) it with Confirm.
 *
 * Inputs: a file name or an email subject. Outputs: { certNo, heatNo } (each a cleaned number or null) and where it came from.
 * Must not change: cleanNumber must match p192's material_cert_number (letters, digits, space / . - _, 1 to 60, starting with a letter or digit),
 * so the database never refuses a suggestion the screen offered.
 * Pure (no React, no I/O).
 */
export type CertSuggestion = { certNo: string | null; heatNo: string | null; source: "file_name" | "email_subject" | "none" };

/** A number as p192 stores it, or null. */
export function cleanNumber(value: string | null | undefined): string | null {
  const v = String(value ?? "").replace(/\s+/g, " ").trim();
  return /^[A-Za-z0-9][A-Za-z0-9 /._-]{0,59}$/.test(v) ? v : null;
}

// A number: starts with a letter or digit, has at least one digit, 3 to 30 characters of letters, digits and / . -.
const NUMBER = String.raw`([A-Za-z0-9][A-Za-z0-9/.\-]{2,29})`;
const SEP = String.raw`\s*(?:no\.?|nr\.?|number|num|#|n°|no:)?\s*[:=\-#]?\s*`;
const HEAT = new RegExp(String.raw`\b(?:heat|cast|melt|charge|h\/n|hn)` + SEP + NUMBER, "gi");
const CERT = new RegExp(String.raw`\b(?:cert(?:ificate)?|mtc|mtr|3\.1|test\s*cert|inspection\s*cert)(?:\s*[23]\.[12](?=\s))?` + SEP + NUMBER, "gi");
const WORDS = /^(?:no|nr|number|num|for|of|the|cert|certificate|heat|cast|pdf)$/i;
/** Not a number of the cert: an EN 10204 type (2.1, 2.2, 3.1, 3.2) or a date. */
const NOT_A_NUMBER = /^(?:[23]\.[12]|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})$/;
/** Not a number of the cert either: our purchase order number (PO-45821, also after a type: 3.1-PO-45821) or the standard's name
 *  (EN10204, EN-10204, EN 10204, EN10204-3.1, 10204). */
const NOT_A_CERT = /^(?:(?:[23]\.[12][-/. ])?PO[-/.]?\d|(?:EN[-\s]?)?10204(?:$|[-/.]))/i;

function pick(pattern: RegExp, text: string, skip?: RegExp): string | null {
  for (const m of text.matchAll(pattern)) {
    const value = m[1].replace(/[.\-/]+$/, "");
    if (!/\d/.test(value) || WORDS.test(value) || NOT_A_NUMBER.test(value) || skip?.test(value)) continue;
    const clean = cleanNumber(value);
    if (clean) return clean;
  }
  return null;
}

/** Turns "MTC_12345__Heat-A1234B.pdf" into "MTC 12345 Heat-A1234B" so the rules read file names and subjects alike. */
export function readableName(fileName: string): string {
  return fileName.replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[_+]+/g, " ").replace(/\s+/g, " ").trim();
}

export function suggestFrom(text: string | null | undefined): { certNo: string | null; heatNo: string | null } {
  const t = readableName(String(text ?? ""));
  const heatNo = pick(HEAT, t);
  let certNo = pick(CERT, t, NOT_A_CERT);
  if (certNo && heatNo && certNo === heatNo) certNo = null;
  return { certNo, heatNo };
}

/** The file name first (it is the cert itself), then the email subject; "none" when neither gives anything. */
export function suggestCertNumbers(fileName: string | null | undefined, emailSubject?: string | null): CertSuggestion {
  const fromFile = suggestFrom(fileName);
  if (fromFile.certNo || fromFile.heatNo) return { ...fromFile, source: "file_name" };
  const fromEmail = suggestFrom(emailSubject);
  if (fromEmail.certNo || fromEmail.heatNo) return { ...fromEmail, source: "email_subject" };
  return { certNo: null, heatNo: null, source: "none" };
}
