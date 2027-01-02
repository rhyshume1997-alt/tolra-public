"use client";

// The verified office document starts with every tile visible. Native controls can preview changes
// before hydration. Only an explicit Apply after fresh browser verification can change company settings.
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { DASHBOARD_TILES } from "@/lib/dashboard-tiles";
import { loadOrgSettings, saveOrgSettings, useConfirmedCompanyNavigation, useOrgSettings } from "@/lib/org-settings";
import type { OpeningCounts } from "@/lib/server/dashboard-opening";
import { useUser } from "@/lib/use-user";

const tiles = DASHBOARD_TILES.filter((tile) => tile.roles.includes("office"));

// Static code only. No user data is interpolated into executable markup. The independent, same-origin
// check starts before React. On failure the ordinary signed-in picker takes over without enabling this one.
const verifyColumns = `(() => {
  const button = document.currentScript?.previousElementSibling;
  if (!button?.form) return;
  const form = button.form;
  const url = "/dashboard/columns";
  const matches = scope => scope && scope.userId === button.dataset.user && scope.orgId === button.dataset.org;
  // A stalled preload can hold every fetch for the same URL. Only on timeout,
  // issue one independent GET. Never replay a refusal or a write.
  async function verify(recovery = false) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), recovery ? 3000 : 1500);
    try {
      const response = await fetch(recovery ? url + "?recheck=1" : url, {
        credentials: "same-origin", redirect: "error", priority: "high", signal: controller.signal
      });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      if (!recovery && controller.signal.aborted && button.isConnected) return verify(true);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  verify()
    .then(scope => {
      if (!button.isConnected) return;
      if (!matches(scope)) {
        button.textContent = "Waiting for dashboard…";
        return;
      }
      button.onclick = async () => {
        if (!button.isConnected || button.disabled) return;
        const dashboard = Array.from(form.querySelectorAll('input[type=checkbox]:not(:checked)'), el => el.name);
        if (!dashboard.length) return form.closest("[popover]").hidePopover();
        button.disabled = true;
        button.textContent = "Saving…";
        const fields = form.querySelectorAll("input, button");
        fields.forEach(el => el.disabled = true);
        try {
          const saved = await fetch(url, {
            method: "POST", credentials: "same-origin", redirect: "error",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ userId: scope.userId, orgId: scope.orgId, dashboard })
          });
          if (saved.status !== 204) throw new Error();
          button.textContent = "Saved";
          performance.mark("dashboard-columns-saved");
          window.dispatchEvent(new Event("dashboard-columns-saved"));
        } catch {
          button.textContent = "Not saved. Reopen the menu.";
          window.dispatchEvent(new Event("dashboard-columns-failed"));
        } finally {
          fields.forEach(el => { if (el !== button) el.disabled = false; });
        }
      };
      button.textContent = "Apply";
      button.disabled = false;
      performance.mark("dashboard-columns-verified");
    }).catch(() => {});
})();`;

export function OpeningSettings({ counts, loading }: { counts: OpeningCounts; loading: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const [finished, setFinished] = useState(false);
  useLayoutEffect(() => {
    // A save made as React mounts may finish after the browser has already read the old settings.
    const refresh = () => { void loadOrgSettings(true); };
    const failed = () => toast.error("Dashboard settings were not saved. Reopen the menu and try again.");
    window.addEventListener("dashboard-columns-saved", refresh);
    window.addEventListener("dashboard-columns-failed", failed);
    return () => {
      window.removeEventListener("dashboard-columns-saved", refresh);
      window.removeEventListener("dashboard-columns-failed", failed);
    };
  }, []);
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
          {loading ? <>
            <link rel="preload" as="fetch" href="/dashboard/columns" crossOrigin="anonymous" fetchPriority="high" />
            <button type="button" data-user={counts.userId} data-org={counts.orgId} disabled suppressHydrationWarning
              className="rounded-lg bg-brand px-4 py-2 font-semibold text-brand-ink disabled:bg-transparent disabled:text-ink">Checking access…</button>
            <script dangerouslySetInnerHTML={{ __html: verifyColumns }} />
          </> : <ApplySelection counts={counts} />}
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
