"use client";

/**
 * BOUNDARY (module 7, shared list bulk action): "Archive selected" / "Restore selected" for a list toolbar's `actions` slot.
 * Inputs: the ticked records with their phase, manual state and what the age rule alone would do; useArchive's `setMany`, `canManage` and `fresh`;
 * the page's saving flag. Outputs: after asking first, one `setMany` call, then `onConfirmed` with the records the database confirmed.
 * Must not change:
 * - nothing is deleted, and nothing is saved before the person confirms; only admin and office see it (`canManage`).
 * - nothing can be archived or restored until this visit's archive settings are read (`fresh`): Restore chooses by them.
 * - only confirmed records are handed back to be unticked and counted as done; failed ones are named and stay ticked.
 * - the records are fixed when the dialog opens: they leave the list (and the ticks) while the run is still going.
 * Keep it mounted while nothing is ticked: a page that removes it part way through a run loses the dialog (the result then shows as a toast).
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { type ArchiveChange, type ArchiveManyProgress, type ManualState, type Phase, restoreChoice, type SetArchiveMany } from "@/lib/archive";
import { friendlyError } from "@/lib/friendly-error";
import { useSaving } from "@/lib/use-saving";

export type ArchiveSelectedRecord = {
  /** The database id. A record without one can't be archived, so it is left out and said so. */
  id: string | null | undefined;
  /** What the person knows it by, e.g. "INV-0012". */
  label: string;
  phase: Phase;
  manual: ManualState | undefined;
  /** ageArchives(...) from lib/archive: the age rule alone would archive it. False for customers (no age rule). */
  ageArchived: boolean;
  /** The page's own tick key when it isn't the id (e.g. the invoice reference). */
  tickKey?: string;
};

export type ArchiveSelectedProps = {
  /** The ticked records only, in the order the list shows them: the dialog names the first of them. */
  records: readonly ArchiveSelectedRecord[];
  noun: { one: string; many: string };
  canManage: boolean;
  setMany: SetArchiveMany;
  /** useArchive's `fresh`: false while its settings are still being read, or couldn't be. */
  fresh: boolean;
  /** Another save is running on the page, or the rows shown aren't the fresh ones yet. */
  disabled?: boolean;
  /** The confirmed records, by id and by the page's tick key (the id when no tickKey was given), in the same order. */
  onConfirmed: (ids: string[], tickKeys: string[]) => void;
  /** Where archived records are found on this page. */
  archivedPlace?: string;
  /** Said in the dialog, and beside the button when nothing ticked can be archived: ticked records the page itself left out of `records`, and why. */
  leftOutNote?: string;
  /** Extra classes on the toolbar buttons, as ListToolbar's buttonClassName. */
  buttonClassName?: string;
};

type Action = "archive" | "restore";
type Target = { id: string; label: string; tickKey: string; state: ArchiveChange["state"] };
export type ArchivePlan = { archive: Target[]; restore: Target[]; withoutId: number };

/** Splits the ticked records: what Archive would do, what Restore would do, and how many have no id. A repeated id counts once. */
export function archivePlan(records: readonly ArchiveSelectedRecord[]): ArchivePlan {
  const plan: ArchivePlan = { archive: [], restore: [], withoutId: 0 };
  const seen = new Set<string>();
  for (const record of records) {
    if (!record.id?.trim()) { plan.withoutId += 1; continue; }
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    const target = { id: record.id, label: record.label, tickKey: record.tickKey ?? record.id };
    if (record.phase === "archived") plan.restore.push({ ...target, state: restoreChoice(record) });
    else plan.archive.push({ ...target, state: "archived" });
  }
  return plan;
}

export const LABELS_SHOWN = 8;
/** "INV-1, INV-2 and 4 more". */
export function labelList(labels: readonly string[], shown = LABELS_SHOWN): string {
  const more = labels.length - shown;
  return more > 0 ? `${labels.slice(0, shown).join(", ")} and ${more} more` : labels.join(", ");
}

/** labelList with each label kept in one piece: a phone would otherwise split "INV-1131" at its hyphen. Only one wider than the dialog breaks. */
function Labels({ targets }: { targets: readonly { id: string; label: string }[] }) {
  const more = targets.length - LABELS_SHOWN;
  return (
    <>
      {targets.slice(0, LABELS_SHOWN).map((target, i) => <Fragment key={target.id}>{i ? ", " : ""}<span className="inline-block max-w-full break-words">{target.label}</span></Fragment>)}
      {more > 0 ? ` and ${more} more` : ""}
    </>
  );
}

const WORDS = { archive: { verb: "Archive", doing: "Archiving", done: "archived" }, restore: { verb: "Restore", doing: "Restoring", done: "restored" } } as const;
type Open = { action: Action; targets: Target[]; withoutId: number; leftOutNote?: string };
type Outcome = { confirmed: number; failed: Target[]; reason: string };

