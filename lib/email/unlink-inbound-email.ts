"use client";

/**
 * BOUNDARY (module 3, Inbox): takes an inbox e-mail off the quote or purchase order it was linked to by mistake (proposal p203).
 * Inputs: the e-mail, the record it shows as linked to. Outputs: the words of the question, one database call, what to tell the person, and
 * a window event after which every open list of linked e-mails reads itself again.
 * Must not change: only the link goes; the quote or order, its PO number, its files and the e-mail stay as they are; nothing is ever sent.
 */
import { useEffect, useRef } from "react";

import { NEEDS_DATABASE_UPDATE, missingDbObject } from "@/lib/db-features";
import { friendlyError } from "@/lib/friendly-error";
import { normalisePo } from "@/lib/po-capture";

export type EmailLinkTarget = { kind: "quote" | "purchase_order"; id: string; ref: string };

const CHANGED_EVENT = "email-links-changed";

/** Said after a link is made or taken off: the same e-mail can show in several places on one screen. */
export function emailLinksChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED_EVENT));
}

/** Runs `reload` whenever a link was made or taken off on this screen. */
export function useEmailLinksChanged(reload: () => void): void {
  const latest = useRef(reload);
  useEffect(() => { latest.current = reload; });
  useEffect(() => {
    const listen = () => latest.current();
    window.addEventListener(CHANGED_EVENT, listen);
    return () => window.removeEventListener(CHANGED_EVENT, listen);
  }, []);
}

/** The question before unlinking. The PO number an e-mail put on its quote is not taken off with it, so that is said. Pure. */
export function unlinkQuestion(ref: string, emailPo: string | null, quotePo: string | null | undefined): string {
  const question = `Unlink this email from ${ref}? The email stays in the inbox and nothing is sent.`;
  const samePo = emailPo?.trim() && quotePo?.trim() && normalisePo(emailPo) === normalisePo(quotePo);
  return samePo ? `${question}\n\nPO ${quotePo!.trim()} stays on the quote. Use Change customer PO if that is wrong too.` : question;
}

type RpcAnswer = { data: unknown; error: { code?: string; message?: string; hint?: string } | null };
export type UnlinkClient = { rpc: (name: "unlink_inbound_email", args: { p_email: string; p_kind: string; p_target: string }) => PromiseLike<RpcAnswer> };

export const UNLINK_CHANGED = "This email's link had already changed. The list has been read again.";
const FAILED = "Couldn't unlink the email. Try again.";

export async function unlinkInboundEmail(client: UnlinkClient, emailId: string, target: EmailLinkTarget): Promise<{ ok: boolean; message: string }> {
  try {
    const { data, error } = await client.rpc("unlink_inbound_email", { p_email: emailId, p_kind: target.kind, p_target: target.id });
    if (error) return { ok: false, message: missingDbObject(error) ? NEEDS_DATABASE_UPDATE : friendlyError(error, FAILED) };
    return (data as { changed?: unknown } | null)?.changed === true ? { ok: true, message: `Email unlinked from ${target.ref}.` } : { ok: false, message: UNLINK_CHANGED };
  } catch (err) {
    return { ok: false, message: friendlyError(err, FAILED) };
  }
}
