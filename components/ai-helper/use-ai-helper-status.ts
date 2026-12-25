"use client";

/**
 * BOUNDARY (AI helper): the company's AI state for whatever is on the screen. Inputs: the signed-in person, company and view; whether to ask at all
 * (`ask`). Outputs: the state (or null), whether it has been answered, a fresh read, and a way to show what a save returned.
 * Must not change: it is asked for only when this server has the helper on and the person is office or admin; the previous company's state is never
 * shown and its late answer is ignored; several places asking at once make one request (lib/ai-helper/status-store); the server decides every action.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { type AiFeatureStates } from "@/lib/ai-helper/master-switch";
import { sharedStatusStore } from "@/lib/ai-helper/status-store";
import { useAiFeatures } from "@/components/ai-features";
import { useUser } from "@/lib/use-user";

export type AiHelperStatus = {
  roundup_enabled: boolean;
  rfq_enabled: boolean;
  monthly_cap_pence: number;
  key_set: boolean;
  key_last4: string | null;
  month_spent_pence: number;
  month_reserved_pence: number;
  can_manage: boolean;
  /** Absent until N2 SQL is reviewed/applied; provided AI stays hidden/off. */
  tolra_available?: boolean;
  tolra_enabled?: boolean;
  tolra_cap_pence?: number;
  /** The company's finance-check switch and whether the database can hold it (migration 106). Missing from an older answer = not available. */
  finance_check_enabled?: boolean;
  finance_check_available?: boolean;
  /** The company's assistant switch and whether this server and database offer it (G3, migration 134). Missing = not available. */
  assistant_enabled?: boolean;
  assistant_available?: boolean;
  /** Set by the settings route when the other settings were saved but the finance-check switch could not be changed. */
  warning?: string;
};

const statuses = sharedStatusStore<AiHelperStatus>();

async function readStatus(): Promise<AiHelperStatus | null> {
  const response = await fetch("/api/ai-helper/status", { cache: "no-store" });
  return response.ok ? ((await response.json()) as AiHelperStatus) : null;
}

/**
 * The company's AI helper state, read from the server (GET /api/ai-helper/status, as the person) only when this server has the helper
 * on and the person is working as office or admin. Null while loading, when off, or on any error: every AI UI then stays hidden.
 * `ask: false` (something that is not on the screen) requests nothing by itself.
 */
export function useAiHelperStatus({ ask = true }: { ask?: boolean } = {}) {
  const { aiHelper } = useAiFeatures();
  const { profile, activeRole } = useUser();
  const allowed = Boolean(aiHelper && profile && (activeRole === "admin" || activeRole === "office"));
  const scope = `${profile?.id ?? ""}:${profile?.organization_id ?? ""}`;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [snapshot, setSnapshot] = useState<{ scope: string; status: AiHelperStatus | null; loaded: boolean } | null>(null);
  const status = snapshot?.scope === scope ? snapshot.status : null;
  const loaded = snapshot?.scope === scope && snapshot.loaded;
  const show = useCallback((next: AiHelperStatus | null) => {
    if (currentScope.current === scope) setSnapshot({ scope, status: next, loaded: true });
  }, [scope]);
  /** What a save has just returned: shown here and everywhere else on the screen. */
  const setStatus = useCallback((next: AiHelperStatus | null) => {
    if (next) statuses.tell(scope, next);
    show(next);
  }, [scope, show]);

  const load = useCallback(async (again: boolean) => {
    show(allowed ? await statuses.ask(scope, readStatus, again) : null);
  }, [allowed, scope, show]);
  const reload = useCallback(() => load(true), [load]);

  useEffect(() => statuses.subscribe(scope, show), [scope, show]);
  useEffect(() => { if (ask) void load(false); }, [ask, load]);

  return { status, loaded, allowed, reload, setStatus };
}

export const anyFeatureOn = (status: AiHelperStatus | null) => Boolean(status && (status.roundup_enabled || status.rfq_enabled || (status.assistant_available && status.assistant_enabled)));

/** The status as the feature switches. The finance check and the assistant are null (not available) until they can be used. */
export function featureStates(status: AiHelperStatus): AiFeatureStates {
  return { roundup: status.roundup_enabled, rfq: status.rfq_enabled, financeCheck: status.finance_check_available ? status.finance_check_enabled === true : null,
    assistant: status.assistant_available ? status.assistant_enabled === true : null };
}
