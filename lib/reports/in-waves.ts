/**
 * BOUNDARY (Reports): reads a long list of ids in parts, a few parts at a time.
 * Inputs: the ids, how many go in one part (they travel in the request's address, which has a length limit), how many parts may be on
 * their way together, and the read for one part.
 * Outputs: one wave of answers after another, each wave in the order of the ids.
 * Must not change: never more than `together` at once (every request waits its turn in the browser and the database, so more would only
 * hold up the rest of the app). The first read that fails fails the whole, and no later wave is asked.
 */
export async function* inWaves<T>(ids: readonly string[], read: (part: string[]) => Promise<T>, { size = 100, together = 3 } = {}): AsyncGenerator<T[]> {
  for (let at = 0; at < ids.length; at += size * together) {
    const parts: string[][] = [];
    for (let from = at; from < Math.min(ids.length, at + size * together); from += size) parts.push(ids.slice(from, from + size));
    yield await Promise.all(parts.map(read));
  }
}
