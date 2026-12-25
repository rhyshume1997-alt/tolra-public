"use client";
/**
 * BOUNDARY (module 7, Shell: the company set-up card on Settings, User Management, Integrations and Data).
 * Inputs: the signed-in admin and company, the open page, the saved progress (lib/company-setup/progress). Outputs: the card, and a step ticked or
 * unticked. Must not change: only for an admin of this company who may write; the progress is read when one of those pages is open, not on the
 * others, and once for the four of them; until the answer is in there is no tick box and no count, as a company that has finished would see its
 * steps unticked. What is drawn meanwhile keeps the page under the card from moving, by the card's height last time on this device: a low one (a
 * finished company) leaves its empty room, a tall one the heading and introduction in that room, and none known the card with every step.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { HeldRoom, roomFor } from "@/components/ui/held-room";
import { ReadyLink } from "@/components/ui/ready-link";
import { needsFullDocumentLoad } from "@/lib/full-document-load";
import { usePathname } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";
import { viewOwner } from "@/lib/kept-view";
import { setupSplit, savedMessage } from "@/lib/company-setup/view";
import { SETUP_STEPS, readSetupProgress, writeSetupProgress, type SetupProgress, type SetupStep } from "@/lib/company-setup/progress";

/** The finished company's two lines are lower than this; the card with its heading and introduction is taller. */
const LOW_CARD_PX = 100;
const CHECKING = "Checking what has been reviewed...";

/** Once every step is ticked the card is hidden behind a single "Show setup steps" button; fewer ticks show the card as before. */
export function setupGuideView(count: number, total: number, showWhenComplete: boolean): "card" | "compact" {
  return total > 0 && count >= total && !showWhenComplete ? "compact" : "card";
}

