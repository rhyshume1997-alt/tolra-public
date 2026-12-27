"use client";
// Keep navigation user-initiated so protected links do not trigger competing session reads at startup.
import { useEffect, useState } from "react";
import Link from "next/link";
import { needsFullDocumentLoad } from "@/lib/full-document-load";
import { usePathname } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";
import { setupSplit, savedMessage } from "@/lib/company-setup/view";
import { SETUP_STEPS, readSetupProgress, writeSetupProgress, type SetupProgress, type SetupStep } from "@/lib/company-setup/progress";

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
  useEffect(() => {
    let live = true;
    setLoaded(null); setMessage(""); setConfirmed("");
    if (org && canManage && supabase) void readSetupProgress(supabase, org).then(progress => {
      if (live) setLoaded({ org, progress });
    }).catch(error => { if (live) setMessage(error.message); });
    return () => { live = false; };
  }, [org, canManage]);
  const visible = pathname === "/settings" || pathname === "/admin/users" || pathname === "/admin/integrations" || pathname === "/admin/data";
  if (!visible || !org || !canManage) return null;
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
  if (view === "compact") return <div className="mb-6 print:hidden" data-testid="setup-complete">
    <p className="text-sm text-slate-700 dark:text-slate-300">Company setup review complete.</p>
    {status}
    <button type="button" className="text-sm underline" onClick={() => setShowWhenComplete(true)}>Show set-up steps</button>
  </div>;
  const check = (step: typeof SETUP_STEPS[number]) => <label className="mt-2 flex gap-2 text-sm"><input type="checkbox" checked={Boolean(progress[step.id])} disabled={saving || loaded?.org !== org} onChange={e => void mark(step.id, e.target.checked)} />I have checked this</label>;
  return <section aria-label="Company setup" className="mb-6 rounded-lg border border-blue-200 bg-white p-4 print:hidden dark:border-blue-900 dark:bg-slate-900">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Set up your company — {count} of {SETUP_STEPS.length} reviewed</h2><button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show set-up steps"}</button>{count >= SETUP_STEPS.length ? <button type="button" onClick={() => setShowWhenComplete(false)}>Hide set-up steps</button> : null}</div>
    {status}
    {expanded && <><p className="mt-2 text-sm">Start with your own details. No sample customers, jobs or invoices are added. Follow these steps, then tick each one when you have checked it. Optional connections can stay off.</p>
      <ol className="mt-3 grid gap-3 md:grid-cols-3">{open.map((step) => <li key={step.id} className="rounded border p-3">{needsFullDocumentLoad(step.href) ? <a href={step.href} className="font-semibold underline">{SETUP_STEPS.indexOf(step) + 1}. {step.label}</a> : <Link prefetch={false} href={step.href} className="font-semibold underline">{SETUP_STEPS.indexOf(step) + 1}. {step.label}</Link>}<p className="mt-1 text-sm">{step.hint}</p>{check(step)}</li>)}</ol>
      {done.length > 0 && <details className="mt-3 text-sm" data-testid="setup-done-steps" open={view === "card" && open.length === 0}><summary className="cursor-pointer font-medium">Done ({done.length})</summary>
        <ul className="mt-2 space-y-1">{done.map((step) => <li key={step.id} className="flex flex-wrap items-center gap-2"><span>{SETUP_STEPS.indexOf(step) + 1}. {step.label}</span><label className="flex gap-2 text-sm"><input type="checkbox" checked disabled={saving} onChange={e => void mark(step.id, e.target.checked)} />I have checked this</label></li>)}</ul></details>}</>}
  </section>;
}
