"use client";
/**
 * The Settings card for Complaints and returns: the admin-only switch (OFF by default; marker complaints:on in the company's hidden_nav,
 * lib/complaints/complaints.ts, saved through saveOrgSettings like the Costing and ISO cards). p198 reads the same marker in SQL, so the
 * switch also opens and closes the database writes.
 * Inputs: the cached company settings and the signed-in role. Outputs: a hidden_nav save with a toast. Renders nothing for any role but admin.
 * Must not change: off by default and switched on nowhere but by an admin's click here; no other hidden_nav entry is touched; nothing is
 * read from or written to complaints here.
 */
import { useState } from "react";
import { toast } from "sonner";

import { Panel, Switch } from "@/components/ui/premium";
import { canSwitchComplaints, complaintsEnabled, nextComplaintsHiddenNav } from "@/lib/complaints/complaints";
import { getOrgSettingsSnapshot, saveOrgSettings, useOrgSettings } from "@/lib/org-settings";
import { useUser } from "@/lib/use-user";

const LABEL = "Complaints and returns";

export function ComplaintsCard() {
  const settings = useOrgSettings();
  const { activeRole } = useUser();
  const [saving, setSaving] = useState(false);
  if (!canSwitchComplaints(activeRole)) return null;
  const on = complaintsEnabled(settings.hiddenNav);

  async function change(next: boolean) {
    setSaving(true);
    try {
      const result = await saveOrgSettings({ hiddenNav: nextComplaintsHiddenNav(getOrgSettingsSnapshot().hiddenNav, next) });
      if (result.dropped) return;
      if (result.denied) return void toast.error(result.message ?? `You can't change ${LABEL}.`);
      if (result.localOnly) toast.message(`${LABEL} saved in this browser only (Supabase unavailable).`);
      else toast.success(`${LABEL} saved`);
    } catch {
      toast.error(`Couldn't save ${LABEL}.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section id="setup-complaints" data-testid="complaints-card">
      <Panel title={LABEL} headingLevel={2}>
        <Switch checked={on} onChange={(next) => { if (!saving) void change(next); }} disabled={saving} label={LABEL}
          hint="Off until you switch it on. Log customer complaints and returns against the customer, job, invoice and delivery note, raise an NCR, and reply from Tolra. Admin and office use it; only an admin switches it." />
      </Panel>
    </section>
  );
}
