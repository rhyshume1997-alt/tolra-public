"use client";

/**
 * Settings card "Inbox" (plan "email to invoice", Track A, A1; module 6): the admin-only switch for the inbox flow (inbox-flow:on, OFF by
 * default). No database change from the card: it adds or removes the marker in the company's organization_settings.hidden_nav through
 * saveOrgSettings, exactly as the Job reports card does (nextHiddenNav keeps every other entry).
 * Inputs: the cached company settings and the signed-in role. Outputs: a hidden_nav save; a refused save shows an error and the switch stays.
 * Must not change: the marker text (lib/integrations/microsoft/inbox-flow-switch.ts), off by default, admin only. Switching it on never sends
 * anything: it labels and lists e-mails; every action stays a person's click.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Inbox } from "lucide-react";

import { nextHiddenNav } from "@/components/jobs/jobs-reports-settings-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { canSwitchInboxFlow, inboxFlowEnabled, inboxFlowSwitchChange } from "@/lib/integrations/microsoft/inbox-flow-switch";
import { featurePresent } from "@/lib/db-features";
import { getOrgSettingsSnapshot, saveOrgSettings, useOrgSettings } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

/**
 * Is update 184 missing? A GET of at most one row of inbound_emails.kind (never head-only: a HEAD carries no error body, so a missing column
 * would read as present). TRUE only on the database's own "missing object" answer, the same test the Inbox page uses (missingDbObject via
 * lib/db-features featurePresent); any other failure or no database is no answer and the note stays hidden. Never throws.
 */
export async function inboxUpdate184Missing(): Promise<boolean> {
  if (!supabase) return false;
  try {
    return featurePresent(await supabase.from("inbound_emails").select("kind").limit(1)) === false;
  } catch {
    return false;
  }
}

export function InboxFlowCard() {
  const settings = useOrgSettings();
  const { activeRole } = useUser();
  const [saving, setSaving] = useState(false);
  const [missing184, setMissing184] = useState(false);
  useEffect(() => {
    let live = true;
    void inboxUpdate184Missing().then((missing) => { if (live) setMissing184(missing); });
    return () => { live = false; };
  }, []);
  if (!canSwitchInboxFlow(activeRole)) return null;
  const on = inboxFlowEnabled(settings.hiddenNav);

  async function change(next: boolean) {
    setSaving(true);
    try {
      const result = await saveOrgSettings({ hiddenNav: nextHiddenNav(getOrgSettingsSnapshot().hiddenNav, inboxFlowSwitchChange(next)) });
      if (result.dropped) return;
      if (result.denied) return void toast.error(result.message ?? "You can't change the inbox switch.");
      if (result.localOnly) toast.message("Inbox switch saved in this browser only (Supabase unavailable).");
      else toast.success(next ? "Inbox switched on" : "Inbox switched off");
    } catch {
      toast.error("Couldn't save the inbox switch.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2"><Inbox className="size-5 text-brand-accent" /> Inbox</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-slate-600 dark:text-slate-300">
          Off until you switch it on. When on, every e-mail in the connected Microsoft 365 inbox is read, labelled (request for quote, customer
          PO, remittance, supplier invoice, not delivered and so on) and listed on the Inbox page for admin and office. Bounces and
          automatic replies no longer become RFQs. Nothing is ever sent, priced or paid without a person clicking.
        </p>
        {missing184 ? <p className="text-xs text-slate-500" data-testid="inbox-update-184-note">Labels need database update 184. Until it is applied, e-mails are stored exactly as today.</p> : null}
        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <span className="font-medium text-slate-800">Read and label every e-mail</span>
          <button type="button" role="switch" aria-checked={on} aria-label="Inbox" disabled={saving} onClick={() => { if (!saving) void change(!on); }}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-none transition disabled:cursor-not-allowed disabled:opacity-60 ${on ? "bg-brand" : "bg-slate-300"}`}>
            <span className={`inline-block size-5 rounded-none bg-white shadow transition ${on ? "translate-x-5" : "translate-x-0.5"}`} />
          </button>
        </div>
      </CardContent>
    </Card>
  );
}
