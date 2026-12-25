/**
 * BOUNDARY (module 2, Jobs): who may look up a batch or cast. Input: the role. Output: yes or no. On its own so the Job Board's button can ask
 * without the code of the look-up (lib/jobs/batch-traceability.ts, which asks it again before it reads anything).
 */

/** Admin and office only. */
export const canUseBatchTraceability = (role?: string | null) => role === "admin" || role === "office";
