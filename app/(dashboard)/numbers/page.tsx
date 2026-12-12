"use client";

/**
 * Numbers (admin only): three history questions the Overview does not answer. The calculations are lib/numbers; this page only reads
 * the rows and shows them. Each question reads its own tables, so one failed read costs that panel only, and a failed read is a dash
 * with "Couldn't load this." and a Retry, never 0. The rows are filtered in the database to the chosen London months and loaded page
 * by page (lib/fetch-all); the page never uses the service role, so the signed-in admin's company and RLS decide what comes back.
 */
import { NumbersRedesign } from "@/components/numbers/numbers-redesign";
import { useNumbersView } from "@/lib/use-numbers-view";

export default function NumbersPage() {
  const screen = useNumbersView();
  if (!screen.admin) return <p className="text-sm text-muted-foreground" role="status">Loading…</p>;
  return <NumbersRedesign {...screen} />;
}
