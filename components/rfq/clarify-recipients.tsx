"use client";

/**
 * Clarify's "To" box for an RFQ made from an e-mail (Codex #769). It shows exactly who the in-app reply goes to (the e-mail's Reply-To,
 * else its sender, from GET /api/mail/reply), which stays; the person may add more people; Send then sends to exactly that list (the server checks
 * each address again). INPUTS: the stored inbound e-mail id, or undefined when the dialog isn't sending in-app. OUTPUTS: the box's text,
 * parsed with lib/rfq-clarification parseRecipients. MUST NOT CHANGE: nothing is sent from here; an unreadable list leaves the box empty.
 */
import { useEffect, useState } from "react";

import { Input } from "@/components/ui/input";
import { loadReplyRecipients, parseRecipients } from "@/lib/rfq-clarification";

/** `fixed` is who Microsoft's reply goes to anyway (Reply-To, else the sender): shown, never removable. `text` is only the people added. */
export type ReplyRecipients = { fixed: string[]; text: string; setText: (text: string) => void; loading: boolean; problem: string | null; to: string[] | null };

export function useReplyRecipients(inboundEmailId: string | undefined): ReplyRecipients {
  const [fixed, setFixed] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setText("");
    setFixed([]);
    setProblem(null);
    if (!inboundEmailId) return;
    let live = true;
    setLoading(true);
    loadReplyRecipients(fetch, inboundEmailId)
      .then((out) => { if (live) setFixed(out.to); })
      .catch((err: unknown) => { if (live) setProblem(err instanceof Error ? err.message : "Couldn't read who this reply goes to."); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [inboundEmailId]);
  // Everyone it goes to: the fixed ones plus anyone added. Null (Send stays off) while loading, if the list couldn't be read, or an added address is wrong.
  const added = text.trim() ? parseRecipients(text) : [];
  const to = !loading && !problem && fixed.length && added && fixed.length + added.length <= 10 ? [...new Set([...fixed, ...added])] : null;
  return { fixed, text, setText, loading, problem, to };
}

export function ClarifyTo({ state }: { state: ReplyRecipients }) {
  return (
    <div className="grid gap-1">
      <p className="text-sm" data-testid="clarify-to-fixed">To: {state.loading ? "Reading who this goes to…" : state.fixed.join(", ") || "—"}</p>
      <Input value={state.text} disabled={state.loading || !state.fixed.length} onChange={(event) => state.setText(event.target.value)} aria-label="Also send to" placeholder="Also send to (optional, separate with commas)" data-testid="clarify-to" />
      {state.problem ? <p className="text-xs text-amber-800">{state.problem}</p>
        : state.text.trim() && !state.to ? <p className="text-xs text-amber-800">Check the addresses in Also send to (separate them with commas).</p> : null}
    </div>
  );
}
