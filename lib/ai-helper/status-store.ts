/**
 * BOUNDARY (module 7, Shell): the company's AI helper state, asked for once and shared by everything on the screen that shows it.
 * Inputs: whose it is (`scope`: person and company), how to ask the server (`read`: the answer, or null when it was refused or failed).
 * Outputs: `ask` (the fresh answer, the one on its way, or a new one), `tell` (a state the server has just returned to a settings card), `known` (a
 * fresh answer, or null), `subscribe` (every new answer for one scope).
 * Must not change: an answer is only given to the person and company it was asked for; a failed read is told only to whoever asked, never kept and
 * never put over an answer that is on the screen; an answer that began before a newer one is dropped. For showing only: the server decides every
 * AI action itself. Forgotten with the kept lists (lib/kept-lists).
 */
import { keptList } from "@/lib/kept-lists";

/** How long an answer is used again before the next place that shows it asks afresh. */
export const STATUS_FRESH_MS = 30_000;

type Entry<T> = { answer: T | null; at: number; reading: Promise<T | null> | null; run: number };

export function createStatusStore<T>(now: () => number = Date.now) {
  const entries = new Map<string, Entry<T>>();
  const listeners = new Set<{ scope: string; told: (answer: T) => void }>();

  const entryOf = (scope: string) => {
    let entry = entries.get(scope);
    if (!entry) entries.set(scope, (entry = { answer: null, at: 0, reading: null, run: 0 }));
    return entry;
  };
  const known = (scope: string): T | null => {
    const entry = entries.get(scope);
    return entry && entry.answer !== null && now() - entry.at < STATUS_FRESH_MS ? entry.answer : null;
  };
  function tell(scope: string, answer: T) {
    const entry = entryOf(scope);
    entry.run += 1;
    entry.reading = null;
    entry.answer = answer;
    entry.at = now();
    for (const listener of [...listeners]) if (listener.scope === scope) listener.told(answer);
  }
  function ask(scope: string, read: () => Promise<T | null>, again = false): Promise<T | null> {
    const entry = entryOf(scope);
    if (!again) {
      if (entry.reading) return entry.reading;
      const answer = known(scope);
      if (answer !== null) return Promise.resolve(answer);
    }
    const mine = ++entry.run;
    const reading: Promise<T | null> = read().catch(() => null).then((answer) => {
      // Something newer is known, or is on its way: that is the answer.
      if (entry.run !== mine) return entry.reading ?? entry.answer;
      entry.reading = null;
      if (answer !== null && entries.get(scope) === entry) tell(scope, answer);
      return answer;
    });
    entry.reading = reading;
    return reading;
  }

  return {
    known,
    tell,
    ask,
    subscribe(scope: string, told: (answer: T) => void): () => void {
      const listener = { scope, told };
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    forget: () => entries.clear(),
  };
}

/** The one store of a kind of answer, forgotten when the person or the company changes. */
export function sharedStatusStore<T>() {
  const store = createStatusStore<T>();
  keptList(store.forget);
  return store;
}
