"use client";

// The verified office document starts with every tile visible. Native controls can preview changes
// before hydration. Only an explicit Apply after fresh browser verification can change company settings.
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { DASHBOARD_TILES } from "@/lib/dashboard-tiles";
import { saveOrgSettings, useConfirmedCompanyNavigation, useOrgSettings } from "@/lib/org-settings";
import type { OpeningCounts } from "@/lib/server/dashboard-opening";
import { useUser } from "@/lib/use-user";

const tiles = DASHBOARD_TILES.filter((tile) => tile.roles.includes("office"));

export function OpeningSettings({ counts, loading }: { counts: OpeningCounts; loading: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const [finished, setFinished] = useState(false);
  // Keep an open picker through hydration. Once closed, the ordinary dashboard picker owns all edits.
  useLayoutEffect(() => {
    if (!loading && (!panel.current?.showPopover || !panel.current.matches(":popover-open"))) setFinished(true);
  }, [loading]);
  if (finished) return null;
  return (
    <div ref={panel} id="opening-settings" popover="auto" aria-label="Dashboard settings" role="dialog"
      onToggle={(event) => {
        if (!event.currentTarget.matches(":popover-open")) {
          event.currentTarget.querySelector("form")?.reset();
          if (!loading) setFinished(true);
        }
      }}
      className="hidden [font-family:system-ui,sans-serif] [&_*]:[font-family:inherit] [&:popover-open]:block fixed inset-auto right-4 top-16 m-0 max-h-[80dvh] w-72 max-w-[90vw] overflow-auto rounded-xl border border-line bg-surface p-4 text-sm text-ink shadow-lg">
      <style>{`
        div:has(> #opening-settings:popover-open [name="rfqs-to-quote"]:not(:checked)) [data-opening-tiles] > :nth-child(1),
        div:has(> #opening-settings:popover-open [name="open-jobs"]:not(:checked)) [data-opening-tiles] > :nth-child(2),
        div:has(> #opening-settings:popover-open [name="open-quotes"]:not(:checked)) [data-opening-tiles] > :nth-child(3),
        div:has(> #opening-settings:popover-open [name="quote-outcomes"]:not(:checked)) [data-opening-tiles] + section { display: none }
      `}</style>
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Dashboard columns</h2>
        <button type="button" popoverTarget="opening-settings" popoverTargetAction="hide" className="p-2">Close</button>
      </div>
      <p className="mb-2 text-xs text-muted-foreground">Changes apply to everyone in this company.</p>
      <form autoComplete="off">
        {tiles.map(({ key, label }) => (
          <label key={key} className="flex min-h-10 cursor-pointer items-center gap-3">
            <input type="checkbox" name={key} defaultChecked className="size-4" />
            {label}
          </label>
        ))}
        <div className="mt-3 flex items-center justify-between gap-3">
          <button type="reset" className="p-2">Reset</button>
          {loading ? <span role="status">Checking access…</span> : <ApplySelection counts={counts} />}
        </div>
      </form>
    </div>
  );
}

function ApplySelection({ counts }: { counts: OpeningCounts }) {
  const { user, profile, session, activeRole, loading, error } = useUser();
  const confirmed = useConfirmedCompanyNavigation();
  const settings = useOrgSettings();
  if (loading || !settings.loaded) return <span role="status">Checking access…</span>;
  if (error || settings.localOnly || confirmed?.userId !== counts.userId || confirmed.organizationId !== counts.orgId
      || user?.id !== counts.userId || !profile?.active || profile.organization_id !== counts.orgId
      || session?.user_id !== counts.userId || session.organization_id !== counts.orgId || session.support || session.read_only
      || session.platform_admin || session.needs_choice || session.secondary_role || session.hidden_sections.length
      || session.role !== "office" || activeRole !== "office" || settings.hiddenColumns.dashboard?.length) {
    return <span role="status">Reopen the menu to see current settings.</span>;
  }
  return (
    <button type="button" className="rounded-lg bg-brand px-4 py-2 font-semibold text-brand-ink" onClick={async (event) => {
      const button = event.currentTarget;
      if (!button.form) return;
      const selected = new FormData(button.form);
      const dashboard = tiles.filter(({ key }) => !selected.has(key)).map(({ key }) => key);
      button.closest<HTMLElement>("[popover]")?.hidePopover();
      const result = await saveOrgSettings({ hiddenColumns: { dashboard } });
      if (result.denied || result.dropped) toast.error(result.message ?? "Dashboard settings were not saved.");
      else if (result.localOnly) toast.message("Saved in this browser only (Supabase unavailable).");
    }}>Apply</button>
  );
}
