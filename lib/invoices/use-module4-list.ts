"use client";

/**
 * BOUNDARY (module 4, Invoices / Delivery notes / Purchase orders): one list's rows on screen, its cached copy and the order of its reads.
 * Inputs: the company, the list's name, how to read it, what to show when it can't be read, and the wording of that error.
 * Outputs: the list, `loading` (nothing to show yet), `updating` (a cached copy is on screen while the first read of this visit runs: it may be
 * looked at, never used), the error, `reload` (after a change, or Retry), `patch` (a saved change, on screen) and `changed` (one that isn't).
 * Must not change: only the newest read, begun after the last change, reaches the screen or the cache. A read overtaken by a change is made
 * again; one overtaken by a newer read gives its caller the newer answer; one whose page has gone is not kept. A failed read clears the rows
 * and the cached lists.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { friendlyError } from "@/lib/friendly-error";
import { clearInvoiceListCache, module4Changes, noteModule4Change, readModule4Cache, writeModule4Cache } from "@/lib/invoices/invoice-cache";

type Module4ListOptions<T> = {
  orgId: string | null;
  scope: "invoices" | "delivery_notes" | "purchase_orders";
  /** Shown before the first read. Keep it one constant. */
  empty: T;
  /** Reads the list from the database; throws when it can't. */
  read: () => Promise<T>;
  /** What stands in for the rows when the read failed (none; sample rows in demo mode). */
  whenFailed: () => T | Promise<T>;
  failedText: string;
  /** After every read that reached the screen, failed ones included. */
  onSettled?: () => void;
};

export function useModule4List<T>(options: Module4ListOptions<T>) {
  const { orgId, scope, empty } = options;
  const [cachedOnMount] = useState(() => readModule4Cache<T>(orgId, scope));
  const [value, setValue] = useState<T>(cachedOnMount ?? empty);
  const [loading, setLoading] = useState(!cachedOnMount);
  const [updating, setUpdating] = useState(Boolean(cachedOnMount));
  const [loadError, setLoadError] = useState<string | null>(null);
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });
  const alive = useRef(true);
  const newest = useRef(0);
  const newestRead = useRef<Promise<T | null> | null>(null);

  const load = useCallback((): Promise<T | null> => {
    const mine = ++newest.current;
    const work = (async (): Promise<T | null> => {
      for (;;) {
        const changesBefore = module4Changes();
        const { read, whenFailed, failedText, onSettled } = latest.current;
        let answer: { ok: true; value: T } | { ok: false; error: unknown; value: T };
        try {
          answer = { ok: true, value: await read() };
        } catch (error) {
          answer = { ok: false, error, value: await whenFailed() };
        }
        if (mine !== newest.current) return newestRead.current;
        if (!alive.current) return answer.ok ? answer.value : null;
        if (changesBefore !== module4Changes()) continue;
        if (answer.ok) writeModule4Cache(orgId, scope, answer.value);
        else if (orgId) clearInvoiceListCache(orgId);
        setValue(answer.value);
        setLoadError(answer.ok ? null : friendlyError(answer.error, failedText));
        setLoading(false);
        setUpdating(false);
        onSettled?.();
        return answer.ok ? answer.value : null;
      }
    })();
    newestRead.current = work;
    return work;
  }, [orgId, scope]);

  useEffect(() => {
    alive.current = true;
    const cached = readModule4Cache<T>(orgId, scope);
    setValue(cached ?? latest.current.empty);
    setLoading(!cached);
    setUpdating(Boolean(cached));
    void load();
    return () => { alive.current = false; };
  }, [load, orgId, scope]);

  const changed = useCallback(() => noteModule4Change(orgId), [orgId]);
  /** Reads the list again. The list as stored, or null when it couldn't be read (so a caller never trusts a stale copy). */
  const reload = useCallback((): Promise<T | null> => {
    changed();
    setLoading(true);
    setLoadError(null);
    return load();
  }, [changed, load]);
  const patch = useCallback((next: (shown: T) => T) => {
    changed();
    setValue(next);
  }, [changed]);

  return { value, loading, updating, loadError, reload, patch, changed };
}
