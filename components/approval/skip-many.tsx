"use client";

/**
 * BOUNDARY (Approvals): ticking drafts on Needs Approval, and skipping or throwing away the ticked ones together.
 * Inputs: the drafts on screen, the ticked ids and whether a save is running. Outputs: the ids ticked, and the clicks on "Skip selected" and
 * "Throw away selected" (the page asks first, then saves with lib/approval-queue skipDrafts or throwAwayDrafts). Without `onThrowAway` that button isn't there. Must not change: nothing here sends, deletes or saves anything.
 */
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { SelectBox } from "@/components/ui/select-box";
import { cn } from "@/lib/utils";

/** With a draft ticked the bar stays in view just below the app's top bar (sticky top-0, h-16) while the long cards scroll, as on the Job Board. Its parent must be a plain block holding the cards too: in a grid row of its own it can't stick. */
export function SkipManyBar({ total, ticked, saving, onAll, onClear, onSkip, onThrowAway }: { total: number; ticked: number; saving: boolean; onAll: () => void; onClear: () => void; onSkip: () => void; onThrowAway?: () => void }) {
  return (
    <div role="toolbar" aria-label="Select drafts to skip or throw away" className={cn("-mx-2 flex flex-wrap items-center gap-2 p-2", ticked ? "sticky top-16 z-20 bg-brand text-brand-ink" : "text-slate-600 dark:text-slate-300")}>
      <Button variant="outline" disabled={ticked === total} onClick={onAll}>{`Select all ${total}`}</Button>
      <Button variant="outline" disabled={!ticked} onClick={onClear}>Clear selection</Button>
      <Button variant="outline" disabled={saving || !ticked} onClick={onSkip}>Skip selected</Button>
      {onThrowAway ? <Button variant="outline" disabled={saving || !ticked} onClick={onThrowAway}>Throw away selected</Button> : null}
      <span role="status" aria-live="polite" className="text-sm"><strong className="font-semibold">{ticked} selected</strong> of {total}</span>
    </div>
  );
}

/** One draft's card with its tick box beside it. The card keeps its place when the tick box comes or goes, so words being typed in it are never lost. */
export function TickedDraft({ tickable, label, checked, onChange, children }: { tickable: boolean; label: string; checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      {tickable ? <SelectBox aria-label={label} checked={checked} onChange={(event) => onChange(event.target.checked)} boxClassName="mt-4" /> : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
