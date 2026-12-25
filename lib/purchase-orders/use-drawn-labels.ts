"use client";

/**
 * BOUNDARY (module 4, Purchase orders / Delivery notes): a second read for a list that is already on screen, asked only for the rows drawn
 * (a linked job's number, an invoice's status). Inputs: the company, a number that goes up each time the list itself has been read (0: not
 * yet), the ids wanted now, most wanted first, and how to read some of them. Outputs: what is known about an id, and `retry`.
 * Must not change: an id is loading, found, missing or failed, and a page must tell them apart: a failed read is never "nothing there".
 * Each id is asked for once per read of the list. An answer from before the list was read again, or for another company, is dropped.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type DrawnLabel<T> = { state: "loading" } | { state: "found"; value: T } | { state: "missing" } | { state: "failed" };

/** What one read answers. An id in neither list doesn't exist (or may not be seen). */
export type LabelAnswer<T> = { found: Map<string, T>; failed?: ReadonlySet<string> };

const CHUNK = 100;
const LOADING = { state: "loading" } as const;
const MISSING = { state: "missing" } as const;
const FAILED = { state: "failed" } as const;

export function useDrawnLabels<T>({ company, version, ids, read }: {
  company: string | null;
  version: number;
  ids: readonly string[];
  /** Reads at most 100 ids. */
  read: (ids: string[]) => Promise<LabelAnswer<T>>;
}): { of: (id: string) => DrawnLabel<T>; retry: (id: string) => void } {
  const [known, setKnown] = useState<{ company: string | null; labels: ReadonlyMap<string, DrawnLabel<T>> }>({ company, labels: new Map() });
  const latestRead = useRef(read);
  useEffect(() => { latestRead.current = read; });
  const asked = useRef(new Set<string>());
  const round = useRef(0);

  const ask = useCallback(async (wanted: string[]) => {
    const mine = round.current;
    for (const id of wanted) asked.current.add(id);
    for (let i = 0; i < wanted.length; i += CHUNK) {
      const chunk = wanted.slice(i, i + CHUNK);
      let answer: LabelAnswer<T>;
      try {
        answer = await latestRead.current(chunk);
      } catch (error) {
        console.error(error);
        answer = { found: new Map(), failed: new Set(chunk) };
      }
      if (mine !== round.current) return;
      setKnown((before) => {
        const labels = new Map(before.company === company ? before.labels : []);
        for (const id of chunk) {
          labels.set(id, answer.found.has(id) ? { state: "found", value: answer.found.get(id)! } : answer.failed?.has(id) ? FAILED : MISSING);
        }
        return { company, labels };
      });
    }
  }, [company]);

  // A new read of the list: everything is asked for again. What was known stays on screen until the new answer.
  useEffect(() => {
    asked.current = new Set();
    return () => { round.current += 1; };
  }, [company, version]);

  const wantedKey = ids.join(",");
  useEffect(() => {
    if (!version || !wantedKey) return;
    const next = [...new Set(wantedKey.split(","))].filter((id) => !asked.current.has(id));
    if (next.length) void ask(next);
  }, [ask, version, wantedKey]);

  const labels = known.company === company ? known.labels : null;
  return useMemo(() => ({
    of: (id: string) => labels?.get(id) ?? LOADING,
    /** Asks again for one that failed: it is loading again until the answer. */
    retry: (id: string) => {
      if (labels?.get(id)?.state !== "failed") return;
      setKnown((before) => ({ ...before, labels: new Map([...before.labels].filter(([key]) => key !== id)) }));
      void ask([id]);
    },
  }), [labels, ask]);
}
