"use client";

/**
 * BOUNDARY (module 5, Customers): customers that share a name: stopping a new one being typed, and joining two that are already saved.
 * Inputs: saved customers and which are archived (read fresh for the name check); the kept record, the other one and a reason for a join.
 * Outputs: the words of a refusal, the groups of saved records with one name, and join_duplicate_customer's answer (proposal p202).
 * Must not change: a name counts as the same whatever its capitals or the spaces at its ends, and nothing looser; the name check fails closed
 * (no customer is saved when it couldn't be made); the database only narrows down who could have the name, sameNameCustomer decides; the join is one database call that does all of it or nothing; no e-mail is ever sent.
 */
import { type ArchivedCustomerReader, type CustomerRecord, type KnownCustomer, customerNamePattern, readArchivedCustomerIds } from "@/lib/customers";
import { missingDbObject } from "@/lib/db-features";
import { fetchAll } from "@/lib/fetch-all";
import { friendlyError } from "@/lib/friendly-error";
import { nameKey } from "@/lib/list-lookup";
import { supabase } from "@/lib/supabase";

export const NAME_CHECK_FAILED = "Couldn't check for a customer with that name. Nothing was saved. Try again.";

/** The saved customer that already has this name: an active one before an archived one. `exceptId` is the customer being edited. Pure. */
export function sameNameCustomer<C extends { id?: string; name: string }>(customers: readonly C[], name: string, archived: ReadonlySet<string> = new Set(), exceptId?: string): C | undefined {
  const key = nameKey(name);
  if (!key) return undefined;
  const same = customers.filter((customer) => nameKey(customer.name) === key && (!exceptId || customer.id !== exceptId));
  return same.find((customer) => !customer.id || !archived.has(customer.id)) ?? same[0];
}

export function nameTakenMessage(name: string, archived: boolean): string {
  const taken = archived
    ? `You already have a customer called ${name.trim()}, but it is archived. On Customers choose Show > Archived and unarchive it.`
    : `You already have a customer called ${name.trim()}. Open that one instead.`;
  return `${taken} If this is a different firm, put the town after the name.`;
}

type Saved = { customers: Array<Pick<CustomerRecord, "id" | "name">>; archived: ReadonlySet<string> };
/** The customers this name could be (every customer, for a name the database could read differently), read to the end, and which are archived. */
async function readSaved(name: string): Promise<Saved> {
  const db = supabase!;
  const pattern = customerNamePattern(name);
  const customers = fetchAll((from, to) => {
    const query = db.from("customers").select("id, name");
    return (pattern === undefined ? query : query.ilike("name", pattern)).order("id").range(from, to);
  }, { untilEmpty: true, maxRows: Number.MAX_SAFE_INTEGER });
  const [{ rows }, archived] = await Promise.all([customers, readArchivedCustomerIds(db as unknown as ArchivedCustomerReader)]);
  return { customers: rows as Saved["customers"], archived };
}

/**
 * Why a customer can't be saved under this name, or null when it can. Read fresh, so one added in another tab counts. An edit is checked only
 * when it changes the name: a customer that already shares its name can still have its phone or e-mail corrected.
 */
export async function customerNameProblem(name: string, editing?: { id?: string; name: string }, read: ((name: string) => Promise<Saved>) | null = supabase ? readSaved : null): Promise<string | null> {
  if (editing?.id && nameKey(editing.name) === nameKey(name)) return null;
  if (!read) return null; // no database at all: the save itself says so
  try {
    const { customers, archived } = await read(name);
    const taken = sameNameCustomer(customers, name, archived, editing?.id);
    return taken ? nameTakenMessage(taken.name, Boolean(taken.id && archived.has(taken.id))) : null;
  } catch (err) {
    console.error(err);
    return NAME_CHECK_FAILED;
  }
}

export type SavedCustomer = KnownCustomer & { id: string };

