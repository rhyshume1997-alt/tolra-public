"use client";
/**
 * Settings > Costing, stage A2: the company-wide bought-in percent, a bought-in percent for each supplier and a markup for each customer.
 * Inputs: the load / list / save calls (lib/costing/pricing-rates-store.ts) as props, which is what the tests drive. Outputs: the editors and
 * ONE "Save rates" that sends only what changed, in one call. Suppliers and customers are listed read-only by name (first 50, search to find
 * others, "show more" up to 200); nothing about a supplier or customer is edited here.
 * Must not change: this is mounted only inside the Costing panel for the confirmed designated person (the database refuses everyone else); every
 * box starts empty and shows an "Enter ..." hint, no figure is invented; a blank box is "not entered"; customer markup is 15 to 200; a missing
 * table reads "not available yet" once; any other load error shows an error with Try again, never an empty list; figures never go to a toast,
 * console, storage or URL.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { Button, Callout, EmptyState, FailedState, Field, Input, LoadingState, Panel } from "@/components/ui/premium";
import { figureText } from "@/lib/costing/pricing-costs";
import { planRatesSave, RATE_LIMITS, type KnownRates, type RateEdits, type RateKind } from "@/lib/costing/pricing-rates";
import {
  PARTY_MAX, PARTY_PAGE, RATES_NOT_AVAILABLE_MESSAGE,
  type PartiesResult, type Party, type RatesResult, type RatesSaveResult, type SettingsResult,
} from "@/lib/costing/pricing-rates-store";

import styles from "./pricing-rates.module.css";

export type PricingRatesPanelProps = {
  loadSettings: () => Promise<SettingsResult>;
  listParties: (kind: RateKind, search: string, limit: number) => Promise<PartiesResult>;
  loadRates: (kind: RateKind, ids: string[]) => Promise<RatesResult>;
  save: (body: ReturnType<typeof planRatesSave>["body"], baseVersion: number) => Promise<RatesSaveResult>;
};

type Settings = { phase: "loading" } | { phase: "not_applied" } | { phase: "error"; message: string } | { phase: "ready"; version: number; fallback: number | null };
const emptyEdits = (): RateEdits => ({ fallback: null, suppliers: {}, customers: {} });
const emptyKnown = (fallback: number | null): KnownRates => ({ fallback, suppliers: {}, customers: {} });

export function PricingRatesPanel({ loadSettings, listParties, loadRates, save }: PricingRatesPanelProps) {
  const [settings, setSettings] = useState<Settings>({ phase: "loading" });
  const [generation, setGeneration] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const reload = useCallback(async () => {
    const r = await loadSettings();
    if (!alive.current) return;
    if (r.status === "not_applied") return setSettings({ phase: "not_applied" });
    if (r.status === "error") return setSettings({ phase: "error", message: r.message });
    setSettings({ phase: "ready", version: r.version, fallback: r.fallback });
    setGeneration((g) => g + 1);
  }, [loadSettings]);
  useEffect(() => { void reload(); }, [reload]);

  if (settings.phase === "loading") return <LoadingState label="Loading rates" rows={3} />;
  if (settings.phase === "not_applied") return <p role="status" className={styles.note} data-testid="rates-not-available">{RATES_NOT_AVAILABLE_MESSAGE}</p>;
  if (settings.phase === "error") return <FailedState title="Rates didn't load" detail={settings.message} onRetry={() => { setSettings({ phase: "loading" }); void reload(); }} headingLevel={3} />;
  return <RatesEditor key={generation} version={settings.version} fallback={settings.fallback} listParties={listParties} loadRates={loadRates} save={save} onSaved={reload} />;
}

function RatesEditor({ version, fallback, listParties, loadRates, save, onSaved }: { version: number; fallback: number | null; listParties: PricingRatesPanelProps["listParties"]; loadRates: PricingRatesPanelProps["loadRates"]; save: PricingRatesPanelProps["save"]; onSaved: () => Promise<void> }) {
  const [edits, setEdits] = useState<RateEdits>(emptyEdits);
  const [known, setKnown] = useState<KnownRates>(() => emptyKnown(fallback));
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const plan = planRatesSave(edits, known);

  const setFallback = (text: string) => { setEdits((e) => ({ ...e, fallback: text })); setNotice(null); };
  const setParty = useCallback((kind: RateKind, id: string, text: string) => { setEdits((e) => ({ ...e, [kind]: { ...e[kind], [id]: text } })); setNotice(null); }, []);
  const onRates = useCallback((kind: RateKind, ids: string[], rates: Record<string, number>) => {
    setKnown((k) => ({ ...k, [kind]: { ...k[kind], ...Object.fromEntries(ids.map((id) => [id, rates[id] ?? null])) } }));
  }, []);

  async function onSave() {
    setShowErrors(true);
    if (!plan.valid) return setNotice({ tone: "error", text: "Check the boxes marked below. Nothing was saved. Clear the search if a marked box is not showing." });
    if (plan.changes === 0) return setNotice({ tone: "info", text: "Nothing has changed." });
    setBusy(true); setNotice(null);
    const result = await save(plan.body, version);
    setBusy(false);
    if (result.kind !== "saved") return setNotice({ tone: "error", text: result.message });
    setNotice({ tone: "info", text: result.message });
    await onSaved();
  }

  const fallbackText = edits.fallback ?? figureText(fallback);
  return (
    <div className={styles.stack} data-testid="rates-editor">
      <p className={styles.note}>Enter your own percentages. Nothing is filled in for you. Only the person chosen under Can see profit can see or change these.</p>

      <Panel variant="nested" title="Bought-in percent" headingLevel={3} data-testid="rates-fallback">
        <div className={styles.stack}>
          <p className={styles.note}>The percentage you add on anything you buy in. Suppliers with no percent of their own use the company-wide one.</p>
          <Field label="Company-wide bought-in percent (%)" hint="Used for any supplier that has no percent of its own." error={showErrors ? plan.errors.fallback : undefined}>
            <Input inputMode="decimal" autoComplete="off" placeholder="Enter percent" value={fallbackText} onChange={(e) => setFallback(e.target.value)} />
          </Field>
        </div>
      </Panel>

      <PartyList kind="suppliers" title="Suppliers" blurb="Set the bought-in percent for each supplier. Leave a box empty to use the company-wide percent." fieldLabelSuffix="bought-in percent (%)" placeholder="Enter bought-in %"
        edits={edits.suppliers} known={known.suppliers} errors={showErrors ? plan.errors.suppliers : {}} listParties={listParties} loadRates={loadRates} onRates={onRates} onEdit={setParty} />
      <PartyList kind="customers" title="Customers" blurb={`Set the markup for each customer, from ${RATE_LIMITS.markupMin} to ${RATE_LIMITS.markupMax} percent. Leave a box empty for no markup set.`} fieldLabelSuffix="markup (%)" placeholder="Enter markup %"
        edits={edits.customers} known={known.customers} errors={showErrors ? plan.errors.customers : {}} listParties={listParties} loadRates={loadRates} onRates={onRates} onEdit={setParty} />

      {notice ? <Callout tone={notice.tone} role={notice.tone === "error" ? "alert" : "status"}>{notice.text}</Callout> : null}
      <div className={styles.actions}><Button variant="primary" onClick={() => void onSave()} loading={busy} disabled={busy}>Save rates</Button></div>
    </div>
  );
}

type ListState = { phase: "loading" } | { phase: "error"; message: string } | { phase: "not_applied" } | { phase: "ready"; rows: Party[]; more: boolean };

function PartyList({ kind, title, blurb, fieldLabelSuffix, placeholder, edits, known, errors, listParties, loadRates, onRates, onEdit }: {
  kind: RateKind; title: string; blurb: string; fieldLabelSuffix: string; placeholder: string; edits: Record<string, string>; known: Record<string, number | null>; errors: Record<string, string>;
  listParties: PricingRatesPanelProps["listParties"]; loadRates: PricingRatesPanelProps["loadRates"]; onRates: (kind: RateKind, ids: string[], rates: Record<string, number>) => void; onEdit: (kind: RateKind, id: string, text: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [limit, setLimit] = useState(PARTY_PAGE);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ListState>({ phase: "loading" });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // Debounce the search only when it differs from what is applied; otherwise the mount timer would reset "Show more" back to the first page.
  useEffect(() => {
    if (search === applied) return;
    const t = setTimeout(() => { setApplied(search); setLimit(PARTY_PAGE); }, 300);
    return () => clearTimeout(t);
  }, [search, applied]);

  useEffect(() => {
    let cancelled = false;
    setState({ phase: "loading" });
    (async () => {
      const parties = await listParties(kind, applied, limit);
      if (cancelled || !alive.current) return;
      if (parties.status === "error") return setState({ phase: "error", message: parties.message });
      const ids = parties.rows.map((r) => r.id);
      const rates = await loadRates(kind, ids);
      if (cancelled || !alive.current) return;
      if (rates.status === "not_applied") return setState({ phase: "not_applied" });
      if (rates.status === "error") return setState({ phase: "error", message: rates.message });
      onRates(kind, ids, rates.rates);
      setState({ phase: "ready", rows: parties.rows, more: parties.more });
    })();
    return () => { cancelled = true; };
  }, [kind, applied, limit, attempt, listParties, loadRates, onRates]);

  return (
    <Panel variant="nested" title={title} headingLevel={3} data-testid={`rates-${kind}`}>
      <div className={styles.stack}>
        <p className={styles.note}>{blurb}</p>
        <Field label={`Search ${title.toLowerCase()} by name`}>
          <Input type="search" autoComplete="off" placeholder="Enter a name" value={search} onChange={(e) => setSearch(e.target.value)} />
        </Field>
        {state.phase === "loading" ? <LoadingState label={`Loading ${title.toLowerCase()}`} rows={2} /> : null}
        {state.phase === "error" ? <FailedState title={`${title} didn't load`} detail={state.message} onRetry={() => setAttempt((a) => a + 1)} headingLevel={4} /> : null}
        {state.phase === "not_applied" ? <p role="status" className={styles.note}>{RATES_NOT_AVAILABLE_MESSAGE}</p> : null}
        {state.phase === "ready" && state.rows.length === 0 ? <EmptyState compact title={applied.trim() ? `No ${title.toLowerCase()} match that name` : `No ${title.toLowerCase()} yet`} detail={applied.trim() ? "Try a different name." : `Add them on the ${title} page first.`} headingLevel={4} /> : null}
        {state.phase === "ready" && state.rows.length > 0 ? (
          <>
            <ul className={styles.rows} aria-label={title}>
              {state.rows.map((row) => (
                <li key={row.id} className={styles.row} data-testid="rate-row">
                  <Field label={`${row.name}: ${fieldLabelSuffix}`} error={errors[row.id]}>
                    <Input inputMode="decimal" autoComplete="off" placeholder={placeholder} value={edits[row.id] ?? figureText(known[row.id])} onChange={(e) => onEdit(kind, row.id, e.target.value)} />
                  </Field>
                </li>
              ))}
            </ul>
            {state.more ? (
              <div className={styles.actions} data-testid={`rates-${kind}-more`}>
                <span className={styles.note}>Showing the first {state.rows.length}. Search by name to find others.</span>
                {limit < PARTY_MAX ? <Button onClick={() => setLimit((l) => Math.min(l + PARTY_PAGE, PARTY_MAX))}>Show more</Button> : null}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </Panel>
  );
}
