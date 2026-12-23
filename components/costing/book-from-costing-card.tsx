"use client";

/**
 * The Settings card "Book from the quote's costing": the admin-only switch (OFF by default; marker book-from-costing:on in the company's
 * hidden_nav, lib/costing/book-from-costing-switch.ts, saved through saveOrgSettings exactly as the ISO and Inbox cards do). No database
 * change from the card. Inputs: the cached company settings and the signed-in role. Outputs: a hidden_nav save with a toast; a refused save
 * leaves the switch as it was. Renders nothing for any role but admin.
 * Must not change: the marker text, the off-by-default rule, "every other hidden_nav entry is kept" (nextBookFromCostingHiddenNav). Switching
 * it on never prices, books or sends anything: it keeps the setup and cycle times when a part is priced and starts the Book job hours from
 * them; the person can change every figure.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CalendarClock } from "lucide-react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { bookFromCostingEnabled, canSwitchBookFromCosting, nextBookFromCostingHiddenNav } from "@/lib/costing/book-from-costing-switch";
import { databaseHas197 } from "@/lib/db-features";
import { getOrgSettingsSnapshot, saveOrgSettings, useOrgSettings } from "@/lib/org-settings";
import { useUser } from "@/lib/use-user";

const LABEL = "Book from the quote's costing";

export function BookFromCostingCard() {
  const settings = useOrgSettings();
  const { activeRole } = useUser();
  const [saving, setSaving] = useState(false);
  // Shown only once the database says 197 is missing (databaseHas197 answers true for anything but a missing column).
  const [missing197, setMissing197] = useState(false);
  useEffect(() => {
    let live = true;
    void databaseHas197().then((has) => { if (live) setMissing197(!has); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  if (!canSwitchBookFromCosting(activeRole)) return null;
  const on = bookFromCostingEnabled(settings.hiddenNav);

  async function change(next: boolean) {
    setSaving(true);
    try {
      const result = await saveOrgSettings({ hiddenNav: nextBookFromCostingHiddenNav(getOrgSettingsSnapshot().hiddenNav, next) });
      if (result.dropped) return;
      if (result.denied) return void toast.error(result.message ?? `You can't change ${LABEL}.`);
      if (result.localOnly) toast.message(`${LABEL} saved in this browser only (Supabase unavailable).`);
      else toast.success(next ? `${LABEL} switched on` : `${LABEL} switched off`);
    } catch {
      toast.error(`Couldn't save ${LABEL}.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card data-testid="book-from-costing-card">
      <CardHeader><CardTitle className="flex items-center gap-2"><CalendarClock className="size-5 text-brand-accent" /> {LABEL}</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-slate-600 dark:text-slate-300">
          Off until you switch it on. When on, &quot;Price this part&quot; keeps the setup and cycle times with the quote line, and booking a job on the
          Machine Schedule starts its hours from them (setup + cycle × quantity). You can change the hours before you book. Prices never change.
          Admin only.
        </p>
        {missing197 ? <p className="text-xs text-slate-500" data-testid="costing-update-197-note">Needs database update 197. Until it is applied, nothing is kept and the Book job box behaves as today.</p> : null}
        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <span className="font-medium text-slate-800">{LABEL}</span>
          <button type="button" role="switch" aria-checked={on} aria-label={LABEL} disabled={saving} onClick={() => { if (!saving) void change(!on); }}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-none transition disabled:cursor-not-allowed disabled:opacity-60 ${on ? "bg-brand" : "bg-slate-300"}`}>
            <span className={`inline-block size-5 rounded-none bg-white shadow transition ${on ? "translate-x-5" : "translate-x-0.5"}`} />
          </button>
        </div>
      </CardContent>
    </Card>
  );
}