export function ArchiveSelected({ records, noun, canManage, setMany, fresh, disabled: busy = false, onConfirmed, archivedPlace = "Show > Archived", leftOutNote, buttonClassName = "" }: ArchiveSelectedProps) {
  const [open, setOpen] = useState<Open | null>(null);
  const [progress, setProgress] = useState<ArchiveManyProgress | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { saving: running, run } = useSaving();
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // The answer can come long after the click: it goes to the page as it is now.
  const confirmedTo = useRef(onConfirmed);
  useEffect(() => { confirmedTo.current = onConfirmed; });

  if (!canManage) return null;

  const disabled = busy || !fresh;
  const notFresh = fresh ? undefined : "The archive settings haven't loaded, so this can't be used yet";
  const plan = archivePlan(records);
  const count = (n: number) => `${n} ${n === 1 ? noun.one : noun.many}`;
  const ask = (action: Action) => { setOutcome(null); setProgress(null); setOpen({ action, targets: plan[action], withoutId: plan.withoutId, leftOutNote }); };
  const close = () => { if (!running) setOpen(null); };

  const confirm = () => run(async () => {
    if (!open || outcome) return;
    const { action, targets } = open;
    let saved = new Set<string>();
    let error: unknown = null;
    setProgress({ done: 0, total: targets.length });
    try {
      const result = await setMany(targets.map(({ id, state }) => ({ id, state })), setProgress);
      saved = new Set(result.confirmed);
      error = result.firstError;
    } catch (err) {
      error = err;
    }
    const confirmed = targets.filter((target) => saved.has(target.id));
    const failed = targets.filter((target) => !saved.has(target.id));
    if (confirmed.length) confirmedTo.current(confirmed.map((target) => target.id), confirmed.map((target) => target.tickKey));
    const { done } = WORDS[action];
    if (!failed.length) {
      toast.success(action === "archive" ? `${count(confirmed.length)} archived. Nothing is deleted: see ${archivedPlace}.` : `${count(confirmed.length)} restored.`);
      setOpen(null);
      return;
    }
    const reason = friendlyError(error, "Couldn't change the archive state.");
    if (mounted.current) setOutcome({ confirmed: confirmed.length, failed, reason });
    else toast.error(`${count(confirmed.length)} ${done}. ${count(failed.length)} not ${done}: ${labelList(failed.map((target) => target.label))}. ${reason}`);
  });

  const nothingToDo = !plan.archive.length && !plan.restore.length;
  const words = WORDS[open?.action ?? "archive"];
  const left = open?.withoutId ?? 0;
  return (
    <>
      {plan.archive.length || nothingToDo ? <Button variant="outline" className={buttonClassName} disabled={disabled || running || nothingToDo} title={notFresh} onClick={() => ask("archive")}>{`Archive selected${plan.archive.length ? ` (${plan.archive.length})` : ""}`}</Button> : null}
      {plan.restore.length ? <Button variant="outline" className={buttonClassName} disabled={disabled || running} title={notFresh} onClick={() => ask("restore")}>{`Restore selected (${plan.restore.length})`}</Button> : null}
      {nothingToDo && plan.withoutId ? <span className="text-sm">{`The ${count(plan.withoutId)} ticked can't be archived: not saved as ${plan.withoutId === 1 ? "a record" : "records"} yet.`}</span> : null}
      {nothingToDo && leftOutNote ? <span className="text-sm">{leftOutNote}</span> : null}
      <Dialog open={Boolean(open)} onOpenChange={(next) => { if (!next) close(); }}>
        {open ? (
          <DialogContent hideClose={running}>
            <DialogHeader>
              <DialogTitle>{outcome ? `${outcome.confirmed} of ${count(open.targets.length)} ${words.done}` : `${words.verb} ${count(open.targets.length)}?`}</DialogTitle>
              <DialogDescription asChild>
                <div className="grid gap-2">
                  {outcome ? <p role="alert">{outcome.reason}</p>
                    : open.action === "archive" ? <p>{`Nothing is deleted. Archived ${noun.many} leave the normal list and are found under ${archivedPlace}, where they can be restored.`}</p>
                      : <p>{`Restored ${noun.many} leave the archive and go back to the normal list.`}</p>}
                  {left && !outcome ? <p>{`${count(left)} ticked ${left === 1 ? "isn't" : "aren't"} saved as ${left === 1 ? "a record" : "records"} yet, so ${left === 1 ? "it is" : "they are"} left out.`}</p> : null}
                  {open.leftOutNote && !outcome ? <p>{open.leftOutNote}</p> : null}
                </div>
              </DialogDescription>
            </DialogHeader>
            {outcome
              ? <p className="text-sm" data-testid="archive-failed">{`Not ${words.done}: `}<Labels targets={outcome.failed} />{`. ${outcome.failed.length === 1 ? "It is" : "They are"} still ticked, so you can try again.`}</p>
              : <p className="text-sm" data-testid="archive-labels"><Labels targets={open.targets} /></p>}
            {running && progress ? (
              <div className="grid gap-1 text-sm">
                <progress className="h-2 w-full accent-[var(--brand)]" aria-label={`${words.doing} ${noun.many}`} max={progress.total} value={progress.done} />
                <span>{`${words.doing} ${progress.done} of ${progress.total}. Keep this tab open until it finishes.`}</span>
              </div>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              {outcome ? <Button variant="outline" onClick={close}>Close</Button> : (
                <>
                  <Button variant="outline" disabled={running} onClick={close}>Cancel</Button>
                  <Button disabled={running || disabled} onClick={() => void confirm()}>{running ? `${words.doing}…` : `${words.verb} ${count(open.targets.length)}`}</Button>
                </>
              )}
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
