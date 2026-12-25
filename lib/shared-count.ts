/**
 * BOUNDARY (module 7, Shell): one number several places on the screen show at once, asked for once.
 * Inputs: how to read it (`read`: the number, or null when the read failed); the company and person it is for (`owner`).
 * Outputs: `ask` (reads it unless a fresh answer or a read under way will do), `refresh` (reads it again now), `publish` (a number already known,
 * and whose it is; anyone else's is ignored), `get` (the number for this owner, or null), `subscribe`, `forget`.
 * Must not change: a number is only ever shown to the owner it was read for; a failed read is never a number (the last known one stays, or null);
 * an answer to a read that began before a newer number was known is dropped. It is for showing only: nothing is decided or saved from it.
 */

/** How long an answer is used again before the next place that shows it asks afresh. */
export const COUNT_FRESH_MS = 30_000;

export type SharedCount = {
  ask: (owner: string) => void;
  refresh: () => void;
  publish: (owner: string | null, count: unknown) => void;
  get: (owner: string | null) => number | null;
  subscribe: (listener: () => void) => () => void;
  forget: () => void;
};

export function createSharedCount(read: () => Promise<number | null>, now: () => number = Date.now): SharedCount {
  const listeners = new Set<() => void>();
  let owner: string | null = null;
  let count: number | null = null;
  /** When the number was last known to be right; null = never for this owner. */
  let knownAt: number | null = null;
  /** The newest read. An older one that answers later is dropped. */
  let newest = 0;
  let reading = false;

  const tell = () => { for (const listener of [...listeners]) listener(); };
  const start = () => {
    const mine = ++newest;
    reading = true;
    const settle = (answer: number | null) => {
      if (mine !== newest) return;
      reading = false;
      if (answer === null) return;
      count = answer;
      knownAt = now();
      tell();
    };
    void read().then(settle, () => settle(null));
  };
  const reset = (next: string | null) => {
    owner = next;
    count = null;
    knownAt = null;
    newest += 1;
    reading = false;
  };

  return {
    ask(forOwner) {
      if (forOwner !== owner) reset(forOwner);
      if (reading || (knownAt !== null && now() - knownAt < COUNT_FRESH_MS)) return;
      start();
    },
    refresh() {
      if (owner !== null) start();
    },
    publish(forOwner, next) {
      if (owner === null || forOwner !== owner || typeof next !== "number" || !Number.isFinite(next) || next < 0) return;
      newest += 1;
      reading = false;
      count = next;
      knownAt = now();
      tell();
    },
    get: (forOwner) => (forOwner !== null && forOwner === owner ? count : null),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    forget() {
      reset(null);
      tell();
    },
  };
}