/** Saved records that share a name, by that name's key; names found only on documents don't count. Pure. */
export function duplicateGroups(customers: readonly KnownCustomer[]): Map<string, SavedCustomer[]> {
  const groups = new Map<string, SavedCustomer[]>();
  for (const customer of customers) {
    const key = nameKey(customer.name);
    if (!key || !customer.id || customer.notSaved) continue;
    const group = groups.get(key);
    if (group) group.push(customer as SavedCustomer);
    else groups.set(key, [customer as SavedCustomer]);
  }
  for (const [key, group] of groups) if (group.length < 2) groups.delete(key);
  return groups;
}

export const duplicateWords = (count: number) => `${count === 2 ? "Two" : count} records have this name`;

/** The record to keep before anyone chooses: the only active one, else none (the person decides). Pure. */
export function defaultKeep(group: readonly SavedCustomer[], archived: ReadonlySet<string>): string | null {
  const active = group.filter((customer) => !archived.has(customer.id));
  return active.length === 1 ? active[0].id : null;
}

/**
 * What happens to the other record's e-mail address, or null when it has none. It always comes off (p202: the inbox would match it to the
 * retired record). Where the kept record has a different address, says plainly that new e-mails from the old one find nobody. Pure.
 */
export function joinEmailNote(keep: Pick<CustomerRecord, "name" | "email">, other: Pick<CustomerRecord, "email">): string | null {
  const [kept, address] = [(keep.email ?? "").trim(), (other.email ?? "").trim()];
  const name = keep.name.trim();
  if (!address) return null;
  if (!kept) return `${address} comes off the other record and goes on the one you keep, so new emails from it can still be matched to ${name}.`;
  if (kept.toLowerCase() === address.toLowerCase()) return `${address} is on both. It comes off the other record and stays on the one you keep, so new emails from it can still be matched to ${name}.`;
  return `${address} comes off the other record. The one you keep stays on ${kept}, so new emails from ${address} won't be matched to ${name}: someone will have to choose the customer for each new RFQ from it. If you still need that address, write it down now and add it to the notes of the record you keep after joining.`;
}

export const JOIN_REASON_MIN = 3;
export const JOIN_REASON_MAX = 300;
export function joinReasonProblem(reason: string): string | null {
  const length = reason.trim().length;
  return length < JOIN_REASON_MIN || length > JOIN_REASON_MAX ? `Say why these are the same customer (${JOIN_REASON_MIN} to ${JOIN_REASON_MAX} characters).` : null;
}

export const JOIN_NEEDS_UPDATE = "Joining needs a database update that hasn't been applied yet. Nothing was changed.";
export const JOIN_UNCONFIRMED = "Couldn't tell whether the records were joined. Close this, refresh the page and look before trying again.";

type RpcAnswer = { data: unknown; error: { code?: string; message?: string; hint?: string } | null };
export type JoinClient = { rpc: (name: "join_duplicate_customer", args: { p_keep: string; p_duplicate: string; p_reason: string }) => PromiseLike<RpcAnswer> };
export type JoinResult = { ok: true; renamedTo: string } | { ok: false; error: string };

export async function joinCustomers(client: JoinClient, keep: string, duplicate: string, reason: string): Promise<JoinResult> {
  const problem = joinReasonProblem(reason);
  if (problem) return { ok: false, error: problem };
  let answer: RpcAnswer;
  try {
    answer = await client.rpc("join_duplicate_customer", { p_keep: keep, p_duplicate: duplicate, p_reason: reason.trim() });
  } catch (err) {
    console.error(err);
    return { ok: false, error: JOIN_UNCONFIRMED };
  }
  const { data, error } = answer;
  if (error) {
    if (missingDbObject(error)) return { ok: false, error: JOIN_NEEDS_UPDATE };
    // No code: the answer was lost on the way back, so the join may have gone through.
    return { ok: false, error: error.code ? friendlyError(error, "Couldn't join the records. Nothing was changed.") : JOIN_UNCONFIRMED };
  }
  const renamedTo = (data as { renamed_to?: unknown } | null)?.renamed_to;
  return typeof renamedTo === "string" && renamedTo ? { ok: true, renamedTo } : { ok: false, error: JOIN_UNCONFIRMED };
}
