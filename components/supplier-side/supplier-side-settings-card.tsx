"use client";

/**
 * Settings card "Supplier and quality" (Track F, docs/plans/SUPPLIER_SIDE.md): admin-only switches, all OFF by default, one per screen
 * (lib/supplier-side/switches.ts). No database change from the card: each switch adds or removes its marker in the company's
 * organization_settings.hidden_nav through saveOrgSettings, exactly as the Job reports card does (nextHiddenNav keeps every other entry).
 *
 * Inputs: the cached company settings (useOrgSettings) and the signed-in role. Outputs: a hidden_nav save; a refused save shows an error toast
 * and the switch stays as it was.
 * Must not change: the marker texts (owned by lib/supplier-side/switches.ts and checked by the SQL proposals), or the off-by-default rule.
 */
import { useState } from "react";
import { toast } from "sonner";
import { Truck } from "lucide-react";

import { nextHiddenNav } from "@/components/jobs/jobs-reports-settings-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getOrgSettingsSnapshot, saveOrgSettings, useOrgSettings } from "@/lib/org-settings";
import { SUPPLIER_SIDE_SWITCHES, canSwitchSupplierSide, supplierSideSwitchChange, switchOn } from "@/lib/supplier-side/switches";
import { useUser } from "@/lib/use-user";

export function SupplierSideSettingsCard() {
  const settings = useOrgSettings();
  const { activeRole } = useUser();
  const [saving, setSaving] = useState(false);
  if (!canSwitchSupplierSide(activeRole)) return null;

  async function change(label: string, marker: string, on: boolean) {
    setSaving(true);
    try {
      const result = await saveOrgSettings({ hiddenNav: nextHiddenNav(getOrgSettingsSnapshot().hiddenNav, supplierSideSwitchChange(marker, on)) });
      if (result.dropped) return;
      if (result.denied) return void toast.error(result.message ?? `You can't change ${label.toLowerCase()}.`);
      if (result.localOnly) toast.message(`${label} saved in this browser only (Supabase unavailable).`);
      else toast.success(`${label} ${on ? "switched on" : "switched off"}`);
    } catch {
      toast.error(`Couldn't save ${label.toLowerCase()}.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card data-testid="supplier-side-settings">
      <CardHeader><CardTitle className="flex items-center gap-2"><Truck className="size-5 text-brand-accent" /> Supplier and quality</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-slate-600 dark:text-slate-300">All are off until you switch them on. They are for admin and office. A person confirms every step: nothing is paid, sent or posted to Xero by these.</p>
        {SUPPLIER_SIDE_SWITCHES.map((row) => {
          const on = switchOn(settings.hiddenNav, row.marker);
          return (
            <div key={row.marker} className="flex items-center justify-between gap-3 rounded-lg border p-3">
              <span><span className="block font-medium text-slate-800 dark:text-slate-100">{row.label}</span><span className="block text-slate-600 dark:text-slate-300">{row.help}</span></span>
              <button type="button" role="switch" aria-checked={on} aria-label={row.label} disabled={saving} onClick={() => { if (!saving) void change(row.label, row.marker, !on); }}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-none transition disabled:cursor-not-allowed disabled:opacity-60 ${on ? "bg-brand" : "bg-slate-300"}`}>
                <span className={`inline-block size-5 rounded-none bg-white shadow transition ${on ? "translate-x-5" : "translate-x-0.5"}`} />
              </button>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
