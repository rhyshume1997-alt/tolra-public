"use client";

// Carry this document's verified figures through hydration only. Never persist them or use them for another person or view.
import { createContext, useContext, useEffect, useState } from "react";
import { QuoteOutcomesPanel } from "@/components/dashboard-charts";
import { StatTile } from "@/components/stat-tile";
import type { OpeningCounts } from "@/lib/server/dashboard-opening";

export const OpeningContext = createContext<{ counts: OpeningCounts; consume: () => void } | null>(null);

export function useOpeningCounts() {
  const opening = useContext(OpeningContext);
  const [initial] = useState(opening?.counts);
  useEffect(() => { opening?.consume(); }, [opening]);
  return initial;
}

// Native links work before hydration and never start route prefetches during browser authentication.
function OpeningLink({ href, children }: { href?: string; children: React.ReactNode }) {
  return href ? <a href={href} className="block h-full rounded-xl focus-visible:ring-3 focus-visible:ring-brand-accent/30">{children}</a> : children;
}

export function OpeningTiles({ counts, showSettings = false }: { counts: OpeningCounts; showSettings?: boolean }) {
  return (
    // Paint the temporary document with local fonts. The full dashboard applies its own company theme.
    <section aria-label="Dashboard" data-dashboard-opening="" className="space-y-5 [font-family:system-ui,sans-serif] [&_*]:[font-family:inherit]">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold text-ink">Dashboard</h1>
        {showSettings && counts.canPick && <button type="button" popoverTarget="opening-settings" aria-haspopup="dialog"
          className="hidden min-h-9 items-center rounded-lg border border-line bg-surface px-3 text-sm font-medium supports-[selector(:popover-open)]:inline-flex">Columns</button>}
      </div>
      <div data-opening-tiles="" className="space-y-4 sm:grid sm:gap-4 sm:space-y-0 sm:grid-cols-3">
        <OpeningLink href={counts.links?.includes("/rfq") ? "/rfq" : undefined}><StatTile label="RFQs to quote" value={counts.rfqs} sub="Outstanding: no quote yet" tone={counts.rfqs ? "warn" : "neutral"} /></OpeningLink>
        <OpeningLink href={counts.links?.includes("/jobs") ? "/jobs" : undefined}><StatTile label="Open jobs" value={counts.jobs} sub="Not started, running or waiting" /></OpeningLink>
        <OpeningLink href={counts.links?.includes("/quotes") ? "/quotes" : undefined}><StatTile label="Open quotes" value={counts.quotes} sub="Sent, awaiting reply" /></OpeningLink>
      </div>
      {counts.quotes90 && <QuoteOutcomesPanel quotes90={counts.quotes90} />}
    </section>
  );
}
