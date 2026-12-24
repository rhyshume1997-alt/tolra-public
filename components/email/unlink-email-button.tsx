"use client";

/**
 * BOUNDARY (module 3, Inbox): the Unlink button beside an inbox e-mail that is linked to a quote or purchase order.
 * Inputs: the e-mail, its PO number, the record it is linked to. Outputs: one unlink after a yes (lib/email/unlink-inbound-email), then every
 * list of linked e-mails on the screen, and `onUnlinked`, read again whatever the answer was.
 * Must not change: shown only to admin and office of the company itself (never a support or read-only session), and only once the database has
 * the function; nothing is unlinked without the question; nothing is ever sent.
 */
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { DEMO_MODE } from "@/lib/demo";
import { type EmailLinkTarget, type UnlinkClient, emailLinksChanged, unlinkInboundEmail, unlinkQuestion } from "@/lib/email/unlink-inbound-email";
import { supabase } from "@/lib/supabase";
import { useDatabaseHasFunction } from "@/lib/use-database-has-function";
import { useMaybeUser } from "@/lib/use-user";

export function UnlinkEmailButton({ emailId, emailPo, target, onUnlinked }: { emailId: string; emailPo: string | null; target: EmailLinkTarget; onUnlinked?: () => void }) {
  const user = useMaybeUser();
  const [busy, setBusy] = useState(false);
  const allowed = !DEMO_MODE && (user?.activeRole === "admin" || user?.activeRole === "office") && !user.session?.support && !user.session?.read_only;
  const ready = useDatabaseHasFunction("unlink_inbound_email", allowed);
  if (!allowed || !ready) return null;

  async function unlink() {
    if (!supabase) return;
    setBusy(true);
    try {
      let quotePo: string | null = null;
      if (target.kind === "quote" && emailPo) {
        const { data } = await supabase.from("quotes").select("customer_po").eq("id", target.id).maybeSingle();
        quotePo = (data as { customer_po?: string | null } | null)?.customer_po ?? null;
      }
      if (!window.confirm(unlinkQuestion(target.ref, emailPo, quotePo))) return;
      const result = await unlinkInboundEmail(supabase as unknown as UnlinkClient, emailId, target);
      if (result.ok) toast.success(result.message);
      else toast.error(result.message);
      emailLinksChanged();
      onUnlinked?.();
    } finally {
      setBusy(false);
    }
  }

  return <Button size="sm" variant="outline" disabled={busy} onClick={() => void unlink()}>Unlink</Button>;
}
