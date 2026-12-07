/**
 * Shared database plumbing for the supplier and quality screens (Track F, p191 onwards): the result shapes, the "not available yet" test and the
 * plain-words message for a refused change. Every write goes through a guarded database function (rpc); nothing here writes a table.
 *
 * Inputs: a Supabase-shaped client (injected, so tests use a fake) and the errors it returns. Outputs: Loaded<T> / MutationResult, never a throw.
 * Fail closed: ONLY a verified missing table or function (42P01, PGRST205, 42883, PGRST202, "schema cache") is "unavailable" (the proposal is not
 * applied yet, so the screen behaves as before). Any other failure is "error", shown with Retry; never read as an empty list or as a yes.
 * Must not change: the unavailable-versus-error split.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isNetworkError } from "@/lib/offline/store";

export type Db = Pick<SupabaseClient, "from" | "rpc">;

export type Loaded<T> = { status: "ready"; value: T } | { status: "unavailable" } | { status: "error"; message: string };
export type MutationResult<T = unknown> = { ok: true; value: T } | { ok: false; message: string; unavailable: boolean };

type DbError = { code?: string | null; hint?: string | null; message?: string | null } | null | undefined;

/** True only when the database says the table or function does not exist (the proposal is not applied yet). */
export function isNotAvailableYet(error: DbError): boolean {
  if (!error) return false;
  if (error.code && ["42P01", "PGRST205", "42883", "PGRST202"].includes(error.code)) return true;
  return /could not find the (table|function) .* in the schema cache/i.test(error.message ?? "");
}

export const NEEDS_CONNECTION = "This needs a connection. Nothing was changed.";
export const NOT_AVAILABLE_YET = "This isn't available yet: the database update hasn't been applied. Nothing was changed.";
export const SWITCHED_OFF = "This is switched off for your company. An admin can switch it on in Settings.";
export const NOT_PERMITTED = "You don't have permission to do that.";

/**
 * What a refused or failed change says, in plain words. `hints` maps each database hint of the feature to its sentence; anything unknown gets
 * `fallback`. Nothing technical (codes, SQL text) is ever shown.
 */
export function supplierSideErrorMessage(error: unknown, hints: Readonly<Record<string, string>>, fallback: string): string {
  if (isNetworkError(error)) return NEEDS_CONNECTION;
  const e = error as DbError;
  if (isNotAvailableYet(e)) return NOT_AVAILABLE_YET;
  if (e?.code === "42501" && e?.hint === "switch_off") return SWITCHED_OFF;
  if (e?.hint && Object.prototype.hasOwnProperty.call(hints, e.hint)) return hints[e.hint];
  if (e?.code === "42501") return NOT_PERMITTED;
  return fallback;
}

/** One guarded function call. The value is the function's JSON answer. */
export async function callRpc<T>(db: Db, fn: string, args: Record<string, unknown>, hints: Readonly<Record<string, string>>, fallback: string): Promise<MutationResult<T>> {
  try {
    const { data, error } = await db.rpc(fn, args);
    if (error) return { ok: false, message: supplierSideErrorMessage(error, hints, fallback), unavailable: isNotAvailableYet(error) };
    return { ok: true, value: data as T };
  } catch (error) {
    return { ok: false, message: supplierSideErrorMessage(error, hints, fallback), unavailable: isNotAvailableYet(error as DbError) };
  }
}

/** A read that failed: "unavailable" only for a missing table, otherwise an error with `message`. */
export function readFailure<T>(error: unknown, message: string): Loaded<T> {
  return isNotAvailableYet(error as DbError) ? { status: "unavailable" } : { status: "error", message };
}

/** A fresh idempotency key for one button press (the same key is re-sent on a retry of that press). */
export function newRequestId(): string {
  return globalThis.crypto.randomUUID();
}
