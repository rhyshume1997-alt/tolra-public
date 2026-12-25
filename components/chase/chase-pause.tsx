"use client";

/**
 * BOUNDARY (module 7, shared chase-pause controls): invoice/customer chase-pause badges, hook, and pause/resume controls (migration 138).
 * Inputs: signed-in organization id, chase_pauses rows, and pause target (invoice or customer).
 * Outputs: active pause sets and pause/resume UI. Only the paused customers are read, never every customer. A copy per company is held
 * in memory for 60 seconds, so a page opened again shows its badges at once while the fresh read runs.
 * Must not change:
 * - admin/office pause rules and graceful no-op before migration 138 is applied.
 * - every open reads again; only a complete, successful read is saved; a failed read never empties badges already shown, and says so.
 * - the badges are for reading only: drafting and sending a chase check the pauses in the database themselves (lib/email/chase).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { PauseCircle, PlayCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fmtDate } from "@/lib/dates";
import { pauseActive } from "@/lib/email/chase/steps";
import { fetchAll } from "@/lib/fetch-all";
import { keptList, sincePersonHere } from "@/lib/kept-lists";
import { supabase } from "@/lib/supabase";
import { getCurrentOrganizationId } from "@/lib/supabase-business";
import { useUser } from "@/lib/use-user";

/**
 * Chasing paused (migration 138's chase_pauses): for one invoice or one customer, with a reason and an optional last day. While a pause is
 * in force the chase steps draft nothing for that invoice (or any invoice made out to that customer), and Approve and send refuses.
 * Resume removes the pause. Admin and office only (the database's rule); before 138 is applied nothing shows.
 */
export type PauseTarget = { kind: "invoice" | "customer"; id: string; name: string };
type PauseRow = { id: string; reason: string; paused_until: string | null; paused_at: string };
type PauseSets = { invoices: Set<string>; customers: Set<string> };

const NO_PAUSES: PauseSets = { invoices: new Set(), customers: new Set() };
const CHASE_PAUSE_CACHE_TTL_MS = 60_000;
/** `read`: the number of the read it came from, so an older read that answers late never replaces a newer one. */
const pauseCache = new Map<string, { orgId: string; read: number; storedAt: number; value: PauseSets }>();
keptList(() => pauseCache.clear());
let pauseReads = 0;

function readPauseCache(orgId: string | null | undefined, now = Date.now()): PauseSets | null {
  if (!orgId) return null;
  const entry = pauseCache.get(orgId);
  if (!entry || entry.orgId !== orgId || now - entry.storedAt > CHASE_PAUSE_CACHE_TTL_MS) {
    pauseCache.delete(orgId);
    return null;
  }
  return entry.value;
}

function savePauses(orgId: string | null, read: number, value: PauseSets): void {
  if (!orgId || (pauseCache.get(orgId)?.read ?? 0) > read) return;
  pauseCache.set(orgId, { orgId, read, storedAt: Date.now(), value });
}

const CHUNK = 100;
const chunks = <T,>(items: T[]) => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, i * CHUNK + CHUNK));

const todayUk = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const missing = (error: { code?: string } | null) => !!error && ["PGRST205", "42P01", "PGRST200"].includes(String(error.code ?? ""));

type Client = NonNullable<typeof supabase>;
type PauseAnswer = { status: "ready"; sets: PauseSets } | { status: "absent" } | { status: "failed"; sets: PauseSets | null };

/** Every pause in force. "absent": before 138. "failed": a read failed, and `sets` holds what was read before it (null: nothing). */
async function readPauses(client: Client): Promise<PauseAnswer> {
  try {
    // In pages: ended pauses are kept too, and one answer holds 1,000 rows at most.
    const { rows } = await fetchAll((from, to) => client.from("chase_pauses").select("id, invoice_id, customer_id, paused_until").order("id").range(from, to));
    const today = todayUk();
    const live = (rows as Array<{ invoice_id: string | null; customer_id: string | null; paused_until: string | null }>).filter((p) => pauseActive(p.paused_until, today));
    const sets: PauseSets = { invoices: new Set(live.map((p) => p.invoice_id).filter((v): v is string => !!v)), customers: new Set() };
    // A hundred ids at a time: a long id list would not fit in one address.
    for (const ids of chunks([...new Set(live.map((p) => p.customer_id).filter((v): v is string => !!v))])) {
      const { data: customers, error: customersError } = await client.from("customers").select("id, name").in("id", ids);
      if (customersError || !customers) return { status: "failed", sets };
      for (const c of customers as Array<{ id: string; name: string }>) sets.customers.add(c.name.trim().toLowerCase());
    }
    return { status: "ready", sets };
  } catch (error) {
    return missing(error as { code?: string } | null) ? { status: "absent" } : { status: "failed", sets: null };
  }
}

const PAUSES_TOAST = "chase-pauses";

