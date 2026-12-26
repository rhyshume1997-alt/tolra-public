"use client";

// Carry this document's three counts through hydration only. Never persist them or use them for another person or view.
import { createContext, useContext, useEffect, useState } from "react";
import { StatTile } from "@/components/stat-tile";
import type { OpeningCounts } from "@/lib/server/dashboard-opening";

export const OpeningContext = createContext<{ counts: OpeningCounts; consume: () => void } | null>(null);

export function useOpeningCounts() {
  const opening = useContext(OpeningContext);
  const [initial] = useState(opening?.counts);
  useEffect(() => { opening?.consume(); }, [opening]);
  return initial;
}

export function OpeningTiles({ counts }: { counts: OpeningCounts }) {
  return (
    <section aria-label="Dashboard" data-dashboard-opening="" className="space-y-5">
      <h1 className="text-2xl font-semibold text-ink">Dashboard</h1>
      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile label="RFQs to quote" value={counts.rfqs} sub="Outstanding: no quote yet" tone={counts.rfqs ? "warn" : "neutral"} />
        <StatTile label="Open jobs" value={counts.jobs} sub="Not started, running or waiting" />
        <StatTile label="Open quotes" value={counts.quotes} sub="Sent, awaiting reply" />
      </div>
    </section>
  );
}