export function CompanySetupGuide() {
  const { profile, activeRole, session } = useUser();
  const pathname = usePathname();
  const org = profile?.organization_id;
  const canManage = Boolean(org && activeRole === "admin" && session?.organization_id === org && session.support === false && session.read_only === false);
  const [loaded, setLoaded] = useState<{ org: string; progress: SetupProgress } | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmed, setConfirmed] = useState("");
  const [expanded, setExpanded] = useState(true);
  const [showWhenComplete, setShowWhenComplete] = useState(false);
  const visible = pathname === "/settings" || pathname === "/admin/users" || pathname === "/admin/integrations" || pathname === "/admin/data";
  useEffect(() => { setLoaded(null); setMessage(""); setConfirmed(""); }, [org, canManage]);
  const needed = visible && canManage && loaded?.org !== org;
  const owner = viewOwner(profile);
  /** The card's height last time; 0 when it is not known. */
  const lastHeight = useMemo(() => (needed ? roomFor(owner, "setup-guide", 0) : 0), [needed, owner]);
  useEffect(() => {
    if (!needed || !org || !supabase) return;
    let live = true;
    setMessage("");
    void readSetupProgress(supabase, org).then(progress => {
      if (live) setLoaded({ org, progress });
    }).catch(error => { if (live) setMessage(error.message); });
    return () => { live = false; };
  }, [org, needed]);
  if (!visible || !org || !canManage) return null;
  // Keeps the room the card had last time on this device, or that of the finished company's two lines, so the page under it doesn't move. A read
  // that failed shows the steps with its message, as before. The card folded up by hand is not measured: it opens again on the next visit.
  const waiting = loaded?.org !== org && !message;
  const inRoom = (part: ReactNode) => <HeldRoom place="setup-guide" usual={40} waiting={waiting} failed={loaded?.org !== org || !expanded} className="mb-6 print:hidden">{part}</HeldRoom>;
  if (waiting && lastHeight > 0 && lastHeight < LOW_CARD_PX) return inRoom(<div aria-hidden="true" data-testid="setup-loading" />);
  const progress = loaded?.org === org ? loaded.progress : {};
  const split = setupSplit(progress);
  const { count, open, done } = split;
  const view = loaded?.org === org ? setupGuideView(count, SETUP_STEPS.length, showWhenComplete) : "card";
  async function mark(step: SetupStep, completed: boolean) {
    if (!supabase || !org || saving || loaded?.org !== org) return;
    const company = org;
    setSaving(true); setMessage(""); setConfirmed("");
    try {
      await writeSetupProgress(supabase, company, step, completed);
      const next = { ...(loaded?.progress ?? {}), [step]: completed };
      setLoaded(current => current?.org === company ? { org: company, progress: { ...current.progress, [step]: completed } } : current);
      setConfirmed(savedMessage(step, completed, setupSplit(next).complete));
      if (!completed) setShowWhenComplete(false);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save setup progress."); }
    finally { setSaving(false); }
  }
  const status = <>
    {confirmed && <p role="status" data-testid="setup-confirmed" className="mt-2 text-sm font-medium text-green-800 dark:text-green-300">{confirmed}</p>}
    {message && <p role="alert" data-testid="setup-error" className="mt-2 text-sm text-amber-800 dark:text-amber-300">{message}</p>}
  </>;
  if (view === "compact") return inRoom(<div data-testid="setup-complete">
    <p className="text-sm text-slate-700 dark:text-slate-300">Company setup review complete.</p>
    {status}
    <button type="button" className="text-sm underline" onClick={() => setShowWhenComplete(true)}>Show set-up steps</button>
  </div>);
  const check = (step: typeof SETUP_STEPS[number]) => waiting ? <p className="mt-2 truncate text-sm">{CHECKING}</p> : <label className="mt-2 flex gap-2 text-sm"><input type="checkbox" checked={Boolean(progress[step.id])} disabled={saving || loaded?.org !== org} onChange={e => void mark(step.id, e.target.checked)} />I have checked this</label>;
  return inRoom(<>{waiting && <p role="status" className="sr-only">{CHECKING}</p>}<section aria-label="Company setup" aria-busy={waiting || undefined} className="rounded-lg border border-blue-200 bg-white p-4 print:hidden dark:border-blue-900 dark:bg-slate-900">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Set up your company{loaded?.org === org ? ` — ${count} of ${SETUP_STEPS.length} reviewed` : waiting ? ` — … of ${SETUP_STEPS.length} reviewed` : null}</h2><button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show set-up steps"}</button>{count >= SETUP_STEPS.length ? <button type="button" onClick={() => setShowWhenComplete(false)}>Hide set-up steps</button> : null}</div>
    {status}
    {expanded && <><p className="mt-2 text-sm">Start with your own details. No sample customers, jobs or invoices are added. Follow these steps, then tick each one when you have checked it. Optional connections can stay off.</p>
      {!(waiting && lastHeight) && <ol className="mt-3 grid gap-3 md:grid-cols-3">{open.map((step) => <li key={step.id} className="rounded border p-3">{needsFullDocumentLoad(step.href) ? <a href={step.href} className="font-semibold underline">{SETUP_STEPS.indexOf(step) + 1}. {step.label}</a> : <ReadyLink href={step.href} className="font-semibold underline">{SETUP_STEPS.indexOf(step) + 1}. {step.label}</ReadyLink>}<p className="mt-1 text-sm">{step.hint}</p>{check(step)}</li>)}</ol>}
      {done.length > 0 && <details className="mt-3 text-sm" data-testid="setup-done-steps" open={view === "card" && open.length === 0}><summary className="cursor-pointer font-medium">Done ({done.length})</summary>
        <ul className="mt-2 space-y-1">{done.map((step) => <li key={step.id} className="flex flex-wrap items-center gap-2"><span>{SETUP_STEPS.indexOf(step) + 1}. {step.label}</span><label className="flex gap-2 text-sm"><input type="checkbox" checked disabled={saving} onChange={e => void mark(step.id, e.target.checked)} />I have checked this</label></li>)}</ul></details>}</>}
  </section></>);
}
