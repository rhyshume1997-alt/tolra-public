"use client";

/**
 * Clarify's "To" box for an RFQ made from an e-mail (Codex #769). It shows exactly who the in-app reply goes to (the e-mail's Reply-To,
 * else its sender, from GET /api/mail/reply), and the person may change it; Send then sends to only what the box says (the server checks
 * each address again). INPUTS: the stored inbound e-mail id, or undefined when the dialog isn't sending in-app. OUTPUTS: the box's text,
 * parsed with lib/rfq-clarification parseRecipients. MUST NOT CHANGE: nothing is sent from here; an unreadable list leaves the box empty.
 */
import { useEffect, useState } from "react";

import { Input } from "@/components/ui/input";
import { loadReplyRecipients, parseRecipients } from "@/lib/rfq-clarification";

export type ReplyRecipients = { text: string; setText: (text: string) => void; loading: boolean; problem: string | null; to: string[] | null };

export function useReplyRecipients(inboundEmailId: string | undefined): ReplyRecipients {
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setText("");
    setProblem(null);
    if (!inboundEmailId) return;
    let live = true;
    setLoading(true);
    loadReplyRecipients(fetch, inboundEmailId)
      .then((out) => { if (live) setText(out.to.join(", ")); })
      .catch((err: unknown) => { if (live) setProblem(err instanceof Error ? err.message : "Couldn't read who this reply goes to."); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [inboundEmailId]);
  return { text, setText, loading, problem, to: parseRecipients(text) };
}

export function ClarifyTo({ state }: { state: ReplyRecipients }) {
  return (
    <div className="grid gap-1">
      <Input value={state.text} onChange={(event) => state.setText(event.target.value)} aria-label="To" placeholder={state.loading ? "Reading who this goes to…" : "To"} data-testid="clarify-to" />
      {state.problem ? <p className="text-xs text-amber-800">{state.problem}</p>
        : state.text.trim() && !state.to ? <p className="text-xs text-amber-800">Check the addresses in To (separate them with commas).</p> : null}
    </div>
  );
}
