"use client";

import { useEffect, useState } from "react";

import type { SendOutcome } from "@/components/email/send-email-button";

/**
 * In the browser: does this company send from inside Tolra? (GET /api/email/provider-status, asked once per page load.)
 *
 * Inputs: none (the session's company). Outputs: emailProviderConnected() -> Promise<boolean>; useEmailProviderConnected() -> boolean,
 * or null while it is being asked; and the pure rules the send buttons follow (sendPath, recordsSent), unit tested.
 * Rhys's rule: when a provider is connected, every customer e-mail opens the in-app send box (To, Subject, Message, PDF attached) and
 * goes only when the person clicks Send. With no provider the screens keep the mail app. Any doubt (not signed in, an error) answers
 * "not connected", which is today's way and sends nothing by itself.
 * Must not change: nothing here sends. Opening the send box never sends; only its Send button does.
 */
let asked: Promise<boolean> | null = null;

export function emailProviderConnected(fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!asked) {
    asked = fetcher("/api/email/provider-status", { cache: "no-store" })
      .then(async (response) => response.ok && (await response.json().catch(() => ({}))).connected === true)
      .catch(() => false);
  }
  return asked;
}

/** Forget the answer (tests, and after a provider is connected or disconnected on this page). */
export function resetEmailProviderConnected() {
  asked = null;
}

export function useEmailProviderConnected(): boolean | null {
  const [connected, setConnected] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void emailProviderConnected().then((value) => { if (live) setConnected(value); });
    return () => { live = false; };
  }, []);
  return connected;
}

/**
 * Which way a send button goes: "in_app" (the send box; sent only on its Send click) when a provider is connected and the document is
 * saved, else "mail_app" (the person's own mail app, as before). Demo mode never sends.
 */
export function sendPath(input: { connected: boolean; saved: boolean; demo: boolean }): "in_app" | "mail_app" {
  return input.connected && input.saved && !input.demo ? "in_app" : "mail_app";
}

/** Only an e-mail the provider accepted marks the document as sent: a failure, an unclear answer or a draft for Approvals never does. */
export function recordsSent(outcome: SendOutcome | null | undefined): boolean {
  return outcome?.kind === "sent";
}
