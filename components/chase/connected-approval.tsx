"use client";
/**
 * BOUNDARY (Needs Approval, payment reminders): one reminder's card with its actions: save an edit, approve and send, skip, pause.
 * Inputs: the draft as the page's list read it, its invoice and customer (`context`: undefined while they are being looked up, null when
 * they can't be said for certain), `listRead` (goes up each time the page's list has come in again), the page's own buttons.
 * Outputs: one change for each press, then `onDone`, so the page reads its list again.
 * Must not change: what is sent for approval is exactly the address, subject and message on the card; the server refuses it when the
 * stored draft has other ones. No action without the invoice and customer. A card that was acted on starts afresh with the next list,
 * and an edit being typed on another card is left alone.
 */
import { toast } from "sonner";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChaseApprovalCard } from "@/components/chase/approval-card";
import type { ChaseContext } from "@/lib/approval-chase";
import { approveDraft } from "@/lib/chase/ui-store";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

const NOT_LOADED = "Could not load this chase reminder. Check the customer record and reload the page.";

type Props = {
  item: { id: string; to: string; subject: string; body: string };
  context: ChaseContext | null | undefined;
  listRead: number;
  onDone: () => void;
  manualActions: ReactNode;
};

export function ConnectedChaseApproval({ item, context, listRead, onDone: changed, manualActions }: Props) {
  const { profile, hasAnyRole, session } = useUser();
  const org = profile?.organization_id;
  const { id, to, subject, body } = item;
  const [failure, setError] = useState("");
  const [round, setRound] = useState(0);
  const acted = useRef(false);
  const canEdit = hasAnyRole(["admin", "office"]) && !session?.support && !session?.read_only;
  const draft = context ? { id, ...context, to, subject, body } : null;
  const error = context === null ? NOT_LOADED : failure;
  const onDone = () => { acted.current = true; changed(); };
  useEffect(() => {
    setError("");
    if (!acted.current) return;
    acted.current = false;
    setRound((n) => n + 1);
  }, [listRead]);
  async function checked(action: () => Promise<void>) {
    setError("");
    try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not save that change. Reload the page and check before trying again."); throw reason; }
  }
  return <div className="space-y-3">
    {error && <p role="alert">{error}</p>}
    {draft ? <ChaseApprovalCard key={JSON.stringify([org, id, to, subject, body, round])} draft={draft} disabled={!canEdit} onEdit={(draftId, email) => checked(async () => {
      if (!supabase || !canEdit) throw new Error("Changes are not available.");
      if (email.subject.length > 200 || email.body.length > 100000) throw new Error("Use a subject of up to 200 characters and a shorter message.");
      const { data, error } = await supabase.from("email_history").update(email).eq("organization_id", org!).eq("id", draftId).eq("status", "drafted").select("id");
      if (error || data?.length !== 1) throw new Error("The draft has changed. Reload the page before sending.");
      onDone();
    })} onApproveAndSend={(draftId, reviewed) => checked(async () => {
      if (!canEdit) throw new Error("Sending is not available.");
      const result = await approveDraft(draftId, reviewed);
      if (!result.recorded) toast.warning("The email was sent, but its chase record needs checking. Do not send it again.");
      onDone();
    })} onSkip={(draftId) => checked(async () => {
      if (!supabase || !canEdit) throw new Error("Changes are not available.");
      const { data, error } = await supabase.from("email_history").update({ skipped_until: new Date(Date.now() + 7 * 86400000).toISOString() }).eq("organization_id", org!).eq("id", draftId).eq("status", "drafted").select("id");
      if (error || data?.length !== 1) throw new Error("Could not skip this reminder. Reload the page.");
      onDone();
    })} onPauseCustomer={(customerId) => checked(async () => {
      if (!supabase || !canEdit) throw new Error("Changes are not available.");
      const { error } = await supabase.from("chase_pauses").upsert({ organization_id: org, customer_id: customerId, reason: "Paused from Approvals", paused_until: null }, { onConflict: "customer_id" });
      if (error) throw error;
      onDone();
    })} /> : !error && <p role="status">Loading chase reminder…</p>}
    <div className="flex flex-wrap gap-2">{manualActions}</div>
  </div>;
}
