import { SETUP_STEPS, type SetupProgress, type SetupStep } from "@/lib/company-setup/progress";

/** What the set-up checklist shows: steps still to check, steps already checked (collapsed), the count, and whether all are done. */
export function setupSplit(progress: SetupProgress) {
  const done = SETUP_STEPS.filter((step) => progress[step.id] === true);
  const open = SETUP_STEPS.filter((step) => progress[step.id] !== true);
  return { done, open, count: done.length, total: SETUP_STEPS.length, complete: done.length === SETUP_STEPS.length };
}

/** The confirmation after a save that went through: ticking says "Step done", unticking says the step is open again. Never used for a failed save. */
export function savedMessage(step: SetupStep, completed: boolean, complete: boolean): string {
  const label = SETUP_STEPS.find((s) => s.id === step)?.label ?? "";
  if (!completed) return `${label} is open again.`;
  return complete ? "Company setup review complete." : `Step done: ${label}.`;
}
