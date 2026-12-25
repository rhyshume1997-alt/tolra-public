"use client";

/**
 * BOUNDARY (module 2, Jobs): the "Batch / Cast Traceability" button on the Job Board toolbar.
 * Inputs: none (the role comes from useUser). Output: opens the read-only look-up (components/jobs/batch-traceability-dialog.tsx), whose code is
 * fetched in a spare moment, or when it is first opened.
 * Must not change: nothing for workshop, viewer, demo mode or an unconfigured Supabase.
 */
import { useState } from "react";

import { dialogOnDemand, useWarm } from "@/components/ui/on-demand";
import { Button } from "@/components/ui/button";
import { DEMO_MODE } from "@/lib/demo";
import { canUseBatchTraceability } from "@/lib/jobs/batch-traceability-access";
import { isSupabaseConfigured } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

const BatchTraceabilityDialog = dialogOnDemand<{ open: boolean; onClose: () => void }>(
  () => import("@/components/jobs/batch-traceability-dialog").then((module) => module.BatchTraceabilityDialog), (props) => props.open,
);
const WARM = [BatchTraceabilityDialog];

export function BatchTraceabilityButton() {
  const { activeRole } = useUser();
  const [open, setOpen] = useState(false);
  const offered = canUseBatchTraceability(activeRole) && !DEMO_MODE && isSupabaseConfigured;
  useWarm(offered, WARM);
  if (!offered) return null;
  return (
    <>
      <Button type="button" variant="outline" data-testid="batch-trace-open" onClick={() => setOpen(true)}>Batch / Cast Traceability</Button>
      <BatchTraceabilityDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}
