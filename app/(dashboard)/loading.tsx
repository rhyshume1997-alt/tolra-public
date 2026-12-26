"use client";

// Preserve the authorized opening figures while the dashboard route mounts. Other routes retain their skeleton.
import { useContext } from "react";
import { usePathname } from "next/navigation";
import { OpeningContext, OpeningTiles } from "@/components/dashboard/opening-counts";

export default function DashboardLoading() {
  const opening = useContext(OpeningContext);
  const path = usePathname();
  if (opening && path === "/dashboard") return <OpeningTiles counts={opening.counts} />;
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      <div className="h-8 w-56 animate-pulse rounded-md bg-slate-200 dark:bg-slate-800" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="h-24 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
        ))}
      </div>
      <div className="h-72 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
    </div>
  );
}