/** The pauses in force for the caller's company: invoice ids and customer names (trimmed, lower case). Empty before 138. */
export function useChasePauses() {
  const { profile } = useUser();
  const orgId = profile?.organization_id ?? null;
  const [state, setState] = useState<PauseSets>(() => readPauseCache(orgId) ?? NO_PAUSES);
  // The open page: the newest read it has had an answer from, and whether it shows a complete list. Null once closed.
  const page = useRef<{ read: number; loaded: boolean } | null>(null);
  const reload = useCallback(async function reload(): Promise<void> {
    if (!supabase) return;
    const mine = page.current;
    const read = ++pauseReads;
    const mayKeep = sincePersonHere();
    const answer = await readPauses(supabase);
    if (answer.status === "absent") return;
    if (answer.status === "ready" && mayKeep()) savePauses(orgId, read, answer.sets);
    if (!mine || page.current !== mine || read < mine.read) return;
    mine.read = read;
    if (answer.status === "ready") {
      mine.loaded = true;
      setState(answer.sets);
      toast.dismiss(PAUSES_TOAST);
      return;
    }
    // Badges already shown stay; what was read is added.
    const { sets } = answer;
    if (sets) setState((shown) => ({ invoices: sets.invoices, customers: new Set([...shown.customers, ...sets.customers]) }));
    if (mine.loaded) toast.error("Couldn't check which chasing is paused, so the Chasing paused marks may be out of date.", { id: PAUSES_TOAST, duration: Infinity, action: { label: "Retry", onClick: () => void reload() } });
  }, [orgId]);
  useEffect(() => {
    // This company's saved copy, or nothing: never what another company's page showed. On opening it is already shown.
    const saved = readPauseCache(orgId);
    setState(saved ?? NO_PAUSES);
    page.current = { read: 0, loaded: saved !== null };
    void reload();
    return () => { page.current = null; };
  }, [orgId, reload]);
  return { ...state, reload, pausedFor: (invoiceId: string | null | undefined, customer: string) => (!!invoiceId && state.invoices.has(invoiceId)) || state.customers.has(customer.trim().toLowerCase()) };
}

/** The small "Chasing paused" mark on a list row. */
export function ChasePausedBadge({ customer }: { customer?: boolean }) {
  return (
    <span className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-amber-700" data-testid="chase-paused-badge">
      <PauseCircle className="size-3.5" /> Chasing paused{customer ? " (customer)" : ""}
    </span>
  );
}

export function ChasePauseControl({ target, onChange }: { target: PauseTarget; onChange?: () => void }) {
  const [phase, setPhase] = useState<"loading" | "hidden" | "ready">("loading");
  const [pause, setPause] = useState<PauseRow | null>(null);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState("");
  const [until, setUntil] = useState("");
  const [saving, setSaving] = useState(false);
  const column = target.kind === "invoice" ? "invoice_id" : "customer_id";
  const label = target.kind === "invoice" ? "this invoice" : "this customer";

  const load = useCallback(async () => {
    if (!supabase) return void setPhase("hidden");
    const { data, error } = await supabase.from("chase_pauses").select("id, reason, paused_until, paused_at").eq(column, target.id).maybeSingle();
    if (error) return void setPhase(missing(error) ? "hidden" : "ready");
    setPause((data as PauseRow | null) ?? null);
    setPhase("ready");
  }, [column, target.id]);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    if (!supabase || saving) return;
    const text = reason.trim();
    if (!text) return void toast.error("Enter a reason for pausing.");
    if (text.length > 300) return void toast.error("The reason can be up to 300 characters.");
    if (until && until < todayUk()) return void toast.error("The last day can't be in the past.");
    setSaving(true);
    try {
      const organizationId = await getCurrentOrganizationId();
      const { error } = await supabase.from("chase_pauses").insert({ organization_id: organizationId, [column]: target.id, reason: text, paused_until: until || null });
      if (error) throw error;
      toast.success(`Chasing paused for ${target.name}`);
      setEditing(false);
      setReason("");
      setUntil("");
      await load();
      onChange?.();
    } catch {
      toast.error("Couldn't pause chasing. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function resume() {
    if (!supabase || !pause || saving) return;
    setSaving(true);
    try {
      const { error } = await supabase.from("chase_pauses").delete().eq("id", pause.id);
      if (error) throw error;
      toast.success(`Chasing resumed for ${target.name}`);
      await load();
      onChange?.();
    } catch {
      toast.error("Couldn't resume chasing. Try again.");
    } finally {
      setSaving(false);
    }
  }

  if (phase !== "ready") return null;
  const active = pause && pauseActive(pause.paused_until, todayUk());
  return (
    <div className="rounded-lg border p-3 text-sm" data-testid={`chase-pause-${target.kind}`}>
      {pause ? (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-semibold text-amber-800" data-testid="chase-pause-status">{active ? "Chasing paused" : "Chasing pause ended"}{pause.paused_until ? ` until ${fmtDate(pause.paused_until)}` : ""}</p>
            <p className="text-slate-600">Reason: {pause.reason}</p>
            <p className="text-xs text-slate-500">No chase e-mails are drafted for {label} while it is paused.</p>
          </div>
          <Button variant="outline" size="sm" disabled={saving} onClick={() => void resume()}><PlayCircle className="size-4" /> Resume chasing</Button>
        </div>
      ) : editing ? (
        <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <label className="text-sm font-medium text-slate-700">Reason
            <Input className="mt-1" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Query on the delivery" aria-label="Reason for pausing chasing" />
          </label>
          <label className="text-sm font-medium text-slate-700">Until (optional)
            <Input className="mt-1" type="date" value={until} onChange={(e) => setUntil(e.target.value)} aria-label="Pause chasing until" />
          </label>
          <div className="flex gap-2">
            <Button size="sm" className="bg-brand text-brand-ink" disabled={saving} onClick={() => void save()}>Pause</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-slate-600">Chase steps run for {label}.</p>
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}><PauseCircle className="size-4" /> Pause chasing</Button>
        </div>
      )}
    </div>
  );
}
