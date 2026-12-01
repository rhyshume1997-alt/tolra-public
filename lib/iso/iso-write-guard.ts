/**
 * BOUNDARY (module 9, ISO templates). Inputs: the company the editor was loaded for, a function that reads the CURRENT session company, a time limit.
 * Output: { ok: true } only when the current company is exactly the expected one; otherwise { ok: false, message } (company changed, unreadable, timed out).
 * Must not change: fail closed. The editor calls this right before every save and approve, so a company switched in another tab never receives the write.
 */
import { settleWithin } from "@/lib/iso/load-iso-evidence-safe";

export const ISO_COMPANY_CHANGED_MESSAGE = "Your company changed in another tab, so nothing was saved. Reload this page and try again.";

export async function verifyCompanyBeforeWrite(expectedOrg: string, readCurrentOrg: () => Promise<string | null | undefined>, limitMs: number): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const current = await settleWithin(Promise.resolve().then(readCurrentOrg), limitMs, null);
    return expectedOrg && current === expectedOrg ? { ok: true } : { ok: false, message: ISO_COMPANY_CHANGED_MESSAGE };
  } catch {
    return { ok: false, message: ISO_COMPANY_CHANGED_MESSAGE };
  }
}
