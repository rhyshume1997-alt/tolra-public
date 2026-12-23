/**
 * BOUNDARY (test support): PostgreSQL's ILIKE for the in-memory databases. Inputs: a value and a pattern as supabase-js sends it.
 * Output: whether it matches: % is anything, _ is one character, a backslash makes the next character itself, capitals don't matter, null never matches.
 */
export function ilikeMatch(value: unknown, pattern: string): boolean {
  if (value === null || value === undefined) return false;
  const source = [...pattern.matchAll(/\\([\s\S])|([\s\S])/g)].map(([, escaped, plain]) =>
    plain === "%" ? "[\\s\\S]*" : plain === "_" ? "[\\s\\S]" : (escaped ?? plain).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("");
  return new RegExp(`^${source}$`, "i").test(String(value));
}
